"""Wspólne narzędzia do plików CSV: liczby z przecinkiem, separator, wiersz nagłówka."""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path


class BladFormatu(ValueError):
    """Plik nie ma oczekiwanego formatu — komunikat mówi, co poprawić."""


class BrakPliku(BladFormatu):
    """Pliku nie ma albo nie da się go odczytać."""


@dataclass(frozen=True)
class TrescCsv:
    """CSV pobrany z sieci — parsery czytają go tak samo jak plik z dysku (#167)."""
    name: str
    dane: bytes

    def __str__(self) -> str:
        return self.name


def bajty(sciezka: Path | str | TrescCsv) -> bytes:
    if isinstance(sciezka, TrescCsv):
        return sciezka.dane
    try:
        return Path(sciezka).read_bytes()
    except FileNotFoundError as e:
        raise BrakPliku(f"{sciezka} — nie ma takiego pliku (sprawdź nazwę i katalog)") from e
    except OSError as e:
        raise BrakPliku(f"{sciezka} — nie da się odczytać: {e.strerror}") from e


def liczba(tekst: str | None) -> Decimal | None:
    """'345,0' / '1 234,5' / '0.123' / '18%' → Decimal; puste → None (brak ≠ 0)."""
    if tekst is None:
        return None
    t = tekst.strip().replace(" ", "").replace(" ", "")
    if t in ("", "-", "—"):
        return None
    t = t.rstrip("%")
    if "," in t and "." in t:  # 1.234,5 → 1234.5
        t = t.replace(".", "")
    t = t.replace(",", ".")
    try:
        return Decimal(t)
    except InvalidOperation as e:
        raise BladFormatu(f"nie liczba: {tekst!r}") from e


def data(tekst: str) -> date:
    """'2023-10-29' albo '29.10.2023'."""
    t = tekst.strip()
    for fmt in ("%Y-%m-%d", "%d.%m.%Y", "%Y.%m.%d"):
        try:
            return datetime.strptime(t, fmt).date()
        except ValueError:
            pass
    raise BladFormatu(f"nieznany format daty: {tekst!r}")


def miesiac(tekst: str) -> date:
    """'2019-01' → date(2019, 1, 1)."""
    m = re.fullmatch(r"\s*(\d{4})-(\d{1,2})(?:-01)?\s*", tekst)
    if not m or not 1 <= int(m[2]) <= 12:
        raise BladFormatu(f"nieznany format miesiąca (oczekiwano RRRR-MM): {tekst!r}")
    return date(int(m[1]), int(m[2]), 1)


def _tekst(sciezka: Path | str | TrescCsv) -> str:
    raw = bajty(sciezka)
    for kod in ("utf-8-sig", "cp1250"):
        try:
            return raw.decode(kod)
        except UnicodeDecodeError:
            pass
    raise BladFormatu(f"{sciezka}: nieznane kodowanie (oczekiwano UTF-8 lub CP1250)")


def _norm(nazwa: str) -> str:
    return re.sub(r"\s+", " ", nazwa.strip().strip('"').lower())


@dataclass
class Tabela:
    """Wiersze CSV od wiersza nagłówka; kolumny dostępne po znormalizowanej nazwie."""
    sciezka: str
    naglowek: list[str]
    wiersze: list[tuple[int, list[str]]]  # (numer wiersza w pliku, komórki)

    def indeks(self, *kandydaci: str, wymagana: bool = True) -> int | None:
        """Pierwsza kolumna, której nazwa równa się kandydatowi albo go zawiera."""
        norm = [_norm(n) for n in self.naglowek]
        for k in kandydaci:
            if _norm(k) in norm:
                return norm.index(_norm(k))
        for k in kandydaci:
            for i, n in enumerate(norm):
                if _norm(k) in n:
                    return i
        if wymagana:
            raise BladFormatu(f"{self.sciezka}: brak kolumny {kandydaci[0]!r}; nagłówek: {self.naglowek}")
        return None


def wczytaj_csv(sciezka: Path | str | TrescCsv, pierwsza_kolumna: str | None = None) -> Tabela:
    """Wczytuje CSV z separatorem ';' lub ',' (wykrywanym z nagłówka).

    `pierwsza_kolumna` — pomija wiersze (tytuł, opis z arkusza) aż do wiersza,
    którego pierwsza komórka to ta nazwa. Bez niej nagłówek to pierwszy wiersz.
    """
    tekst = _tekst(sciezka)
    linie = tekst.splitlines()
    start = 0
    if pierwsza_kolumna is not None:
        cel = _norm(pierwsza_kolumna)
        for i, linia in enumerate(linie):
            pierwsza = re.split(r"[;,]", linia, maxsplit=1)[0]
            if _norm(pierwsza) == cel:
                start = i
                break
        else:
            raise BladFormatu(f"{sciezka}: nie znaleziono wiersza nagłówka zaczynającego się od {pierwsza_kolumna!r}")
    naglowek_linia = linie[start] if linie else ""
    sep = ";" if naglowek_linia.count(";") >= naglowek_linia.count(",") else ","
    czytnik = csv.reader(io.StringIO("\n".join(linie[start:])), delimiter=sep)
    wszystkie = list(czytnik)
    if not wszystkie:
        raise BladFormatu(f"{sciezka}: pusty plik")
    wiersze = [(start + 1 + i, w) for i, w in enumerate(wszystkie[1:], start=1)
               if any(c.strip() for c in w)]
    return Tabela(str(sciezka), [c.strip() for c in wszystkie[0]], wiersze)


def komorka(wiersz: list[str], i: int | None) -> str:
    if i is None or i >= len(wiersz):
        return ""
    return wiersz[i]
