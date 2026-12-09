"""Parser dziennych danych pompy ciepła (Panasonic Aquarea Smart Cloud).

Format (F3 — potwierdzony na pliku właściciela 2026-12-09): `aquarea_dzienne.csv`,
separator `,`, kropka dziesiętna, końce linii CRLF, nagłówek
`data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c`, data RRRR-MM-DD.

Reguły (#166, doprecyzowane na danych):
  * przed 25.01.2023 same zera = brak danych → wiersze pomijane;
  * plik sięga w przyszłość (zera, pusta temperatura) → pomijane dni po ostatnim
    dniu z danymi i po `do_dnia` (domyślnie wczoraj);
  * przerwa w chmurze: zerowe ogrzewanie i CWU w sezonie grzewczym → NULL
    (reguła z danych, nie z dat — CWU zużywa energię codziennie, więc doba
    z zerami w zimie to brak danych, nie brak zużycia);
  * zera poza sezonem — bez zmian, w raporcie jako podejrzane;
  * pusta temperatura → NULL.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

from .pliki import BladFormatu, data as parsuj_date, komorka, liczba, wczytaj_csv

DANE_OD = date(2023, 1, 25)
MIESIACE_SEZONU = {10, 11, 12, 1, 2, 3, 4}


@dataclass
class Dzien:
    data: date
    ogrzewanie: Decimal | None
    cwu: Decimal | None
    chlodzenie: Decimal | None
    temp_zewn: Decimal | None

    def zera(self) -> bool:
        return self.ogrzewanie == 0 and self.cwu == 0 and self.chlodzenie in (None, 0)

    def ma_dane(self) -> bool:
        return self.temp_zewn is not None or any(x for x in (self.ogrzewanie, self.cwu, self.chlodzenie))


@dataclass
class WynikAquarea:
    dni: list[Dzien]
    pominiete_przed: int = 0
    pominiete_przyszle: int = 0
    wyzerowane_przerwy: list[date] = field(default_factory=list)
    podejrzane_zera: list[date] = field(default_factory=list)


def wczytaj_dzienne(sciezka: Path | str, do_dnia: date | None = None) -> WynikAquarea:
    do_dnia = do_dnia or date.today() - timedelta(days=1)
    t = wczytaj_csv(sciezka)
    i_data = t.indeks("data")
    i_ogrz = t.indeks("ogrzewanie_kwh", "ogrzewanie")
    i_cwu = t.indeks("cwu_kwh", "cwu")
    i_chl = t.indeks("chlodzenie_kwh", "chlodzenie", wymagana=False)
    i_temp = t.indeks("temp_zewn_c", "temp", wymagana=False)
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
    wszystkie.sort(key=lambda x: x.data)
    z_danymi = [d.data for d in wszystkie if d.ma_dane()]
    koniec = min(do_dnia, z_danymi[-1]) if z_danymi else do_dnia

    wynik = WynikAquarea(dni=[])
    for dz in wszystkie:
        if dz.data < DANE_OD:
            wynik.pominiete_przed += 1
            continue
        if dz.data > koniec:
            wynik.pominiete_przyszle += 1
            continue
        if dz.zera() and dz.data.month in MIESIACE_SEZONU:
            dz.ogrzewanie = dz.cwu = dz.chlodzenie = None
            wynik.wyzerowane_przerwy.append(dz.data)
        elif dz.zera():
            wynik.podejrzane_zera.append(dz.data)
        wynik.dni.append(dz)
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
