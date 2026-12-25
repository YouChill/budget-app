import re
from decimal import Decimal
from pathlib import Path

import pytest

from energia import parametry
from energia.pliki import BladFormatu

SZABLON = Path(__file__).resolve().parents[1] / "parametry.example.toml"


def test_wypelniony_szablon_jest_poprawny(parametry_wypelnione):
    d = parametry.wczytaj(parametry_wypelnione)
    assert set(d) == set(parametry.TABELE)
    inw = d["inwestycja"][0]
    assert inw["wspolczynnik_netmetering"] == Decimal("0.8") and inw["data_uruchomienia"] == "2021-01-01"
    assert "szer_geo" not in inw  # zakomentowane — nie wysyłane (domyślna wartość / NULL)
    assert d["taryfy"][0]["do"] == "2021-12-31"
    assert d["zmiany_ustawien"][0]["od"] == "2021-01-01T12:00:00+01:00"  # czas lokalny → Europe/Warsaw
    assert d["zmiany_ustawien"][0]["parametry"] == {"obnizenie_k": 0, "godziny": "22-5"}


@pytest.mark.parametrize("sekcja", list(parametry.TABELE))
def test_kazda_sekcja_szablonu_odrzucona(tmp_path, sekcja):
    """#197: niewypełniona sekcja nie może trafić do bazy, nawet gdy reszta jest wypełniona."""
    czesci = re.split(r"(?m)^(?=\[)", SZABLON.read_text(encoding="utf-8"))
    tekst = next(c for c in czesci if c.strip("[").startswith(sekcja))
    with pytest.raises(BladFormatu, match="wartości z szablonu"):
        parametry.wczytaj(zapisz(tmp_path, tekst))


def test_wspolrzedne_zero_to_szablon(tmp_path):
    with pytest.raises(BladFormatu, match="szer_geo.*dl_geo"):
        parametry.wczytaj(zapisz(tmp_path, "[inwestycja]\nszer_geo = 0.0\ndl_geo = 0.0\n"))


def zapisz(tmp_path, tekst: str) -> Path:
    p = tmp_path / "p.toml"
    p.write_text(tekst, encoding="utf-8")
    return p


def test_procenty_i_czas_letni(tmp_path):
    d = parametry.wczytaj(zapisz(tmp_path, """
[inwestycja]
wzrost_cen_pradu = 5
wzrost_cen_wegla = 12.5
[[zmiany_ustawien]]
od = 2030-07-01T22:00:00
kategoria = "cwu"
opis = "x"
[[zmiany_ustawien]]
od = 2030-07-02
kategoria = "cwu"
opis = "y"
"""))
    assert d["inwestycja"][0] == {"wzrost_cen_pradu": 5, "wzrost_cen_wegla": Decimal("12.5")}
    assert d["zmiany_ustawien"][0]["od"] == "2030-07-01T22:00:00+02:00"
    assert d["zmiany_ustawien"][1]["od"] == "2030-07-02T00:00:00+02:00"


@pytest.mark.parametrize("tekst,blad", [
    ("[[taryfy]]\nod = 2030-01-01\ntaryfa = 'G11'\ncena = 1\n", "nieznane pola"),
    ("[[taryfy]]\nod = 2030-01-01\ntaryfa = 'G11'\n", "brak pól"),
    ("[[inwestycja]]\nkoszt_netto = 1\n", "pojedyncza sekcja"),
    ("[pogoda]\nx = 1\n", "nieznane sekcje"),
    ("[[faktury]]\nnumer = ' '\ndata_wystawienia = 2030-01-01\ntyp = 'nota'\n", "pusty numer"),
    ("[[zmiany_ustawien]]\nod = 2030-01-01\nkategoria = 'inne'\nopis = 'x'\nparametry = [1]\n", "tabela TOML"),
    ("[[ceny_wegla]]\nrok = 2030\ncena_t_brutto = 1\n[[ceny_wegla]]\nrok = 2030\ncena_t_brutto = 2\n", "powtórzony klucz"),
    ("[[faktury]]\ndata_wystawienia = 2030-01-01\ntyp = 'nota'\n[[faktury]]\ndata_wystawienia = 2030-01-01\ntyp = 'nota'\n",
     "powtórzony klucz"),
    ("a = \n", "p.toml"),
])
def test_bledy(tmp_path, tekst, blad):
    with pytest.raises(BladFormatu, match=blad):
        parametry.wczytaj(zapisz(tmp_path, tekst))


def test_faktury_bez_numeru_rozne_klucze(tmp_path):
    d = parametry.wczytaj(zapisz(tmp_path, """
[[faktury]]
data_wystawienia = 2030-01-01
typ = "nota"
[[faktury]]
data_wystawienia = 2030-01-01
typ = "korekta"
[[faktury]]
numer = "A/1"
data_wystawienia = 2030-01-01
typ = "nota"
"""))
    assert len(d["faktury"]) == 3


@pytest.mark.parametrize("do,okresy", [("", "2030-01-01 – nadal"), ("do = 2031-01-01", "2030-01-01 – 2031-01-01")])
def test_taryfy_nachodzace_w_pliku(tmp_path, do, okresy):
    druga = "[[taryfy]]\nod = 2031-01-01\ntaryfa = 'G11'\ncena_kwh_brutto = 1\n"
    pierwsza = f"[[taryfy]]\nod = 2030-01-01\n{do}\ntaryfa = 'G11'\ncena_kwh_brutto = 1\n"
    with pytest.raises(BladFormatu, match=f"nachodzą na siebie: {okresy}.* i 2031-01-01 – nadal"):
        parametry.wczytaj(zapisz(tmp_path, druga + pierwsza))  # kolejność w pliku dowolna


def test_spacje_na_brzegach_przyciete(tmp_path):
    d = parametry.wczytaj(zapisz(tmp_path, "[[faktury]]\nnumer = ' S/1 '\ndata_wystawienia = 2030-01-01\ntyp = 'nota '\n"))
    assert d["faktury"][0]["numer"] == "S/1" and d["faktury"][0]["typ"] == "nota"


@pytest.mark.parametrize("wartosc", ["'7,77'", "'7.77'", "true"])
def test_cena_nie_liczba(tmp_path, wartosc):
    with pytest.raises(BladFormatu, match=r"\[taryfy\] nr 1: taryfy.cena_kwh_brutto: to nie liczba") as e:
        parametry.wczytaj(zapisz(tmp_path, f"[[taryfy]]\nod = 2030-01-01\ntaryfa = 'G11'\ncena_kwh_brutto = {wartosc}\n"))
    assert "77" not in str(e.value).split("nr 1", 1)[1]


def test_data_w_parametrach_dziennika(tmp_path):
    with pytest.raises(BladFormatu, match="zmiany_ustawien.parametry: data lub godzina w środku"):
        parametry.wczytaj(zapisz(tmp_path, "[[zmiany_ustawien]]\nod = 2030-01-01\nkategoria = 'cwu'\nopis = 'x'\n"
                                           "parametry = { a = { b = [2030-01-01] } }\n"))
