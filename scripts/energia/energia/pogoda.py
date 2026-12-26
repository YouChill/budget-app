"""Pogoda dzienna z archiwum Open-Meteo, bez logowania (#167).

Model domyślny: zapytanie celowo bez parametru `models`, tak jak w arkuszu, z którego
pochodzi historia w bazie (decyzja właściciela 2026-12-25, #208). Inny model wymieszałby dane.

Ostatnie dni mogą przyjść jako null (są pomijane) albo zostać później skorygowane —
jedno i drugie załatwia zakładka przy następnym uruchomieniu (`sync.ZAKLADKI`).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation

import httpx

from . import STREFA
from .pliki import BladFormatu
from .zrodla import BladZrodla, cisza

ADRES = "https://archive-api.open-meteo.com/v1/archive"
KOLUMNY = {"temperature_2m_mean": "temp_sr_c", "temperature_2m_min": "temp_min_c",
           "temperature_2m_max": "temp_max_c", "shortwave_radiation_sum": "naslonecznienie_kwh_m2"}
JEDNOSTKI = {"temperature_2m_mean": "°C", "temperature_2m_min": "°C", "temperature_2m_max": "°C",
             "shortwave_radiation_sum": "MJ/m²"}
MJ_NA_KWH = Decimal("3.6")


class LimitZapytan(BladZrodla):
    """HTTP 429: następne zapytania też zostałyby odrzucone."""


@dataclass
class WynikPogody:
    dni: list[dict]              # data + kolumny z bazy
    bez_danych: list[date]       # dni, których archiwum jeszcze nie ma


def wspolrzedna(x) -> str:
    """Dwa miejsca po przecinku (ok. 1 km): siatka modelu ma od kilku do ok. 25 km, dokładny adres jest zbędny."""
    return f"{Decimal(str(x)):.2f}"


def z_odpowiedzi(dane: dict) -> WynikPogody:
    try:
        dzienne, jednostki = dane["daily"], dane["daily_units"]
        for k, j in JEDNOSTKI.items():
            if jednostki[k] != j:
                raise BladFormatu(f"Open-Meteo: jednostka {k} to {jednostki[k]!r}, oczekiwano {j!r}")
        wynik = WynikPogody([], [])
        for i, tekst in enumerate(dzienne["time"]):
            d = date.fromisoformat(tekst)
            w = {}
            for k, kolumna in KOLUMNY.items():
                x = dzienne[k][i]
                x = None if x is None else Decimal(str(x))
                w[kolumna] = x / MJ_NA_KWH if x is not None and k == "shortwave_radiation_sum" else x
            if all(x is None for x in w.values()):
                wynik.bez_danych.append(d)
            else:
                wynik.dni.append({"data": d.isoformat(), **w})
        return wynik
    except (KeyError, IndexError, TypeError, ValueError, InvalidOperation) as e:
        if isinstance(e, BladFormatu):
            raise
        raise BladFormatu(f"Open-Meteo: nieznany format odpowiedzi ({type(e).__name__}: {e})") from e


def pobierz(szer: str, dl: str, od: date, do: date, transport: httpx.BaseTransport | None = None) -> WynikPogody:
    # komunikaty bez adresu żądania — są w nim współrzędne
    try:
        with cisza("httpx", "httpcore"), httpx.Client(transport=transport, timeout=60) as http:
            r = http.get(ADRES, params={
                "latitude": szer, "longitude": dl, "start_date": od.isoformat(), "end_date": do.isoformat(),
                "daily": ",".join(KOLUMNY), "timezone": STREFA})
    except httpx.TimeoutException as e:
        raise BladZrodla("Open-Meteo nie odpowiedziało na czas — spróbuj później") from e
    except httpx.HTTPError as e:
        raise BladZrodla(f"brak połączenia z Open-Meteo ({type(e).__name__}) — sprawdź internet") from e
    if r.status_code == 429:  # przed odczytem treści: bywa nie-JSON; bez ponawiania, limit liczy też próby
        raise LimitZapytan("Open-Meteo: limit zapytań (HTTP 429), spróbuj później, najdalej jutro")
    try:
        dane = r.json()
    except ValueError as e:
        raise BladZrodla(f"Open-Meteo: odpowiedź to nie JSON (HTTP {r.status_code})") from e
    if r.status_code != 200:
        powod = dane.get("reason", "") if isinstance(dane, dict) else ""
        powod = re.sub(r"-?\d+\.\d+", "***", str(powod))  # Open-Meteo powtarza w błędzie współrzędne
        raise BladZrodla(f"Open-Meteo: HTTP {r.status_code} {powod}".strip())
    return z_odpowiedzi(dane)
