import os
import re
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

KATALOG = Path(__file__).resolve().parent
sys.path.insert(0, str(KATALOG.parent))
FIXTURES = KATALOG / "fixtures"


@pytest.fixture
def fixtures() -> Path:
    return FIXTURES


@pytest.fixture
def parametry_wypelnione(tmp_path) -> Path:
    """Szablon z podmienionymi wartościami — sam szablon jest odrzucany (#197)."""
    tekst = (KATALOG.parent / "parametry.example.toml").read_text(encoding="utf-8")
    tekst = tekst.replace("2000", "2021").replace("XX/0000/0000", "TEST/1").replace('"…"', '"opis testowy"')
    for pole in ("koszt_netto", "zuzycie_bazowe_kwh", "cena_kwh_brutto", "cena_t_brutto"):
        tekst = re.sub(rf"^{pole} = [0.]+", f"{pole} = 1.5", tekst, flags=re.M)
    p = tmp_path / "parametry_test.toml"
    p.write_text(tekst, encoding="utf-8")
    return p


def plik_godzinowy(sciezka: Path, doby: dict[date, list[tuple]], semantyka: str = "koniec") -> Path:
    """Syntetyczny plik godzinowy eLicznika (format z #166).
    doby: {dzień: [(etykieta, pobór, oddanie, pobór_bil, oddanie_bil), …]}; wartości jako tekst."""
    linie = ["data;godzina_od;pobor_kwh;oddanie_kwh;pobor_po_zbilansowaniu_kwh;oddanie_po_zbilansowaniu_kwh"]
    for d, ws in doby.items():
        for w in ws:
            linie.append(";".join([d.isoformat(), f"{w[0]}:00", *w[1:]]))
    sciezka.write_text("\n".join(linie) + "\n", encoding="utf-8")
    return sciezka


def pelna_doba(n: int = 24, semantyka: str = "koniec", pobor="1,000", oddanie="0,100",
               pbil="0,900", obil="0,000") -> list[tuple]:
    przes = 1 if semantyka == "koniec" else 0
    return [(i + przes, pobor, oddanie, pbil, obil) for i in range(n)]


def ustaw_mtime(sciezka: Path, s: int) -> None:
    os.utime(sciezka, (s, s))


def kolejne_dni(start: date, n: int) -> list[date]:
    return [start + timedelta(days=i) for i in range(n)]
