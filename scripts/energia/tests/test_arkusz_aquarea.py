from datetime import date
from decimal import Decimal

import pytest

from conftest import kolejne_dni
from energia import aquarea, arkusz, elicznik, parametry, raport
from energia.pliki import BladFormatu, BrakPliku, liczba, miesiac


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


NAGL_MIES = "Miesiąc;Ogrzewanie domu (kWh);Ciepła woda CWU (kWh);Pompa razem (kWh)\n"
SEZONY = "Sezony grzewcze (lipiec–czerwiec);;;\nSezon;Ogrzewanie;CWU;Razem\n2022/23;1;1;2\n"


def _mies(tmp_path, tresc):
    p = tmp_path / "m.csv"
    p.write_text(NAGL_MIES + tresc, encoding="utf-8")
    return arkusz.wczytaj_aquarea_miesiecznie(p)


def test_aquarea_miesiecznie_konczy_na_pierwszej_tabeli(tmp_path):
    d = _mies(tmp_path, "2023-01;1;1;2\n2023-02;1;1;2\n;;;\n\n" + SEZONY + "\nOpis;;;\n")
    assert list(d) == [date(2023, 1, 1), date(2023, 2, 1)]


def test_aquarea_miesiecznie_pusty_wiersz_w_srodku_nie_ucina_tabeli(tmp_path):
    d = _mies(tmp_path, "2023-01;1;1;2\n;;;\n2023-02;1;1;2\n;;;\n" + SEZONY)
    assert list(d) == [date(2023, 1, 1), date(2023, 2, 1)]


@pytest.mark.parametrize("tresc,wiersz", [
    ("2023-01;1;1;2\n2O23-02;1;1;2\n2023-03;1;1;2\n;;;\n" + SEZONY, 3),         # w środku
    ("2023-01;1;1;2\n2023-02;1;1;2\n2O23-03;1;1;2\n;;;\n" + SEZONY, 4),         # ostatni wiersz tabeli
    ("2023-01;1;1;2\n;;;\n2O23-02;1;1;2\n2023-03;1;1;2\n;;;\n" + SEZONY, 4),   # po pustym wierszu w środku
])
def test_aquarea_miesiecznie_literowka_w_miesiacu_to_blad(tmp_path, tresc, wiersz):
    with pytest.raises(BladFormatu, match=rf"m\.csv:{wiersz}: nieznany format miesiąca"):
        _mies(tmp_path, tresc)


def _dzienne(tmp_path, wiersze, do_dnia=date(2026, 12, 9)):
    """wiersze: 'RRRR-MM-DD,ogrzewanie,cwu,temp' (chłodzenie = 0)."""
    p = tmp_path / "d.csv"
    linie = ["{},{},{},0.0,{}".format(*w.split(",")) for w in wiersze]
    p.write_text("data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c\n" + "\n".join(linie) + "\n", encoding="utf-8")
    w = aquarea.wczytaj_dzienne(p, do_dnia=do_dnia)
    return w, {d.data: d for d in w.dni}


@pytest.mark.parametrize("miesiac", [1, 5, 7, 9])
def test_aquarea_przerwa_niezaleznie_od_miesiaca(tmp_path, miesiac):
    d = [date(2024, miesiac, i) for i in range(1, 5)]
    w, dni = _dzienne(tmp_path, [f"{d[0]},1,1,10", f"{d[1]},0,0,", f"{d[2]},0,0,", f"{d[3]},1,1,10"])
    assert w.wyzerowane_przerwy == d[1:3] and not w.podejrzane_zera
    assert all(getattr(dni[x], p) is None for x in d[1:3] for p in ("ogrzewanie", "cwu", "chlodzenie", "temp_zewn"))


