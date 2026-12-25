"""Scalanie nowych danych z tym, co już jest w bazie (#167).

Zakładka 3 dni nadpisuje szacunki i korekty, ale dane gorsze nie zastępują lepszych:
  * NULL nigdy nie nadpisuje wartości;
  * zera „podejrzane” (cała para pobór/oddanie, cała para po bilansowaniu albo cały
    dzień pompy = 0) nie nadpisują wartości > 0; pojedyncze zero obok niezerowej
    wartości z pary to normalny odczyt;
  * szacunek nie nadpisuje prawdziwego odczytu, może tylko uzupełnić NULL;
  * prawdziwy odczyt zdejmuje flagę szacunku (także nadaną z arkusza), chyba że
    w wierszu została jakaś wartość z szacunku.
Do bazy trafiają tylko wiersze nowe i zmienione.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

PARA_SUROWA = ("pobor_kwh", "oddanie_kwh")
PARA_BIL = ("pobor_bil_kwh", "oddanie_bil_kwh")
POLA_LICZNIKA = PARA_SUROWA + PARA_BIL
ZUZYCIE_POMPY = ("ogrzewanie_kwh", "cwu_kwh", "chlodzenie_kwh")
POLA_POMPY = ZUZYCIE_POMPY + ("temp_zewn_c",)
POLA_POGODY = ("temp_sr_c", "temp_min_c", "temp_max_c", "naslonecznienie_kwh_m2")

# Dokładność kolumn w bazie (schemat energia, #165): bez zaokrąglenia przed porównaniem
# każde uruchomienie widziałoby „zmianę”.
SKALA = {**dict.fromkeys(POLA_LICZNIKA, Decimal("0.001")),
         **dict.fromkeys(ZUZYCIE_POMPY, Decimal("0.01")),
         **dict.fromkeys(("temp_zewn_c", "temp_sr_c", "temp_min_c", "temp_max_c"), Decimal("0.1")),
         "naslonecznienie_kwh_m2": Decimal("0.01")}


@dataclass
class WynikScalania:
    do_zapisu: list[dict] = field(default_factory=list)
    dodane: int = 0
    zmienione: int = 0
    zmienione_klucze: list = field(default_factory=list)
    bez_zmian: int = 0
    zachowane: int = 0         # wiersze, w których została wartość z bazy zamiast gorszej nowej
    zachowane_klucze: list = field(default_factory=list)
    zdjete_szacunki: int = 0   # szacunek w bazie zastąpiony odczytem


def _liczba(x, pole: str) -> Decimal | None:
    return None if x is None else Decimal(str(x)).quantize(SKALA[pole], ROUND_HALF_UP)


def _pola(stary: dict, nowy: dict, pola: tuple[str, ...], slabe: set[str],
          tylko_luki: bool = False) -> tuple[dict, set[str], set[str]]:
    """Zwraca (wartości, pola z zachowaną starą wartością, pola uzupełnione w miejsce NULL)."""
    wynik, zachowane, uzupelnione = {}, set(), set()
    for k in pola:
        s, n = stary[k], nowy[k]
        wynik[k] = n
        if s is None:
            if n is not None:
                uzupelnione.add(k)
        elif n is None or (n != s and (tylko_luki or (k in slabe and s > 0))):
            wynik[k] = s
            zachowane.add(k)
    return wynik, zachowane, uzupelnione


def _same_zera(w: dict, pola: tuple[str, ...]) -> set[str]:
    return set(pola) if not any(w[k] for k in pola) else set()


def scal_godzine(stary: dict, nowy: dict) -> tuple[dict, bool]:
    byl_odczyt = not stary["szacunek"] and any(stary[k] is not None for k in POLA_LICZNIKA)
    slabe = _same_zera(nowy, PARA_SUROWA) | _same_zera(nowy, PARA_BIL)
    wynik, zachowane, uzupelnione = _pola(stary, nowy, POLA_LICZNIKA, slabe,
                                          tylko_luki=nowy["szacunek"] and byl_odczyt)
    ma_wartosc = any(nowy[k] is not None for k in PARA_SUROWA)
    if byl_odczyt:
        szacunek = nowy["szacunek"] and bool(uzupelnione)
    elif nowy["szacunek"]:
        szacunek = True
    else:
        szacunek = stary["szacunek"] and (bool(zachowane) or not ma_wartosc)
    return {**wynik, "szacunek": szacunek}, bool(zachowane)


def scal_dzien_pompy(stary: dict, nowy: dict) -> tuple[dict, bool]:
    wynik, zachowane, _ = _pola(stary, nowy, POLA_POMPY, _same_zera(nowy, ZUZYCIE_POMPY))
    return wynik, bool(zachowane)


def scal_dzien_pogody(stary: dict, nowy: dict) -> tuple[dict, bool]:
    wynik, zachowane, _ = _pola(stary, nowy, POLA_POGODY, set())
    return wynik, bool(zachowane)


def scal(nowe: list[dict], w_bazie: dict, klucz: Callable[[dict], object], pola: tuple[str, ...],
         regula: Callable[[dict, dict], tuple[dict, bool]]) -> WynikScalania:
    """`w_bazie`: klucz → wiersz z bazy. Porównanie i zapis w dokładności kolumn."""
    w = WynikScalania()
    for n in nowe:
        n = {**n, **{k: _liczba(n[k], k) for k in pola}}
        s = w_bazie.get(klucz(n))
        if s is None:
            w.dodane += 1
            w.do_zapisu.append(n)
            continue
        s = {**s, **{k: _liczba(s[k], k) for k in pola}}
        polaczony, zachowano = regula(s, n)
        if zachowano:
            w.zachowane += 1
            w.zachowane_klucze.append(klucz(n))
        if all(s[k] == v for k, v in polaczony.items()):
            w.bez_zmian += 1
            continue
        w.zmienione += 1
        w.zmienione_klucze.append(klucz(n))
        w.zdjete_szacunki += bool(s.get("szacunek") and not polaczony.get("szacunek"))
        w.do_zapisu.append({**n, **polaczony})
    return w
