"""Parsery eksportów CSV z arkusza „Fotowoltaika i pompa ciepła”.

Zakładki (struktura potwierdzona przez właściciela 2026-12-09, F4):
  * „Odczyty” — nagłówek w 1. wierszu: Miesiąc;Rok;Mies.;Pobór z sieci (kWh);
    Produkcja (kWh);Oddana do sieci (kWh);Autokonsumpcja (kWh);Uwagi.
    Miesięczne ILOŚCI kWh (nie stany licznika). Autokonsumpcja wyliczona
    (produkcja − oddanie) — nie importowana, tylko kontrola.
  * „eLicznik dziennie” — nagłówek w 4. wierszu (od „Data”), do porównania sum.
  * „Aquarea” (miesięcznie) — nagłówek w 4. wierszu (od „Miesiąc”), do porównania sum;
    pod tabelą miesięcy, po pustym wierszu, jest druga tabela (sezony grzewcze) — pomijana.
Separator ';' lub ',', przecinek dziesiętny, pusta komórka = brak (NULL ≠ 0).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from pathlib import Path

from .pliki import BladFormatu, data as parsuj_date, komorka, liczba, miesiac as parsuj_miesiac, wczytaj_csv

# Odczyty miesięczne sprzed eLicznika: do 03.2022 włącznie (#166: „2019 – 03.2022”).
ODCZYTY_DO = date(2022, 3, 1)
TOLERANCJA_AUTOKONSUMPCJI = Decimal("0.1")


@dataclass
class OdczytMiesieczny:
    miesiac: date
    pobor: Decimal | None
    produkcja: Decimal | None
    oddanie: Decimal | None
    uwagi: str | None


@dataclass
class WynikOdczytow:
    odczyty: list[OdczytMiesieczny]
    pominiete_po: int = 0
    niezgodna_autokonsumpcja: list[tuple[date, Decimal, Decimal]] = field(default_factory=list)  # (mies., arkusz, wyliczona)


def wczytaj_odczyty(sciezka: Path | str, do_miesiaca: date = ODCZYTY_DO) -> WynikOdczytow:
    t = wczytaj_csv(sciezka, pierwsza_kolumna="Miesiąc")
    i_mies = t.indeks("Miesiąc")
    i_pob = t.indeks("Pobór z sieci (kWh)", "pobór")
    i_prod = t.indeks("Produkcja (kWh)", "produkcja")
    i_odd = t.indeks("Oddana do sieci (kWh)", "oddan")
    i_auto = t.indeks("Autokonsumpcja (kWh)", "autokonsumpcja", wymagana=False)
    i_uw = t.indeks("Uwagi", wymagana=False)
    wynik = WynikOdczytow(odczyty=[])
    widziane: set[date] = set()
    for nr, w in t.wiersze:
        try:
            m = parsuj_miesiac(komorka(w, i_mies))
            o = OdczytMiesieczny(m, liczba(komorka(w, i_pob)), liczba(komorka(w, i_prod)),
                                 liczba(komorka(w, i_odd)), komorka(w, i_uw).strip() or None)
            auto = liczba(komorka(w, i_auto))
        except BladFormatu as e:
            raise BladFormatu(f"{sciezka}:{nr}: {e}") from e
        if m in widziane:
            raise BladFormatu(f"{sciezka}:{nr}: miesiąc {m:%Y-%m} powtórzony")
        widziane.add(m)
        if m > do_miesiaca:
            wynik.pominiete_po += 1
            continue
        for nazwa, x in (("pobór", o.pobor), ("produkcja", o.produkcja), ("oddanie", o.oddanie)):
            if x is not None and x < 0:
                raise BladFormatu(f"{sciezka}:{nr}: ujemne {nazwa}")
        if auto is not None and o.produkcja is not None and o.oddanie is not None:
            wyliczona = o.produkcja - o.oddanie
            if abs(wyliczona - auto) > TOLERANCJA_AUTOKONSUMPCJI:
                wynik.niezgodna_autokonsumpcja.append((m, auto, wyliczona))
        wynik.odczyty.append(o)
    wynik.odczyty.sort(key=lambda x: x.miesiac)
    return wynik


def odczyty_do_bazy(wynik: WynikOdczytow, household_id: str) -> list[dict]:
    return [{
        "household_id": household_id,
        "miesiac": o.miesiac.isoformat(),
        "pobor_kwh": o.pobor,
        "produkcja_kwh": o.produkcja,
        "oddanie_kwh": o.oddanie,
        "uwagi": o.uwagi,
    } for o in wynik.odczyty]


@dataclass
class DzienArkusza:
    pobor: Decimal | None
    oddanie: Decimal | None
    pobor_bil: Decimal | None
    oddanie_bil: Decimal | None
    godzin_z_odczytem: Decimal | None
    ogrzewanie: Decimal | None
    cwu: Decimal | None
    godzin_szacowanych: Decimal | None


def wczytaj_elicznik_dziennie(sciezka: Path | str, wymagaj_szacunkow: bool = False) -> dict[date, DzienArkusza]:
    """`wymagaj_szacunkow` — brak kolumny „Godzin szacowanych…” jest błędem (źródło flagi szacunku)."""
    t = wczytaj_csv(sciezka, pierwsza_kolumna="Data")
    kol = [t.indeks("Data"), t.indeks("Pobór (kWh)"), t.indeks("Oddanie (kWh)"),
           t.indeks("Pobór po zbilansowaniu (kWh)"), t.indeks("Oddanie po zbilansowaniu (kWh)"),
           t.indeks("Godzin z odczytem", wymagana=False), t.indeks("Pompa: ogrzewanie (kWh)", wymagana=False),
           t.indeks("Pompa: CWU (kWh)", wymagana=False), t.indeks("Godzin szacowanych", wymagana=wymagaj_szacunkow)]
    wynik: dict[date, DzienArkusza] = {}
    for nr, w in t.wiersze:
        try:
            d = parsuj_date(komorka(w, kol[0]))
            if d in wynik:
                raise BladFormatu(f"data {d} powtórzona")
            dz = DzienArkusza(*(liczba(komorka(w, i)) for i in kol[1:]))
            n = dz.godzin_szacowanych
            if n is not None and (n != int(n) or not 0 <= n <= 25):
                raise BladFormatu(f"godziny szacowane: {n} — oczekiwano liczby całkowitej 0–25")
            wynik[d] = dz
        except BladFormatu as e:
            raise BladFormatu(f"{sciezka}:{nr}: {e}") from e
    return wynik


@dataclass
class MiesiacAquarea:
    ogrzewanie: Decimal | None
    cwu: Decimal | None
    razem: Decimal | None


def _tylko_tabela_miesiecy(wiersze: list[tuple[int, list[str]]], i_mies: int) -> list[tuple[int, list[str]]]:
    """Ucina wiersze pod tabelą miesięcy (sezony grzewcze, opis).

    Tabela kończy się na pustym wierszu, po którym nie ma już żadnego miesiąca.
    Wiersz bez poprawnego miesiąca wewnątrz tabeli zostaje — parser zgłosi błąd.
    `wiersze` nie zawierają pustych, pusty wiersz widać jako przeskok numeru.
    """
    def jest_miesiacem(w: list[str]) -> bool:
        try:
            parsuj_miesiac(komorka(w, i_mies))
        except BladFormatu:
            return False
        return True

    ostatni = max((i for i, (_, w) in enumerate(wiersze) if jest_miesiacem(w)), default=-1)
    for i in range(ostatni + 1, len(wiersze)):
        if i > 0 and wiersze[i][0] > wiersze[i - 1][0] + 1:
            return wiersze[:i]
    return wiersze


def wczytaj_aquarea_miesiecznie(sciezka: Path | str) -> dict[date, MiesiacAquarea]:
    t = wczytaj_csv(sciezka, pierwsza_kolumna="Miesiąc")
    kol = [t.indeks("Miesiąc"), t.indeks("Ogrzewanie domu (kWh)", "ogrzewanie"),
           t.indeks("Ciepła woda CWU (kWh)", "cwu"), t.indeks("Pompa razem (kWh)", "razem", wymagana=False)]
    wynik: dict[date, MiesiacAquarea] = {}
    for nr, w in _tylko_tabela_miesiecy(t.wiersze, kol[0]):
        try:
            m = parsuj_miesiac(komorka(w, kol[0]))
            if m in wynik:
                raise BladFormatu(f"miesiąc {m:%Y-%m} powtórzony")
            wynik[m] = MiesiacAquarea(*(liczba(komorka(w, i)) for i in kol[1:]))
        except BladFormatu as e:
            raise BladFormatu(f"{sciezka}:{nr}: {e}") from e
    return wynik
