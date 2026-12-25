"""Wspólne dla źródeł synchronizacji (#167): błąd źródła i wyciszanie logów bibliotek."""
from __future__ import annotations

import logging
from contextlib import contextmanager


class BladZrodla(RuntimeError):
    """Źródło nie oddało danych — komunikat mówi, co zrobić. Nie blokuje pozostałych źródeł."""


@contextmanager
def cisza(*nazwy: str, odbiorca: logging.Handler | None = None):
    """Logi bibliotek HTTP nie wychodzą na ekran ani do pliku: bywają w nich adresy
    z kodem sesji, tokeny i współrzędne. `odbiorca` może je przejąć."""
    dzienniki = [logging.getLogger(n) for n in nazwy]
    przed = [(d.handlers, d.propagate) for d in dzienniki]
    try:
        for d in dzienniki:
            d.handlers, d.propagate = [odbiorca or logging.NullHandler()], False
        yield
    finally:
        for d, (uchwyty, przekazuj) in zip(dzienniki, przed):
            d.handlers, d.propagate = uchwyty, przekazuj