def test_aquarea_zera_z_temperatura_tylko_bezposrednio_przy_przerwie(tmp_path):
    d = kolejne_dni(date(2023, 8, 25), 9)
    w, dni = _dzienne(tmp_path, [f"{d[0]},1,1,20", f"{d[1]},0,0,21", f"{d[2]},0,0,22", f"{d[3]},0,0,", f"{d[4]},0,0,",
                                 f"{d[5]},0,0,23", f"{d[6]},0,0,24", f"{d[7]},1,1,20", f"{d[8]},0,0,19"])
    assert w.wyzerowane_przerwy == d[2:6]             # dzień przed i po przerwie też NULL
    assert dni[d[2]].ogrzewanie is None and dni[d[2]].temp_zewn == 22 and dni[d[5]].temp_zewn == 23
    assert w.podejrzane_zera == [d[1], d[6], d[8]]    # dwa dni od przerwy albo bez przerwy → zostaje 0
    assert dni[d[1]].ogrzewanie == 0 and dni[d[8]].cwu == 0


def test_aquarea_niezerowy_dzien_przy_przerwie_i_bez_temperatury_zostaje(tmp_path):
    w, dni = _dzienne(tmp_path, ["2023-05-01,0,1,", "2023-05-02,0,0,", "2023-05-03,2,0,10"])
    assert w.wyzerowane_przerwy == [date(2023, 5, 2)]
    assert dni[date(2023, 5, 1)].cwu == 1 and dni[date(2023, 5, 3)].ogrzewanie == 2


def test_aquarea_samo_chlodzenie_to_dane(tmp_path):
    p = tmp_path / "d.csv"
    p.write_text("data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c\n2024-07-01,1,1,0,25\n2024-07-02,0,0,3.5,\n"
                 "2024-07-03,0,0,0,\n2024-07-04,1,1,0,25\n", encoding="utf-8")
    w = aquarea.wczytaj_dzienne(p, do_dnia=date(2024, 7, 4))
    assert w.wyzerowane_przerwy == [date(2024, 7, 3)] and w.bez_temperatury == [date(2024, 7, 2)]
    assert (w.dni[1].ogrzewanie, w.dni[1].chlodzenie) == (0, Decimal("3.5"))
    assert "Dni z danymi pompy bez temperatury: 1: 2024-07-02" in "\n".join(raport.raport_aquarea(w))


def test_aquarea_temperatura_wymagana(tmp_path):
    p = tmp_path / "d.csv"
    p.write_text("data,ogrzewanie_kwh,cwu_kwh\n2024-07-01,1,1\n", encoding="utf-8")
    with pytest.raises(BladFormatu, match="brak kolumny 'temp_zewn_c'"):
        aquarea.wczytaj_dzienne(p)
    with pytest.raises(BladFormatu, match="temperatury jest pusta we wszystkich"):
        _dzienne(tmp_path, ["2024-07-01,1,1,", "2024-07-02,0,0,"])


@pytest.mark.parametrize("tekst", ["2023-13", "2022-23", "2023-00"])
def test_miesiac_spoza_zakresu(tekst):
    with pytest.raises(BladFormatu, match="nieznany format miesiąca"):
        miesiac(tekst)


def test_powtorzony_miesiac_i_doba_w_arkuszu(tmp_path):
    with pytest.raises(BladFormatu, match="m.csv:3: miesiąc 2023-01 powtórzony"):
        _mies(tmp_path, "2023-01;1;1;2\n2023-01;1;1;2\n")
    with pytest.raises(BladFormatu, match="e.csv:3: data 2023-01-01 powtórzona"):
        _dziennie(tmp_path, ["0", "0"], dni=["2023-01-01"] * 2)


def _dziennie(tmp_path, szacunki, dni=None):
    p = tmp_path / "e.csv"
    dni = dni or [f"2023-01-{i:02}" for i in range(1, len(szacunki) + 1)]
    p.write_text("Data;Pobór (kWh);Oddanie (kWh);Pobór po zbilansowaniu (kWh);Oddanie po zbilansowaniu (kWh);"
                 "Godzin szacowanych przez Tauron (CBP)\n"
                 + "".join(f"{d};1;1;1;1;{n}\n" for d, n in zip(dni, szacunki)), encoding="utf-8")
    return arkusz.wczytaj_elicznik_dziennie(p, wymagaj_szacunkow=True)


