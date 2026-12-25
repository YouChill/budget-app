"""Parser dziennych danych pompy ciepła (Panasonic Aquarea Smart Cloud).

Format (F3 — potwierdzony na pliku właściciela 2026-12-09): `aquarea_dzienne.csv`,
separator `,`, kropka dziesiętna, końce linii CRLF, nagłówek
`data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c`, data RRRR-MM-DD.

Reguły (#166, doprecyzowane na danych):
  * przed 25.01.2023 same zera = brak danych → wiersze pomijane;
  * plik sięga w przyszłość (zera, pusta temperatura) → pomijane dni po ostatnim
    dniu z danymi i po `do_dnia` (domyślnie wczoraj);
  * przerwa w chmurze: same zera i pusta temperatura → NULL, niezależnie od
    miesiąca (dni z danymi mają zawsze temperaturę);
  * same zera z temperaturą w dniu bezpośrednio przed taką przerwą albo po niej
    (chmura przestała odpowiadać w ciągu dnia) → też NULL, temperatura zostaje;
  * pozostałe zera z temperaturą — bez zmian, w raporcie jako podejrzane;
  * pusta temperatura → NULL.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from .pliki import BladFormatu, TrescCsv, data as parsuj_date, komorka, liczba, wczytaj_csv

DANE_OD = date(2023, 1, 25)
DZIEN = timedelta(days=1)
TEMP_BRAK = 126


@dataclass
class Dzien:
    data: date
    ogrzewanie: Decimal | None
    cwu: Decimal | None
    chlodzenie: Decimal | None
    temp_zewn: Decimal | None

    def zera(self) -> bool:
        return self.ogrzewanie == 0 and self.cwu == 0 and self.chlodzenie in (None, 0)

    def bez_danych(self) -> bool:
        """Doba, której chmura nie ma: same zera i pusta temperatura."""
        return self.zera() and self.temp_zewn is None

    def ma_dane(self) -> bool:
        return self.temp_zewn is not None or any(x for x in (self.ogrzewanie, self.cwu, self.chlodzenie))


@dataclass
class WynikAquarea:
    dni: list[Dzien]
    pominiete_przed: int = 0
    pominiete_przyszle: int = 0
    wyzerowane_przerwy: list[date] = field(default_factory=list)
    podejrzane_zera: list[date] = field(default_factory=list)
    bez_temperatury: list[date] = field(default_factory=list)  # dni z danymi pompy, ale bez temperatury


def wczytaj_dzienne(sciezka: Path | str | TrescCsv, do_dnia: date | None = None) -> WynikAquarea:
    do_dnia = do_dnia or date.today() - timedelta(days=1)
    t = wczytaj_csv(sciezka)
    i_data = t.indeks("data")
    i_ogrz = t.indeks("ogrzewanie_kwh", "ogrzewanie")
    i_cwu = t.indeks("cwu_kwh", "cwu")
    i_chl = t.indeks("chlodzenie_kwh", "chlodzenie", wymagana=False)
    i_temp = t.indeks("temp_zewn_c", "temp")  # bez niej nie da się rozpoznać przerw w chmurze
    wszystkie: list[Dzien] = []
    widziane: set[date] = set()
    for nr, w in t.wiersze:
        try:
            d = parsuj_date(komorka(w, i_data))
            dz = Dzien(d, liczba(komorka(w, i_ogrz)), liczba(komorka(w, i_cwu)),
                       liczba(komorka(w, i_chl)), liczba(komorka(w, i_temp)))
        except BladFormatu as e:
            raise BladFormatu(f"{sciezka}:{nr}: {e}") from e
        if d in widziane:
            raise BladFormatu(f"{sciezka}:{nr}: data {d} powtórzona")
        widziane.add(d)
        wszystkie.append(dz)
    if wszystkie and all(d.temp_zewn is None for d in wszystkie):
        raise BladFormatu(f"{sciezka}: kolumna temperatury jest pusta we wszystkich wierszach — "
                          "bez niej nie da się odróżnić przerwy w chmurze od prawdziwego zera")
    return zastosuj_reguly(wszystkie, do_dnia)


def zastosuj_reguly(wszystkie: list[Dzien], do_dnia: date) -> WynikAquarea:
    """Reguły jakości danych z #166 — wspólne dla pliku i odpowiedzi API (#167)."""
    wszystkie = sorted(wszystkie, key=lambda x: x.data)
    z_danymi = [d.data for d in wszystkie if d.ma_dane()]
    koniec = min(do_dnia, z_danymi[-1]) if z_danymi else do_dnia
    # puste dni z przyszłości (plik sięga poza dziś) to nie przerwa w chmurze
    kres = max(do_dnia, z_danymi[-1]) if z_danymi else do_dnia
    przerwa = {d.data for d in wszystkie if d.bez_danych() and d.data <= kres}

    wynik = WynikAquarea(dni=[])
    for dz in wszystkie:
        if dz.data < DANE_OD:
            wynik.pominiete_przed += 1
            continue
        if dz.data > koniec:
            wynik.pominiete_przyszle += 1
            continue
        if dz.zera() and przerwa & {dz.data - DZIEN, dz.data, dz.data + DZIEN}:
            dz.ogrzewanie = dz.cwu = dz.chlodzenie = None
            wynik.wyzerowane_przerwy.append(dz.data)
        elif dz.zera():
            wynik.podejrzane_zera.append(dz.data)
        elif dz.temp_zewn is None and dz.ma_dane():
            wynik.bez_temperatury.append(dz.data)
        wynik.dni.append(dz)
    return wynik


