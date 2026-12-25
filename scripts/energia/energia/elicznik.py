"""Parsery eLicznika (Tauron): surowe eksporty ze statusem i połączony plik godzinowy.

Używane przez import historii (#166) i ścieżkę awaryjną `energia sync` (#167).

Surowy eksport (F2 — format potwierdzony na próbkach właściciela 2026-12-09):
  * UTF-8, separator `;`, każdy wiersz kończy się `;`; nagłówek
    `Data; Strefa; Wartość ;Rodzaj;Status;` (spacje wokół nazw);
  * `Data` = `RRRR-MM-DD H:00`, etykieta 1:00…24:00 = KONIEC godziny lokalnej;
    wiosną brak 3:00 (23 wiersze), jesienią 3:00 dwa razy (25 wierszy) —
    kolejność w pliku zachowana, więc kompletna doba liczona pozycyjnie;
  * `Rodzaj`: `pobór [kWh]`, `oddanie [kWh]`, `pobrana po zbilansowaniu [kWh]`,
    `oddana po zbilansowaniu [kWh]`; plik „pionowy” (rodzaj po rodzaju);
  * `Status`: w próbkach tylko `licznik`. ZAŁOŻENIE do potwierdzenia: każdy inny
    status = szacunek; nieznane wartości są wypisywane w raporcie;
  * wierszy „po zbilansowaniu” nie ma przed 1.04.2022 — brak wiersza = NULL.

Połączony plik godzinowy (F1 — potwierdzony na pliku właściciela 2026-12-09):
`data;godzina_od;pobor_kwh;oddanie_kwh;pobor_po_zbilansowaniu_kwh;
oddanie_po_zbilansowaniu_kwh`, przecinek dziesiętny, `godzina_od` = 0–23 =
POCZĄTEK godziny lokalnej; wiosną 23 wiersze (brak 2), jesienią tylko 24 —
pojedyncze `2` to CET, godzina CEST 02–03 jest zgubiona. Puste pole = NULL.
Razem z surowymi eksportami: F2 ma pierwszeństwo dla godzin, które obejmuje.
"""
from __future__ import annotations

import os
import re
from collections import Counter, OrderedDict, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from .czas import etykieta, godzin_w_dobie, lokalna_doba, przelicz_dobe
from .pliki import BladFormatu, BrakPliku, TrescCsv, data as parsuj_date, komorka, liczba, wczytaj_csv

# Wartości po bilansowaniu godzinowym są dopiero od tej daty (#166).
BILANSOWANIE_OD = date(2022, 4, 1)
STATUS_ODCZYTU = "licznik"
RODZAJE = ("pobor", "oddanie", "pobor_bil", "oddanie_bil")


@dataclass
class Godzina:
    od: datetime  # UTC, początek godziny
    pobor: Decimal | None
    oddanie: Decimal | None
    pobor_bil: Decimal | None
    oddanie_bil: Decimal | None
    szacunek: bool = False
    rodzaje: set[str] = field(default_factory=set, compare=False, repr=False)  # obecne w surowym eksporcie


@dataclass
class SzacunkiArkusza:
    """Flaga szacunku z arkusza („Godzin szacowanych przez Tauron (CBP)”) — do raportu."""
    godzin_w_arkuszu: Decimal = Decimal(0)                            # suma z arkusza (wszystkie doby)
    oznaczone_godziny: int = 0                                        # godzin, którym arkusz nadał szacunek
    pelne: list[date] = field(default_factory=list)                   # liczba ≥ godzin doby w imporcie
    czesciowe: dict[date, Decimal] = field(default_factory=dict)      # mniej niż doba: doba → liczba z arkusza
    oznaczone_w_dobie: dict[date, int] = field(default_factory=dict)  # doba → godziny faktycznie oznaczone
    z_surowych: list[date] = field(default_factory=list)              # cała doba w surowym eksporcie — arkusz pominięty
    bez_wierszy: list[date] = field(default_factory=list)             # szacunek w arkuszu, brak doby w imporcie


