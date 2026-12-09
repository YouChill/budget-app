"""Parser dziennych danych pompy ciepła (Panasonic Aquarea Smart Cloud).

FORMAT — założenie do potwierdzenia (F3 w #166): CSV z kolumną daty i kolumnami
kWh rozpoznawanymi po nazwie (ogrzewanie / heat, CWU / tank / dhw,
chłodzenie / cool, temperatura zewnętrzna / outdoor). Separator ';' lub ','.

Reguły z #166:
  * przed 25.01.2023 same zera = brak danych → wiersze pomijane;
  * przerwy w chmurze (zera przy normalnym zużyciu domu) → NULL; okresy znane
    z #166 w PRZERWY_CHMURY, dodatkowe przez parametr;
  * dni z zerowym ogrzewaniem i CWU w sezonie grzewczym poza znanymi przerwami
    trafiają do raportu jako podejrzane (bez zmiany wartości).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from pathlib import Path

from .pliki import BladFormatu, data as parsuj_date, komorka, liczba, wczytaj_csv

DANE_OD = date(2023, 1, 25)
PRZERWY_CHMURY: list[tuple[date, date]] = [(date(2024, 1, 27), date(2024, 2, 3))]
MIESIACE_SEZONU = {10, 11, 12, 1, 2, 3, 4}


@dataclass
class Dzien:
    data: date
    ogrzewanie: Decimal | None
    cwu: Decimal | None
    chlodzenie: Decimal | None
    temp_zewn: Decimal | None


@dataclass
class WynikAquarea:
    dni: list[Dzien]
    pominiete_przed: int = 0
    wyzerowane_przerwy: list[date] = field(default_factory=list)
    podejrzane_zera: list[date] = field(default_factory=list)


def _w_przerwie(d: date, przerwy) -> bool:
    return any(a <= d <= b for a, b in przerwy)


def wczytaj_dzienne(sciezka: Path | str, przerwy: list[tuple[date, date]] | None = None) -> WynikAquarea:
    przerwy = PRZERWY_CHMURY + (przerwy or [])
    t = wczytaj_csv(sciezka)
    i_data = t.indeks("data", "date", "dzień", "dzien")
    i_ogrz = t.indeks("ogrzewanie_kwh", "ogrzewanie", "heat")
    i_cwu = t.indeks("cwu_kwh", "cwu", "tank", "dhw")
    i_chl = t.indeks("chlodzenie_kwh", "chłodzenie", "chlodzenie", "cool", wymagana=False)
    i_temp = t.indeks("temp_zewn_c", "temp", "outdoor", wymagana=False)
    wynik = WynikAquarea(dni=[])
    widziane: set[date] = set()
    for nr, w in t.wiersze:
        try:
            d = parsuj_date(komorka(w, i_data)[:10])
            dz = Dzien(d, liczba(komorka(w, i_ogrz)), liczba(komorka(w, i_cwu)),
                       liczba(komorka(w, i_chl)), liczba(komorka(w, i_temp)))
        except BladFormatu as e:
            raise BladFormatu(f"{sciezka}:{nr}: {e}") from e
        if d in widziane:
            raise BladFormatu(f"{sciezka}:{nr}: data {d} powtórzona")
        widziane.add(d)
        if d < DANE_OD:
            wynik.pominiete_przed += 1
            continue
        energia = [x for x in (dz.ogrzewanie, dz.cwu, dz.chlodzenie) if x is not None]
        zera = bool(energia) and all(x == 0 for x in energia)
        if zera and _w_przerwie(d, przerwy):
            dz.ogrzewanie = dz.cwu = dz.chlodzenie = None
            wynik.wyzerowane_przerwy.append(d)
        elif zera and d.month in MIESIACE_SEZONU:
            wynik.podejrzane_zera.append(d)
        wynik.dni.append(dz)
    wynik.dni.sort(key=lambda x: x.data)
    return wynik


def wiersze_do_bazy(wynik: WynikAquarea, household_id: str) -> list[dict]:
    return [{
        "household_id": household_id,
        "data": d.data.isoformat(),
        "ogrzewanie_kwh": d.ogrzewanie,
        "cwu_kwh": d.cwu,
        "chlodzenie_kwh": d.chlodzenie,
        "temp_zewn_c": d.temp_zewn,
    } for d in wynik.dni]
