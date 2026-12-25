"""Raport na ekran i do pliku, z zasłanianiem sekretów."""
from __future__ import annotations

import sys
from typing import IO


class Wyjscie:
    """Raport na ekran i (opcjonalnie) do pliku — bez `| tee`, które gubi kod wyjścia."""

    def __init__(self, plik: IO[str] | None = None):
        self.plik = plik
        self._ukryte: set[str] = set()

    def ukryj(self, *sekrety: str) -> None:
        """Loginy, hasła i współrzędne: zasłaniane w każdej późniejszej linii."""
        self._ukryte |= {s for s in sekrety if len(s) >= 4}

    def pisz(self, tekst: str, blad: bool = False) -> None:
        for s in sorted(self._ukryte, key=len, reverse=True):
            tekst = tekst.replace(s, "***")
        print(tekst, file=sys.stderr if blad else sys.stdout, flush=True)
        if self.plik:
            print(tekst, file=self.plik, flush=True)