@pytest.mark.parametrize("wartosc", ["26", "-1", "2,5"])
def test_godziny_szacowane_spoza_zakresu(tmp_path, wartosc):
    with pytest.raises(BladFormatu, match="e.csv:3: godziny szacowane"):
        _dziennie(tmp_path, ["0", wartosc])


def test_godziny_szacowane_granice(tmp_path):
    assert [d.godzin_szacowanych for d in _dziennie(tmp_path, ["0", "25", "24,0", ""]).values()] == [0, 25, 24, None]


def test_brak_pliku(tmp_path):
    for f in (lambda p: arkusz.wczytaj_odczyty(p), lambda p: parametry.wczytaj(p), lambda p: elicznik.wczytaj_surowe([p])):
        with pytest.raises(BrakPliku, match="nie ma.csv — nie ma takiego pliku"):
            f(tmp_path / "nie ma.csv")
    with pytest.raises(BrakPliku, match="nie da się odczytać"):
        arkusz.wczytaj_odczyty(tmp_path)


def test_aquarea_puste_dni_z_przyszlosci_to_nie_przerwa(tmp_path):
    wiersze = ["2024-07-01,1,1,20", "2024-07-02,0,0,20", "2024-07-03,0,0,", "2024-07-04,0,0,"]
    w, _ = _dzienne(tmp_path, wiersze, do_dnia=date(2024, 7, 2))
    assert w.podejrzane_zera == [date(2024, 7, 2)] and not w.wyzerowane_przerwy
    w, _ = _dzienne(tmp_path, wiersze, do_dnia=date(2024, 7, 3))    # 3.07 już minął — przerwa trwa
    assert w.wyzerowane_przerwy == [date(2024, 7, 2)]
    # do_dnia w środku pliku: przerwa za granicą importu nadal jest przerwą
    w, _ = _dzienne(tmp_path, wiersze + ["2024-07-05,1,1,20"], do_dnia=date(2024, 7, 2))
    assert w.wyzerowane_przerwy == [date(2024, 7, 2)]


def test_aquarea_plik_crlf_przecinki_i_reguly(fixtures):
    w = aquarea.wczytaj_dzienne(fixtures / "aquarea_dzienne.csv", do_dnia=date(2026, 12, 9))
    dni = {d.data: d for d in w.dni}
    assert w.pominiete_przed == 1                        # 2023-01-24 (przed 25.01.2023)
    assert w.pominiete_przyszle == 2                     # po ostatnim dniu z danymi (zera, pusta temp.)
    assert max(dni) == date(2024, 7, 3)
    assert dni[date(2023, 1, 25)].ogrzewanie == Decimal("10.5") and dni[date(2023, 1, 25)].temp_zewn == Decimal("-1.5")
    # przerwa w chmurze: 29.01–03.02 zera i pusta temperatura; 28.01 (zera z temperaturą) przylega → też NULL
    assert dni[date(2024, 1, 27)].ogrzewanie == 12
    assert w.wyzerowane_przerwy == kolejne_dni(date(2024, 1, 28), 7)
    assert dni[date(2024, 2, 1)].ogrzewanie is None and dni[date(2024, 2, 1)].cwu is None
    assert dni[date(2024, 1, 28)].ogrzewanie is None and dni[date(2024, 1, 28)].temp_zewn == Decimal("-4.0")
    # zera z temperaturą bez przyległej przerwy — bez zmian, do raportu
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
    p.write_text("data,ogrzewanie_kwh,cwu_kwh,temp_zewn_c\n2023-06-01,1,1,9\n2023-06-01,1,1,9\n", encoding="utf-8")
    with pytest.raises(BladFormatu, match="powtórzona"):
        aquarea.wczytaj_dzienne(p)
