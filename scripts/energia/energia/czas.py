"""Konwersja godzin eLicznika na `od` (początek godziny, timestamptz) w Europe/Warsaw.

eLicznik opisuje godzinę etykietą w czasie lokalnym. Dwie możliwe semantyki:
  * 'koniec'   — etykieta 1..24 to koniec godziny („1:00” = 00:00–01:00),
  * 'poczatek' — etykieta 0..23 to początek godziny.
Potwierdzone na próbkach (2026-12-09): surowy eksport (F2) — 'koniec',
połączony plik godzinowy (F1) — 'poczatek'.

Doby zmiany czasu (23 h w marcu, 25 h w październiku) eksporty zapisują różnie
(powtórzona etykieta, pominięta etykieta, numeracja 1..25, a F1 jesienią
tylko 24 wiersze). Zasada:
  * kompletna doba DST (liczba wierszy = liczba godzin doby, etykiety
    niemalejące) → pozycyjnie: i-ty wiersz = północ lokalna + i godzin;
  * w pozostałych przypadkach → wg etykiety zegarowej; godzina niejednoznaczna
    (02:00–03:00 w październiku) występująca dwa razy: pierwsza = czas letni,
    druga = zimowy; występująca raz — wg parametru `pojedyncza`; godzina
    nieistniejąca (marzec) → błąd w raporcie.
"""
from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from . import STREFA
from .pliki import BladFormatu

PL = ZoneInfo(STREFA)
GODZINA = timedelta(hours=1)
SEMANTYKI = ("koniec", "poczatek")


def polnoc_utc(dzien: date) -> datetime:
    return datetime.combine(dzien, time(0), PL).astimezone(timezone.utc)


def godzin_w_dobie(dzien: date) -> int:
    return int((polnoc_utc(dzien + timedelta(days=1)) - polnoc_utc(dzien)) / GODZINA)


def godzina_cest_jesienia(dzien: date) -> datetime | None:
    """`od` (UTC) godziny 02:00–03:00 czasu letniego w dobie 25-godzinnej — tej,
    którą gubi połączony plik eLicznika (F1); None dla pozostałych dób."""
    return polnoc_utc(dzien) + 2 * GODZINA if godzin_w_dobie(dzien) == 25 else None


def etykieta(tekst: str) -> int:
    """'1', '01', '1:00', '01:00', '24:00' → numer godziny."""
    m = re.fullmatch(r"\s*(\d{1,2})(?::00(?::00)?)?\s*", tekst)
    if not m:
        raise BladFormatu(f"nieznany format godziny: {tekst!r}")
    return int(m[1])


def lokalna_doba(od: datetime) -> date:
    return od.astimezone(PL).date()


def _istnieje(lokalny: datetime) -> bool:
    """Czy czas lokalny istnieje (nie wypada w dziurze marcowej)."""
    utc = lokalny.replace(tzinfo=PL).astimezone(timezone.utc)
    return utc.astimezone(PL).replace(tzinfo=None) == lokalny


def _niejednoznaczny(lokalny: datetime) -> bool:
    a = lokalny.replace(tzinfo=PL, fold=0).utcoffset()
    b = lokalny.replace(tzinfo=PL, fold=1).utcoffset()
    return a != b


def przelicz_dobe(dzien: date, etykiety: list[int], semantyka: str, pojedyncza: str = "lato") -> list[datetime]:
    """Zwraca `od` (UTC) dla każdego wiersza doby w kolejności z pliku.

    `pojedyncza` — jak czytać godzinę niejednoznaczną (październik 02:00–03:00),
    gdy w niekompletnej dobie występuje TYLKO RAZ: 'lato' (CEST) albo 'zima' (CET).
    Połączony plik eLicznika (F1) gubi godzinę CEST i zostawia CET → 'zima'.
    Rzuca BladFormatu przy etykiecie spoza zakresu, godzinie nieistniejącej
    albo dwóch wierszach na tę samą godzinę.
    """
    if semantyka not in SEMANTYKI:
        raise ValueError(f"semantyka: {SEMANTYKI}")
    if pojedyncza not in ("lato", "zima"):
        raise ValueError("pojedyncza: lato | zima")
    n = godzin_w_dobie(dzien)
    przes = 1 if semantyka == "koniec" else 0
    if n != 24 and len(etykiety) == n and etykiety == sorted(etykiety):
        start = polnoc_utc(dzien)
        wynik = [start + i * GODZINA for i in range(n)]
    else:
        wynik = []
        widziane: set[datetime] = set()
        for e in etykiety:
            h = e - przes
            if not 0 <= h <= 23:
                raise BladFormatu(f"{dzien}: etykieta godziny {e} poza zakresem dla semantyki {semantyka!r}")
            lok = datetime.combine(dzien, time(h))
            if not _istnieje(lok):
                raise BladFormatu(f"{dzien}: godzina {lok:%H:%M} nie istnieje (zmiana czasu) — etykieta {e}")
            fold = 0
            if _niejednoznaczny(lok):
                if etykiety.count(e) == 1:
                    fold = 1 if pojedyncza == "zima" else 0
                elif lok.replace(tzinfo=PL, fold=0).astimezone(timezone.utc) in widziane:
                    fold = 1  # drugie wystąpienie = czas zimowy
            od = lok.replace(tzinfo=PL, fold=fold).astimezone(timezone.utc)
            wynik.append(od)
            widziane.add(od)
    if len(set(wynik)) != len(wynik):
        raise BladFormatu(f"{dzien}: dwa wiersze na tę samą godzinę (etykiety {etykiety})")
    return wynik
