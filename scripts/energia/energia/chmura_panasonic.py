"""Pobieranie dziennego zużycia pompy z Aquarea Smart Cloud przez `aioaquarea` (#167).

Nieoficjalne API. Biblioteka (MIT) nie obsługuje 2FA, a błąd pobrania zużycia tylko
loguje i zwraca None — dlatego jej ostrzeżenia zbieramy sami, zamiast wypisywać:
w logach DEBUG/ERROR bywają treści odpowiedzi serwera.
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import date

from .zrodla import BladZrodla

LIMIT_CZASU = 300  # s, całe pobieranie
PORADA = ("Zaloguj się tym samym kontem w aplikacji Panasonic Comfort Cloud albo Aquarea: zaakceptuj regulamin i sprawdź, "
          "czy konto nie wymaga kodu (2FA). Zmiana hasła: python -m energia setup panasonic")


class _Zbieracz(logging.Handler):
    """Zapamiętuje ostatni wyjątek zgłoszony przez bibliotekę w ostrzeżeniu."""

    def __init__(self):
        super().__init__(logging.WARNING)
        self.wyjatek: BaseException | None = None

    def emit(self, record: logging.LogRecord) -> None:
        args = record.args if isinstance(record.args, tuple) else ()
        for a in args:
            if isinstance(a, BaseException):
                self.wyjatek = a


def miesiace(od: date, do: date) -> list[date]:
    wynik, m = [], od.replace(day=1)
    while m <= do:
        wynik.append(m)
        m = date(m.year + m.month // 12, m.month % 12 + 1, 1)
    return wynik


def _opis(e: BaseException) -> str:
    """Kod i komunikat API; przy innych wyjątkach tylko rodzaj (mogą zawierać treść odpowiedzi)."""
    kod = getattr(e, "error_code", None)
    return f"{kod}: {getattr(e, 'error_message', '')}" if kod else type(e).__name__


def _sesja():
    import aiohttp
    return aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=60))


async def _pobierz(login: str, haslo: str, lista: list[date], sesja: Callable) -> tuple[list[dict], str | None]:
    import aiohttp
    import aioaquarea
    dziennik = logging.getLogger("aioaquarea")
    zbieracz = _Zbieracz()
    poprzednie = dziennik.handlers, dziennik.propagate, dziennik.level
    dziennik.handlers, dziennik.propagate = [zbieracz], False
    dziennik.setLevel(logging.WARNING)
    rekordy: list[dict] = []
    try:
        async with sesja() as s:
            klient = aioaquarea.Client(session=s, username=login, password=haslo)
            try:
                await klient.login()
            except aioaquarea.AuthenticationError as e:
                raise BladZrodla(f"logowanie do Panasonic nieudane ({e.error_message}). {PORADA}") from e
            except (KeyError, TypeError, AttributeError) as e:  # nieoczekiwany krok logowania
                raise BladZrodla(f"logowanie do Panasonic przerwane w nieznanym kroku ({type(e).__name__}). {PORADA}") from e
            pompy = await klient.get_devices()
            if len(pompy) != 1:
                raise BladZrodla(f"konto Panasonic widzi {len(pompy)} pomp, oczekiwano jednej"
                                 + ("" if pompy else " — udostępnij pompę temu kontu w aplikacji Panasonic"))
            for m in lista:
                zbieracz.wyjatek = None
                dane = await klient.get_device_consumption(pompy[0].long_id, aioaquarea.DateType.MONTH, f"{m:%Y%m}01")
                if not dane:
                    powod = f" ({_opis(zbieracz.wyjatek)})" if zbieracz.wyjatek else ""
                    return rekordy, f"chmura Panasonic nie oddała danych za {m:%Y-%m}{powod}"
                rekordy += [x.raw_data for x in dane]
    except aioaquarea.ClientError as e:
        raise BladZrodla(f"błąd chmury Panasonic: {_opis(e)}") from e
    except (aiohttp.ClientError, OSError) as e:
        raise BladZrodla(f"brak połączenia z chmurą Panasonic ({type(e).__name__}) — sprawdź internet") from e
    finally:
        dziennik.handlers, dziennik.propagate = poprzednie[:2]
        dziennik.setLevel(poprzednie[2])
    return rekordy, None


def pobierz(login: str, haslo: str, od: date, do: date, sesja: Callable = _sesja) -> tuple[list[dict], str | None]:
    """Rekordy dzienne całych miesięcy obejmujących [od, do], od najstarszego.
    Drugi element: przyczyna, jeśli któregoś miesiąca zabrakło (wcześniejsze da się zapisać)."""
    async def z_limitem():
        return await asyncio.wait_for(_pobierz(login, haslo, miesiace(od, do), sesja), LIMIT_CZASU)
    try:
        return asyncio.run(z_limitem())
    except TimeoutError as e:
        raise BladZrodla("chmura Panasonic nie odpowiedziała na czas — spróbuj później") from e