def z_odpowiedzi(rekordy: list[dict], do_dnia: date) -> WynikAquarea:
    """Dzienne rekordy `historyDataList` z Aquarea Smart Cloud (tryb miesięczny, #167).

    `dataTime` = RRRRMMDD; zużycie w kWh. Temperatura 126 to znacznik czujnika bez
    odczytu, ujemne zużycie jest niemożliwe — oba → NULL.
    """
    for pole in ("dataTime", "heatConsumption", "tankConsumption", "outdoorTemp"):
        if rekordy and not any(pole in r for r in rekordy):
            raise BladFormatu(f"Aquarea: w odpowiedzi nie ma pola {pole} — Panasonic mógł zmienić API")
    dni: dict[date, Dzien] = {}
    for r in rekordy:
        try:
            d = datetime.strptime(re.sub(r"\D", "", str(r["dataTime"]))[:8], "%Y%m%d").date()
            zuzycie = [_liczba_api(r.get(k)) for k in ("heatConsumption", "tankConsumption", "coolConsumption")]
            temp = _liczba_api(r.get("outdoorTemp"))
        except (KeyError, ValueError, TypeError, InvalidOperation) as e:
            raise BladFormatu(f"Aquarea: nieznany format rekordu dziennego ({type(e).__name__}: {e}) — "
                              "Panasonic mógł zmienić API") from e
        if d in dni:
            raise BladFormatu(f"Aquarea: data {d} powtórzona w odpowiedzi")
        ogrz, cwu, chl = (None if x is not None and x < 0 else x for x in zuzycie)
        dni[d] = Dzien(d, ogrz, cwu, chl, None if temp == TEMP_BRAK else temp)
    return zastosuj_reguly(list(dni.values()), do_dnia)


def _liczba_api(x) -> Decimal | None:
    return None if x is None or x == "" else Decimal(str(x))


def ogranicz(wynik: WynikAquarea, od: date | None, do: date) -> None:
    """Zostawia dni z zakresu [od, do] — po regułach, bo te patrzą na dni sąsiednie."""
    def w_zakresie(d: date) -> bool:
        return (od is None or d >= od) and d <= do
    wynik.dni = [d for d in wynik.dni if w_zakresie(d.data)]
    for nazwa in ("wyzerowane_przerwy", "podejrzane_zera", "bez_temperatury"):
        setattr(wynik, nazwa, [d for d in getattr(wynik, nazwa) if w_zakresie(d)])


def wiersze_do_bazy(wynik: WynikAquarea, household_id: str) -> list[dict]:
    return [{
        "household_id": household_id,
        "data": d.data.isoformat(),
        "ogrzewanie_kwh": d.ogrzewanie,
        "cwu_kwh": d.cwu,
        "chlodzenie_kwh": d.chlodzenie,
        "temp_zewn_c": d.temp_zewn,
    } for d in wynik.dni]
