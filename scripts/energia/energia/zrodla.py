"""Błąd jednego źródła synchronizacji (#167)."""
from __future__ import annotations


class BladZrodla(RuntimeError):
    """Źródło nie oddało danych — komunikat mówi, co zrobić. Nie blokuje pozostałych źródeł."""
