"""Parametry z pliku TOML (decyzja właściciela D1 w #166): taryfy, faktury,
inwestycja, ceny węgla, instalacja, dziennik zmian ustawień.

Szablon: scripts/energia/parametry.example.toml. Wypełniona kopia leży
w gitignorowanym scripts/energia/dane/ — repo jest publiczne.
Liczby przepisane z arkusza, nie przeliczane. Wskaźniki procentowe w procentach (5 = 5%).
"""
from __future__ import annotations

import json
import tomllib
from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

from . import STREFA
from .pliki import BladFormatu, bajty


@dataclass(frozen=True)
class Tabela:
    nazwa: str
    kolumny: frozenset[str]
    wymagane: frozenset[str]
    on_conflict: str | None  # None = obsługa specjalna (faktury)


TABELE = {
    "inwestycja": Tabela("inwestycja", frozenset({
        "koszt_netto", "data_uruchomienia", "zuzycie_bazowe_kwh", "rok_bazowy", "wegiel_t_rok",
        "wspolczynnik_netmetering", "lata_sredniej", "wzrost_cen_pradu", "wzrost_cen_wegla",
        "szer_geo", "dl_geo", "temp_bazowa_hdd", "dotacja_info", "ulga_info", "uwagi"}),
        frozenset(), "household_id"),
    "taryfy": Tabela("taryfy", frozenset({
        "od", "do", "taryfa", "cena_kwh_brutto", "cena_ponad_limit_brutto", "limit_kwh", "uwagi"}),
        frozenset({"od", "taryfa", "cena_kwh_brutto"}), "household_id,od"),
    "faktury": Tabela("faktury", frozenset({
        "numer", "data_wystawienia", "okres_od", "okres_do", "kwota_brutto", "zuzycie_kwh", "typ", "uwagi"}),
        frozenset({"data_wystawienia", "typ"}), None),
    "ceny_wegla": Tabela("ceny_wegla", frozenset({"rok", "cena_t_brutto", "zrodlo"}),
                         frozenset({"rok", "cena_t_brutto"}), "household_id,rok"),
    "instalacja": Tabela("instalacja", frozenset({"od", "typ", "moc_kw", "opis"}),
                         frozenset({"od", "typ"}), "household_id,od,typ"),
    "zmiany_ustawien": Tabela("zmiany_ustawien", frozenset({
        "od", "do", "kategoria", "opis", "parametry", "wynik"}),
        frozenset({"od", "kategoria", "opis"}), "household_id,od,kategoria"),
}
# kolejność zapisu (inwestycja pierwsza — 1 wiersz na gospodarstwo)
KOLEJNOSC = ["inwestycja", "taryfy", "ceny_wegla", "instalacja", "zmiany_ustawien", "faktury"]
KLUCZ_FAKTURY_BEZ_NUMERU = ("typ", "data_wystawienia", "okres_od", "okres_do")

LICZBY = {"koszt_netto", "zuzycie_bazowe_kwh", "rok_bazowy", "wegiel_t_rok", "wspolczynnik_netmetering",
          "lata_sredniej", "wzrost_cen_pradu", "wzrost_cen_wegla", "szer_geo", "dl_geo", "temp_bazowa_hdd",
          "cena_kwh_brutto", "cena_ponad_limit_brutto", "limit_kwh", "kwota_brutto", "zuzycie_kwh",
          "rok", "cena_t_brutto", "moc_kw"}

PL = ZoneInfo(STREFA)


# wartości, po których widać wiersz przepisany z szablonu (#197)
ROK_SZABLONU = 2000
NUMER_SZABLONU = "XX/0000/0000"
ZERO_TO_SZABLON = {"koszt_netto", "zuzycie_bazowe_kwh", "cena_kwh_brutto", "cena_t_brutto",
                   "szer_geo", "dl_geo"}


def _pola_z_szablonu(w: dict) -> list[str]:
    """Pola surowego wiersza TOML, w których została wartość z parametry.example.toml."""
    def z_szablonu(k: str, v) -> bool:
        if isinstance(v, date):  # także datetime
            return v.year == ROK_SZABLONU
        if k in ("rok", "rok_bazowy"):
            return v == ROK_SZABLONU
        if isinstance(v, str):
            return v.strip() in ("…", NUMER_SZABLONU)
        return k in ZERO_TO_SZABLON and v == 0
    return [k for k, v in w.items() if z_szablonu(k, v)]


def opis_klucza(tabela: str, w: dict) -> str:
    """Klucz naturalny wiersza do raportu — bez kwot."""
    if tabela == "inwestycja":
        return "pola: " + ", ".join(w)
    if tabela == "faktury":
        if w.get("numer"):
            return f"numer {w['numer']}"
        return "bez numeru: " + ", ".join(f"{k} {w[k]}" for k in KLUCZ_FAKTURY_BEZ_NUMERU if w.get(k))
    return ", ".join(f"{k} {w[k]}" for k in TABELE[tabela].on_conflict.split(",")[1:])


