"""Parsery eLicznika (Tauron): plik godzinowy i surowe eksporty ze statusem.

Używane przez import historii (#166) i ścieżkę awaryjną `energia sync` (#167).

FORMATY — założenia do potwierdzenia przez właściciela (F1, F2 w #166):
  * plik godzinowy: `data;godzina_od;pobor_kwh;oddanie_kwh;
    pobor_po_zbilansowaniu_kwh;oddanie_po_zbilansowaniu_kwh` (nagłówek z #166),
    semantyka etykiety godziny — parametr (`koniec` / `poczatek`, patrz czas.py);
  * surowy eksport: kolumny `Data` (data i godzina), `Wartość kWh`, `Rodzaj`,
    `Status`; szacunek rozpoznawany wzorcem (domyślnie „szac” lub „CBP”).
"""
from __future__ import annotations

import os
import re
from collections import OrderedDict, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from .czas import lokalna_doba, przelicz_dobe, etykieta
from .pliki import BladFormatu, data as parsuj_date, komorka, liczba, wczytaj_csv

# Wartości po bilansowaniu godzinowym są dopiero od tej daty (#166).
BILANSOWANIE_OD = date(2022, 4, 1)
DOMYSLNY_WZORZEC_SZACUNKU = r"szac|cbp"


@dataclass
class Godzina:
    od: datetime  # UTC, początek godziny
    pobor: Decimal | None
    oddanie: Decimal | None
    pobor_bil: Decimal | None
    oddanie_bil: Decimal | None
    szacunek: bool = False


@dataclass
class WynikElicznika:
    godziny: list[Godzina]
    bledne_doby: dict[date, str] = field(default_factory=dict)       # doba → przyczyna (pominięta)
    doby_bez_odczytu: list[date] = field(default_factory=list)       # pobór i oddanie → NULL
    bil_wyzerowane_przed: int = 0                                     # godzin z bil przed 1.04.2022 → NULL
    szacunki_bez_godziny: int = 0                                     # szacunek w surowym, brak w godzinowym


def _po_dobach(wiersze):
    """Grupuje wiersze wg doby z zachowaniem kolejności pliku."""
    doby: OrderedDict[date, list] = OrderedDict()
    for w in wiersze:
        doby.setdefault(w[0], []).append(w)
    return doby


def wczytaj_godzinowe(sciezka: Path | str, semantyka: str) -> WynikElicznika:
    t = wczytaj_csv(sciezka)
    i_data = t.indeks("data")
    i_godz = t.indeks("godzina_od", "godzina")
    i_pob = t.indeks("pobor_kwh")
    i_odd = t.indeks("oddanie_kwh")
    i_pbil = t.indeks("pobor_po_zbilansowaniu_kwh", "pobor_bil")
    i_obil = t.indeks("oddanie_po_zbilansowaniu_kwh", "oddanie_bil")
    wiersze = []
    for nr, w in t.wiersze:
        try:
            wiersze.append((parsuj_date(komorka(w, i_data)), etykieta(komorka(w, i_godz)),
                            liczba(komorka(w, i_pob)), liczba(komorka(w, i_odd)),
                            liczba(komorka(w, i_pbil)), liczba(komorka(w, i_obil))))
        except BladFormatu as e:
            raise BladFormatu(f"{sciezka}:{nr}: {e}") from e

    wynik = WynikElicznika(godziny=[])
    for dzien, ws in _po_dobach(wiersze).items():
        try:
            ody = przelicz_dobe(dzien, [w[1] for w in ws], semantyka)
        except BladFormatu as e:
            wynik.bledne_doby[dzien] = str(e)
            continue
        for od, w in zip(ody, ws):
            wynik.godziny.append(Godzina(od, w[2], w[3], w[4], w[5]))
    wynik.godziny.sort(key=lambda g: g.od)
    if len({g.od for g in wynik.godziny}) != len(wynik.godziny):
        raise BladFormatu(f"{sciezka}: ta sama godzina w kilku dobach — sprawdź semantykę godzin (F1)")
    _zastosuj_reguly(wynik)
    return wynik