@dataclass
class WynikElicznika:
    godziny: list[Godzina]
    bledne_doby: dict[date, str] = field(default_factory=dict)       # doba → przyczyna (pominięta)
    doby_bez_odczytu: list[date] = field(default_factory=list)       # pobór i oddanie → NULL
    doby_same_zera: list[date] = field(default_factory=list)         # wszystkie cztery wartości 0 przez dobę → NULL
    bil_wyzerowane_przed: int = 0                                     # godzin z bil przed 1.04.2022 → NULL
    szacunki_bez_godziny: int = 0                                     # szacunek w surowym, brak w godzinowym
    statusy: Counter = field(default_factory=Counter)                 # status → liczba wierszy (surowe)
    konflikty_wartosci: int = 0                                       # (godzina, rodzaj) z różnymi wartościami w plikach
    z_surowych_wspolne: int = 0                                       # godziny obecne w F1 i F2
    z_surowych_nadpisane: int = 0                                     # godziny F1 zmienione przez F2
    z_surowych_dodane: int = 0                                        # godziny tylko w F2 (np. zgubione CEST)
    godziny_dodane: set[datetime] = field(default_factory=set)        # `od` godzin tylko w F2
    godziny_z_surowych: set[datetime] = field(default_factory=set)    # `od` godzin ze statusem z F2
    szacunki_arkusza: SzacunkiArkusza | None = None                   # None = nie użyto arkusza
    doby_z_surowych: set[date] = field(default_factory=set)           # doby pokryte surowym eksportem (znany status)


def _po_dobach(wiersze):
    """Grupuje wiersze wg doby z zachowaniem kolejności pliku."""
    doby: OrderedDict[date, list] = OrderedDict()
    for w in wiersze:
        doby.setdefault(w[0], []).append(w)
    return doby


def wczytaj_godzinowe(sciezka: Path | str, semantyka: str = "poczatek") -> WynikElicznika:
    """Połączony plik godzinowy (F1). Jesienią 24 wiersze z pojedynczym `2` = CET
    (godzina CEST 02–03 zgubiona → dziura w raporcie, uzupełniana z F2)."""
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
            ody = przelicz_dobe(dzien, [w[1] for w in ws], semantyka, pojedyncza="zima")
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
        # pełna doba samych zer (pobór, oddanie i obie po bilansowaniu) = brak odczytu:
        # dom nie zużywa zera przez całą dobę; przed 1.04.2022 bilans jest NULL, więc reguła nie działa
        elif len(gs) == godzin_w_dobie(dzien) and all(getattr(g, r) == 0 for g in gs for r in RODZAJE):
            _wyczysc(gs)
            wynik.doby_same_zera.append(dzien)


def _wyczysc(godziny: list[Godzina]) -> None:
    for g in godziny:
        for r in RODZAJE:
            setattr(g, r, None)


def rodzaj(tekst: str) -> str:
    """'pobór [kWh]' → pobor, 'oddana po zbilansowaniu [kWh]' → oddanie_bil."""
    t = tekst.strip().lower()
    baza = "pobor" if t.startswith("pob") else "oddanie" if t.startswith("odd") else None
    if baza is None:
        raise BladFormatu(f"nieznany Rodzaj: {tekst!r} (oczekiwano pobór/oddanie[ po zbilansowaniu])")
    return baza + ("_bil" if "zbil" in t else "")


def wczytaj_surowe(sciezki: list[Path | str], semantyka: str = "koniec",
                   status_odczytu: str = STATUS_ODCZYTU) -> WynikElicznika:
    """Surowe eksporty eLicznika (F2) → godziny z wartościami i flagą szacunku.

    Ten sam wiersz może być w kilku plikach: deduplikacja po (godzina, rodzaj);
    przy różnym statusie wygrywa odczyt (status = `licznik`), przy równym — nowszy
    plik (mtime). Godzina jest szacunkiem, jeśli którykolwiek rodzaj nim jest.
    Brak wiersza danego rodzaju = NULL.
    """
    try:
        pliki = sorted((Path(s) for s in sciezki), key=lambda p: (os.path.getmtime(p), str(p)))
    except OSError as e:
        raise BrakPliku(f"{e.filename} — nie ma takiego pliku; bez surowych eksportów pomiń --elicznik-surowe") from e
    return wczytaj_surowe_kolejno(pliki, semantyka, status_odczytu)