def _wartosc(tabela: str, kolumna: str, v):
    """TOML → JSON dla PostgREST. Czas bez strefy w zmiany_ustawien = Europe/Warsaw.
    Komunikaty błędów bez wartości — raport nie pokazuje kwot."""
    if kolumna in LICZBY and (isinstance(v, bool) or not isinstance(v, (int, float))):
        raise BladFormatu(f"{tabela}.{kolumna}: to nie liczba — wpisz ją bez cudzysłowu, z kropką dziesiętną")
    if isinstance(v, dict):
        try:
            json.dumps(v)
        except TypeError as e:
            raise BladFormatu(f"{tabela}.{kolumna}: data lub godzina w środku — wpisz ją jako tekst w cudzysłowie") from e
    if isinstance(v, float):
        return Decimal(str(v))  # bez artefaktów binarnych (0.1 → 0.1)
    if isinstance(v, datetime):
        if v.tzinfo is None:
            v = v.replace(tzinfo=PL)
        return v.isoformat()
    if isinstance(v, date):
        if tabela == "zmiany_ustawien" and kolumna in ("od", "do"):
            return datetime.combine(v, time(0), PL).isoformat()
        return v.isoformat()
    if isinstance(v, time):
        raise BladFormatu(f"{tabela}.{kolumna}: sama godzina bez daty")
    return v


def wczytaj(sciezka: Path | str) -> dict[str, list[dict]]:
    """Zwraca {tabela: [wiersz, …]} bez household_id. Błąd przy nieznanym kluczu."""
    try:
        dane = tomllib.loads(bajty(sciezka).decode("utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as e:
        raise BladFormatu(f"{sciezka}: {e}") from e
    nieznane = set(dane) - set(TABELE)
    if nieznane:
        raise BladFormatu(f"{sciezka}: nieznane sekcje {sorted(nieznane)}; dozwolone: {sorted(TABELE)}")
    wynik: dict[str, list[dict]] = {}
    for nazwa, tab in TABELE.items():
        if nazwa not in dane:
            continue
        surowe = dane[nazwa]
        if nazwa == "inwestycja":
            if not isinstance(surowe, dict):
                raise BladFormatu(f"{sciezka}: [inwestycja] to pojedyncza sekcja, nie [[inwestycja]]")
            surowe = [surowe]
        elif not isinstance(surowe, list):
            raise BladFormatu(f"{sciezka}: {nazwa} to lista — zapis [[{nazwa}]]")
        wiersze = []
        for i, w in enumerate(surowe, 1):
            # spacje na brzegach zmieniałyby klucz, np. numer faktury po edycji w aplikacji
            w = {k: v.strip() if isinstance(v, str) else v for k, v in w.items()}
            zle = set(w) - tab.kolumny
            if zle:
                raise BladFormatu(f"{sciezka}: [[{nazwa}]] nr {i}: nieznane pola {sorted(zle)}")
            brak = tab.wymagane - set(w)
            if brak:
                raise BladFormatu(f"{sciezka}: [[{nazwa}]] nr {i}: brak pól {sorted(brak)}")
            if nazwa == "zmiany_ustawien" and "parametry" in w and not isinstance(w["parametry"], dict):
                raise BladFormatu(f"{sciezka}: [[zmiany_ustawien]] nr {i}: parametry to tabela TOML, np. {{ obnizenie_k = 5 }}")
            if nazwa == "faktury" and isinstance(w.get("numer"), str) and not w["numer"].strip():
                raise BladFormatu(f"{sciezka}: [[faktury]] nr {i}: pusty numer — pomiń pole zamiast \"\"")
            szablon = _pola_z_szablonu(w)
            if szablon:
                raise BladFormatu(f"{sciezka}: [{nazwa}] nr {i}: wartości z szablonu w polach {szablon} — "
                                  "wpisz prawdziwe albo usuń całą sekcję")
            try:
                wiersze.append({k: _wartosc(nazwa, k, v) for k, v in w.items()})
            except BladFormatu as e:
                raise BladFormatu(f"{sciezka}: [{nazwa}] nr {i}: {e}") from e
        _sprawdz_duplikaty(sciezka, nazwa, wiersze)
        if nazwa == "taryfy":
            _sprawdz_okresy_taryf(sciezka, wiersze)
        wynik[nazwa] = wiersze
    return wynik


def _sprawdz_okresy_taryf(sciezka, wiersze: list[dict]) -> None:
    """Okresy [od, do] są domknięte: ten sam dzień w dwóch taryfach to też nakładanie."""
    posortowane = sorted(wiersze, key=lambda w: w["od"])
    for a, b in zip(posortowane, posortowane[1:]):
        if not a.get("do") or b["od"] <= a["do"]:
            okresy = " i ".join(f"{w['od']} – {w.get('do') or 'nadal (brak do)'}" for w in (a, b))
            raise BladFormatu(f"{sciezka}: [[taryfy]] — okresy nachodzą na siebie: {okresy}")


def _sprawdz_duplikaty(sciezka, nazwa: str, wiersze: list[dict]) -> None:
    tab = TABELE[nazwa]
    klucze = []
    for w in wiersze:
        if nazwa == "faktury":
            klucze.append(("numer", w["numer"]) if w.get("numer") else
                          tuple(w.get(k) for k in KLUCZ_FAKTURY_BEZ_NUMERU))
        elif tab.on_conflict and nazwa != "inwestycja":
            klucze.append(tuple(w.get(k) for k in tab.on_conflict.split(",")[1:]))
    powt = {k for k in klucze if klucze.count(k) > 1}
    if powt:
        raise BladFormatu(f"{sciezka}: [[{nazwa}]] — powtórzony klucz {sorted(map(str, powt))}")