def _zastosuj_reguly(wynik: WynikElicznika) -> None:
    """Reguły jakości danych z #166 (NULL ≠ 0)."""
    for g in wynik.godziny:
        if lokalna_doba(g.od) < BILANSOWANIE_OD and (g.pobor_bil is not None or g.oddanie_bil is not None):
            g.pobor_bil = g.oddanie_bil = None
            wynik.bil_wyzerowane_przed += 1
    # doba z poborem i oddaniem = 0 przy niezerowych wartościach po bilansowaniu = brak odczytu
    doby: dict[date, list[Godzina]] = defaultdict(list)
    for g in wynik.godziny:
        doby[lokalna_doba(g.od)].append(g)
    for dzien, gs in sorted(doby.items()):
        surowe = [x for g in gs for x in (g.pobor, g.oddanie)]
        bil = [x for g in gs for x in (g.pobor_bil, g.oddanie_bil) if x is not None]
        if all(x is not None and x == 0 for x in surowe) and any(x > 0 for x in bil):
            for g in gs:
                g.pobor = g.oddanie = None
            wynik.doby_bez_odczytu.append(dzien)


def _rodzaj(tekst: str) -> str:
    t = tekst.strip().lower()
    baza = "pobor" if "pob" in t else "oddanie" if "odd" in t else t
    return baza + ("_bil" if "zbil" in t or "bilans" in t else "")


def wczytaj_szacunki(sciezki: list[Path | str], semantyka: str = "koniec",
                     wzorzec: str = DOMYSLNY_WZORZEC_SZACUNKU) -> tuple[set[datetime], dict[date, str]]:
    """Surowe eksporty → zbiór godzin (`od`) ze statusem szacunku.

    Ten sam wiersz może być w kilku plikach: deduplikacja po (godzina, rodzaj);
    przy różnym statusie wygrywa odczyt nie-szacunkowy, przy równym — nowszy plik.
    Godzina jest szacunkiem, jeśli którykolwiek rodzaj (pobór/oddanie) nim jest.
    """
    rx = re.compile(wzorzec, re.IGNORECASE)
    pliki = sorted((Path(s) for s in sciezki), key=lambda p: (os.path.getmtime(p), str(p)))
    najlepszy: dict[tuple[datetime, str], tuple[bool, int]] = {}
    bledne: dict[date, str] = {}
    for nr_pliku, sciezka in enumerate(pliki):
        t = wczytaj_csv(sciezka)
        i_data = t.indeks("data")
        i_rodz = t.indeks("rodzaj")
        i_stat = t.indeks("status")
        grupy: OrderedDict[tuple[date, str], list[tuple[int, bool]]] = OrderedDict()
        for nr, w in t.wiersze:
            tekst = komorka(w, i_data).strip()
            m = re.fullmatch(r"(\S+)\s+(\S+)", tekst)
            if not m:
                raise BladFormatu(f"{sciezka}:{nr}: oczekiwano „data godzina” w kolumnie Data, jest {tekst!r} (F2)")
            klucz = (parsuj_date(m[1]), _rodzaj(komorka(w, i_rodz)))
            grupy.setdefault(klucz, []).append((etykieta(m[2]), bool(rx.search(komorka(w, i_stat)))))
        for (dzien, rodzaj), ws in grupy.items():
            try:
                ody = przelicz_dobe(dzien, [e for e, _ in ws], semantyka)
            except BladFormatu as e:
                bledne[dzien] = f"{sciezka.name}: {e}"
                continue
            for od, (_, szac) in zip(ody, ws):
                stary = najlepszy.get((od, rodzaj))
                # (nie-szacunek > szacunek, potem nowszy plik)
                if stary is None or (not szac, nr_pliku) >= (not stary[0], stary[1]):
                    najlepszy[(od, rodzaj)] = (szac, nr_pliku)
    return {od for (od, _), (szac, _) in najlepszy.items() if szac}, bledne


def oznacz_szacunki(wynik: WynikElicznika, szacunki: set[datetime]) -> None:
    ody = {g.od for g in wynik.godziny}
    for g in wynik.godziny:
        g.szacunek = g.od in szacunki
    wynik.szacunki_bez_godziny = len(szacunki - ody)


def wiersze_do_bazy(wynik: WynikElicznika, household_id: str, zrodlo: str = "elicznik_csv") -> list[dict]:
    return [{
        "household_id": household_id,
        "od": g.od.isoformat(),
        "pobor_kwh": g.pobor,
        "oddanie_kwh": g.oddanie,
        "pobor_bil_kwh": g.pobor_bil,
        "oddanie_bil_kwh": g.oddanie_bil,
        "szacunek": g.szacunek,
        "zrodlo": zrodlo,
    } for g in wynik.godziny]