def wczytaj_surowe_kolejno(pliki: list[Path | TrescCsv], semantyka: str = "koniec",
                           status_odczytu: str = STATUS_ODCZYTU) -> WynikElicznika:
    """Jak `wczytaj_surowe`, ale kolejność (od najstarszego) podaje wywołujący — także
    dla treści pobranej z sieci (`TrescCsv`)."""
    najlepszy: dict[tuple[datetime, str], tuple[bool, int, Decimal | None]] = {}
    wynik = WynikElicznika(godziny=[])
    konflikty: set[tuple[datetime, str]] = set()
    oczekiwany = status_odczytu.strip().lower()
    for nr_pliku, sciezka in enumerate(pliki):
        t = wczytaj_csv(sciezka)
        i_data, i_wart = t.indeks("data"), t.indeks("wartość", "wartosc")
        i_rodz, i_stat = t.indeks("rodzaj"), t.indeks("status")
        grupy: OrderedDict[tuple[date, str], list[tuple[int, bool, Decimal | None]]] = OrderedDict()
        for nr, w in t.wiersze:
            try:
                tekst = komorka(w, i_data).strip()
                m = re.fullmatch(r"(\S+)\s+(\S+)", tekst)
                if not m:
                    raise BladFormatu(f"oczekiwano „RRRR-MM-DD H:00” w kolumnie Data, jest {tekst!r}")
                status = komorka(w, i_stat).strip().lower()
                wynik.statusy[status] += 1
                klucz = (parsuj_date(m[1]), rodzaj(komorka(w, i_rodz)))
                grupy.setdefault(klucz, []).append((etykieta(m[2]), status != oczekiwany, liczba(komorka(w, i_wart))))
            except BladFormatu as e:
                raise BladFormatu(f"{sciezka}:{nr}: {e}") from e
        for (dzien, rodz), ws in grupy.items():
            try:
                ody = przelicz_dobe(dzien, [e for e, _, _ in ws], semantyka)
            except BladFormatu as e:
                wynik.bledne_doby[dzien] = f"{sciezka.name} ({rodz}): {e}"
                continue
            for od, (_, szac, wart) in zip(ody, ws):
                stary = najlepszy.get((od, rodz))
                if stary is not None and stary[2] != wart:
                    konflikty.add((od, rodz))
                # odczyt > szacunek, potem nowszy plik
                if stary is None or (not szac, nr_pliku) >= (not stary[0], stary[1]):
                    najlepszy[(od, rodz)] = (szac, nr_pliku, wart)
    wynik.konflikty_wartosci = len(konflikty)
    # doba z błędem w którymkolwiek rodzaju — cała pominięta (nie mieszamy połówek)
    godziny: dict[datetime, Godzina] = {}
    for (od, rodz), (szac, _, wart) in najlepszy.items():
        if lokalna_doba(od) in wynik.bledne_doby:
            continue
        g = godziny.setdefault(od, Godzina(od, None, None, None, None))
        setattr(g, rodz, wart)
        g.rodzaje.add(rodz)
        g.szacunek = g.szacunek or szac
    wynik.godziny = sorted(godziny.values(), key=lambda g: g.od)
    wynik.godziny_z_surowych = {g.od for g in wynik.godziny}
    wynik.doby_z_surowych = {lokalna_doba(g.od) for g in wynik.godziny}
    _zastosuj_reguly(wynik)
    return wynik


def ogranicz(wynik: WynikElicznika, od: date | None, do: date) -> int:
    """Zostawia doby z zakresu [od, do]; zwraca liczbę odrzuconych godzin (#167)."""
    def w_zakresie(d: date) -> bool:
        return (od is None or d >= od) and d <= do
    przed = len(wynik.godziny)
    wynik.godziny = [g for g in wynik.godziny if w_zakresie(lokalna_doba(g.od))]
    wynik.bledne_doby = {d: p for d, p in wynik.bledne_doby.items() if w_zakresie(d)}
    wynik.doby_bez_odczytu = [d for d in wynik.doby_bez_odczytu if w_zakresie(d)]
    wynik.doby_same_zera = [d for d in wynik.doby_same_zera if w_zakresie(d)]
    return przed - len(wynik.godziny)


def puste_godziny(wynik: WynikElicznika) -> int:
    """Godzina z poborem i oddaniem = 0, w której wartości po bilansowaniu są zerem albo ich
    nie ma, to brak odczytu → wszystkie cztery NULL (#167, #206).

    Tylko dla synchronizacji: świeża doba bywa gotowa częściowo, a zapisane zera
    wyglądałyby jak odczyt i nikt by ich nie uzupełnił. Import historii zostawia 0.
    Zwraca liczbę takich godzin."""
    puste = [g for g in wynik.godziny if g.pobor == 0 and g.oddanie == 0
             and not g.pobor_bil and not g.oddanie_bil]
    _wyczysc(puste)
    return len(puste)


def nieznane_statusy(wynik: WynikElicznika, status_odczytu: str = STATUS_ODCZYTU) -> dict[str, int]:
    return {s: n for s, n in wynik.statusy.items() if s != status_odczytu.strip().lower()}


