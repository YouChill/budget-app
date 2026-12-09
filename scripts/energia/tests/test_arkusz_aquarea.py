from datetime import date
from decimal import Decimal

import pytest

from conftest import kolejne_dni
from energia import aquarea, arkusz
from energia.pliki import BladFormatu, liczba


@pytest.mark.parametrize("tekst,wynik", [("345,0", Decimal("345.0")), ("1 234,5", Decimal("1234.5")),
                                         ("1.234,5", Decimal("1234.5")), ("0.123", Decimal("0.123")),
                                         ("18%", Decimal("18")), ("", None), ("  ", None)])
def test_liczba(tekst, wynik):
    assert liczba(tekst) == wynik


def test_odczyty_do_marca_2022(fixtures):
    w = arkusz.wczytaj_odczyty(fixtures / "arkusz_odczyty.csv")
    assert [o.miesiac for o in w.odczyty] == [date(2019, 1, 1), date(2019, 2, 1), date(2019, 6, 1),
                                              date(2019, 7, 1), date(2022, 3, 1)]
    assert w.pominiete_po == 1
    lip = w.odczyty[3]
    assert lip.pobor is None and lip.produkcja == Decimal("310.0") and lip.uwagi == "brak odczytu poboru"
    assert w.odczyty[0].produkcja == 0  # przed PV: prawdziwe zero, nie NULL
    # 2022-03: autokonsumpcja 55 ≠ 120 − 70
    assert w.niezgodna_autokonsumpcja == [(date(2022, 3, 1), Decimal("55.0"), Decimal("50.0"))]
    wiersze = arkusz.odczyty_do_bazy(w, "hh")
    assert wiersze[1] == {"household_id": "hh", "miesiac": "2019-02-01", "pobor_kwh": Decimal("90.5"),
                          "produkcja_kwh": Decimal("0.0"), "oddanie_kwh": Decimal("0.0"), "uwagi": "syntetyczne"}


def test_odczyty_separator_przecinek(fixtures):
    w = arkusz.wczytaj_odczyty(fixtures / "arkusz_odczyty_przecinki.csv")
    assert [o.pobor for o in w.odczyty] == [Decimal("100.0"), Decimal("1090.5")]
    assert w.odczyty[1].uwagi == "a, b"


def test_odczyty_inny_zakres(fixtures):
    w = arkusz.wczytaj_odczyty(fixtures / "arkusz_odczyty.csv", do_miesiaca=date(2022, 4, 1))
    assert len(w.odczyty) == 6 and w.pominiete_po == 0


def test_odczyty_powtorzony_miesiac(tmp_path):
    p = tmp_path / "o.csv"
    p.write_text("Miesiąc;Pobór z sieci (kWh);Produkcja (kWh);Oddana do sieci (kWh)\n2019-01;1;1;1\n2019-01;1;1;1\n",
                 encoding="utf-8")
    with pytest.raises(BladFormatu, match="powtórzony"):
        arkusz.wczytaj_odczyty(p)


def test_elicznik_dziennie_pomija_tytul(fixtures):
    d = arkusz.wczytaj_elicznik_dziennie(fixtures / "arkusz_elicznik_dziennie.csv")
    assert set(d) == {date(2023, 1, 30), date(2023, 1, 31)}
    assert d[date(2023, 1, 31)].godzin_szacowanych == 24 and d[date(2023, 1, 30)].oddanie_bil == Decimal("0.0")


def test_aquarea_miesiecznie(fixtures):
    d = arkusz.wczytaj_aquarea_miesiecznie(fixtures / "arkusz_aquarea.csv")
    assert d == {date(2023, 1, 1): arkusz.MiesiacAquarea(Decimal(70), Decimal(14), Decimal(84))}


def test_aquarea_plik_crlf_przecinki_i_reguly(fixtures):
    w = aquarea.wczytaj_dzienne(fixtures / "aquarea_dzienne.csv", do_dnia=date(2026, 12, 9))
    dni = {d.data: d for d in w.dni}
    assert w.pominiete_przed == 1                        # 2023-01-24 (przed 25.01.2023)
    assert w.pominiete_przyszle == 2                     # po ostatnim dniu z danymi (zera, pusta temp.)
    assert max(dni) == date(2024, 7, 3)
    assert dni[date(2023, 1, 25)].ogrzewanie == Decimal("10.5") and dni[date(2023, 1, 25)].temp_zewn == Decimal("-1.5")
    # przerwa w chmurze z danych: 27.01 ma wartości, 28.01–03.02 zera w sezonie → NULL (temp. zostaje)
    assert dni[date(2024, 1, 27)].ogrzewanie == 12
    assert w.wyzerowane_przerwy == kolejne_dni(date(2024, 1, 28), 7)
    assert dni[date(2024, 2, 1)].ogrzewanie is None and dni[date(2024, 2, 1)].cwu is None
    assert dni[date(2024, 2, 1)].temp_zewn == Decimal("-3.0")
    # zera poza sezonem — bez zmian, do raportu
    assert w.podejrzane_zera == [date(2024, 7, 1)] and dni[date(2024, 7, 1)].ogrzewanie == 0
    assert dni[date(2024, 7, 2)].temp_zewn is None and dni[date(2024, 7, 2)].cwu == Decimal("1.5")
    assert aquarea.wiersze_do_bazy(w, "hh")[0] == {"household_id": "hh", "data": "2023-01-25",
                                                   "ogrzewanie_kwh": Decimal("10.5"), "cwu_kwh": Decimal("2.0"),
                                                   "chlodzenie_kwh": Decimal("0.0"), "temp_zewn_c": Decimal("-1.5")}


def test_aquarea_do_dnia_obcina(fixtures):
    w = aquarea.wczytaj_dzienne(fixtures / "aquarea_dzienne.csv", do_dnia=date(2024, 1, 31))
    assert max(d.data for d in w.dni) == date(2024, 1, 31)


def test_aquarea_duplikat(tmp_path):
    p = tmp_path / "dup.csv"
    p.write_text("data,ogrzewanie_kwh,cwu_kwh\n2023-06-01,1,1\n2023-06-01,1,1\n", encoding="utf-8")
    with pytest.raises(BladFormatu, match="powtórzona"):
        aquarea.wczytaj_dzienne(p)