def scal(wynik: WynikElicznika, surowe: WynikElicznika) -> None:
    """Plik godzinowy (F1) + surowe eksporty (F2): F2 ma pierwszeństwo dla godzin,
    które obejmuje — nadpisuje wartości rodzajów obecnych w F2 i flagę szacunku,
    dodaje godziny, których F1 nie ma (np. godzinę CEST 02–03 zgubioną jesienią).
    Godziny tylko z F1: szacunek = false (F1 nie ma statusu), chyba że nada go
    arkusz — `oznacz_szacunki_z_arkusza`."""
    f1 = {g.od: g for g in wynik.godziny}
    for g2 in surowe.godziny:
        g = f1.get(g2.od)
        if g is None:
            f1[g2.od] = g2
            wynik.godziny_dodane.add(g2.od)
            wynik.z_surowych_dodane += 1
            continue
        wynik.z_surowych_wspolne += 1
        if any(getattr(g, r) != getattr(g2, r) for r in g2.rodzaje):
            wynik.z_surowych_nadpisane += 1
        for r in g2.rodzaje:
            setattr(g, r, getattr(g2, r))
        g.szacunek = g2.szacunek
    wynik.godziny = sorted(f1.values(), key=lambda g: g.od)
    for dzien, przyczyna in surowe.bledne_doby.items():
        wynik.bledne_doby.setdefault(dzien, przyczyna)
    wynik.statusy = surowe.statusy
    wynik.konflikty_wartosci = surowe.konflikty_wartosci
    # doby wyzerowane regułą w F1 lub F2 zostają, chyba że drugie źródło przywróciło wartości
    po_dobach: dict[date, list[Godzina]] = defaultdict(list)
    for g in wynik.godziny:
        po_dobach[lokalna_doba(g.od)].append(g)
    zera = set(wynik.doby_same_zera) | set(surowe.doby_same_zera)
    same_zera = {d for d in zera if not any(getattr(g, r) for g in po_dobach[d] for r in RODZAJE)}
    for d in same_zera:
        _wyczysc(po_dobach[d])  # F2 bez części rodzajów mógł przywrócić zera
    bez_odczytu = {d for d in (zera - same_zera) | set(wynik.doby_bez_odczytu) | set(surowe.doby_bez_odczytu)
                   if all(g.pobor is None and g.oddanie is None for g in po_dobach[d])}
    wynik.doby_bez_odczytu, wynik.doby_same_zera = [], []
    _zastosuj_reguly(wynik)
    wynik.doby_bez_odczytu = sorted(bez_odczytu | set(wynik.doby_bez_odczytu))
    wynik.doby_same_zera = sorted(same_zera | set(wynik.doby_same_zera))
    wynik.doby_z_surowych = set(surowe.doby_z_surowych)
    wynik.godziny_z_surowych = set(surowe.godziny_z_surowych)


def oznacz_szacunki_z_arkusza(wynik: WynikElicznika, godzin_szacowanych: dict[date, Decimal | None]) -> None:
    """Flaga szacunku dla godzin bez surowego eksportu (decyzja właściciela 2026-12-25).

    Arkusz ma tylko liczbę godzin szacowanych na dobę, nie wiadomo których — więc
    każda liczba > 0 oznacza całą dobę (częściowe osobno w raporcie, z liczbą oznaczonych).
    Godziny z surowego eksportu zachowują status z eksportu.
    Wywoływać po `scal`.
    """
    s = wynik.szacunki_arkusza = SzacunkiArkusza()
    po_dobach: dict[date, list[Godzina]] = defaultdict(list)
    for g in wynik.godziny:
        po_dobach[lokalna_doba(g.od)].append(g)
    for dzien, n in sorted(godzin_szacowanych.items()):
        if n is None or n <= 0:
            continue
        s.godzin_w_arkuszu += n
        gs = po_dobach.get(dzien, [])
        do_oznaczenia = [g for g in gs if g.od not in wynik.godziny_z_surowych]
        if not gs:
            s.bez_wierszy.append(dzien)
        elif not do_oznaczenia:
            s.z_surowych.append(dzien)
        elif n >= len(gs):
            s.pelne.append(dzien)
        else:
            s.czesciowe[dzien] = n
        for g in do_oznaczenia:
            g.szacunek = True
        if do_oznaczenia:
            s.oznaczone_w_dobie[dzien] = len(do_oznaczenia)
        s.oznaczone_godziny += len(do_oznaczenia)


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
