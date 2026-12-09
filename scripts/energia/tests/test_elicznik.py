from datetime import date, datetime, timezone
from decimal import Decimal

import pytest

from conftest import pelna_doba, plik_godzinowy, ustaw_mtime
from energia import elicznik
from energia.czas import lokalna_doba
from energia.pliki import BladFormatu

UTC = timezone.utc


@pytest.mark.parametrize("semantyka", ["koniec", "poczatek"])
def test_plik_godzinowy_obie_semantyki(tmp_path, semantyka):
    doby = {date(2023, 1, 30): pelna_doba(semantyka=semantyka),
            date(2023, 3, 26): pelna_doba(23, semantyka),
            date(2023, 10, 29): pelna_doba(25, semantyka)}
    w = elicznik.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", doby), semantyka)
    assert len(w.godziny) == 24 + 23 + 25
    assert not w.bledne_doby
    pierwsza = w.godziny[0]
    assert pierwsza.od == datetime(2023, 1, 29, 23, tzinfo=UTC)
    assert pierwsza.pobor == Decimal("1.000") and pierwsza.oddanie_bil == Decimal("0.000")
    # każda godzina w swojej dobie lokalnej
    assert sum(lokalna_doba(g.od) == date(2023, 10, 29) for g in w.godziny) == 25
    assert sum(lokalna_doba(g.od) == date(2023, 3, 26) for g in w.godziny) == 23


def test_zla_semantyka_konczy_sie_bledna_doba(tmp_path):
    # plik w semantyce „poczatek” (0..23) czytany jako „koniec” — etykieta 0 poza zakresem
    p = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 30): pelna_doba(semantyka="poczatek")})
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    assert date(2023, 1, 30) in w.bledne_doby and not w.godziny


def test_puste_komorki_to_null_nie_zero(tmp_path):
    p = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 30): [(1, "", "0", "", "0,5")]})
    g = elicznik.wczytaj_godzinowe(p, "koniec").godziny[0]
    assert g.pobor is None and g.oddanie == 0 and g.pobor_bil is None and g.oddanie_bil == Decimal("0.5")


def test_bilansowanie_przed_kwietniem_2022_null(tmp_path):
    p = plik_godzinowy(tmp_path / "g.csv", {date(2022, 3, 31): pelna_doba(), date(2022, 4, 1): pelna_doba()})
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    marzec = [g for g in w.godziny if lokalna_doba(g.od) == date(2022, 3, 31)]
    kwiecien = [g for g in w.godziny if lokalna_doba(g.od) == date(2022, 4, 1)]
    assert all(g.pobor_bil is None and g.oddanie_bil is None and g.pobor is not None for g in marzec)
    assert all(g.pobor_bil == Decimal("0.900") for g in kwiecien)
    assert w.bil_wyzerowane_przed == 24


def test_doba_zer_przy_bil_to_brak_odczytu(tmp_path):
    p = plik_godzinowy(tmp_path / "g.csv", {
        date(2023, 2, 1): pelna_doba(pobor="0", oddanie="0", pbil="0,5", obil="0"),
        date(2023, 2, 2): pelna_doba(pobor="0", oddanie="0", pbil="0", obil="0"),  # same zera — zostają 0
    })
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    assert w.doby_bez_odczytu == [date(2023, 2, 1)]
    d1 = [g for g in w.godziny if lokalna_doba(g.od) == date(2023, 2, 1)]
    d2 = [g for g in w.godziny if lokalna_doba(g.od) == date(2023, 2, 2)]
    assert all(g.pobor is None and g.oddanie is None and g.pobor_bil == Decimal("0.5") for g in d1)
    assert all(g.pobor == 0 for g in d2)


def test_brak_kolumny(tmp_path):
    p = tmp_path / "g.csv"
    p.write_text("data;godzina;pobor\n2023-01-01;1;0\n", encoding="utf-8")
    with pytest.raises(BladFormatu, match="brak kolumny"):
        elicznik.wczytaj_godzinowe(p, "koniec")


def test_format_daty_pl_i_cp1250(tmp_path):
    p = tmp_path / "g.csv"
    p.write_bytes(("data;godzina_od;pobor_kwh;oddanie_kwh;pobor_po_zbilansowaniu_kwh;oddanie_po_zbilansowaniu_kwh\n"
                   "30.01.2023;01:00;1,5;0;1,5;0\n").encode("cp1250"))
    g = elicznik.wczytaj_godzinowe(p, "koniec").godziny[0]
    assert g.od == datetime(2023, 1, 29, 23, tzinfo=UTC) and g.pobor == Decimal("1.5")


def test_szacunki_deduplikacja(fixtures, tmp_path):
    a = tmp_path / "a.csv"
    b = tmp_path / "b.csv"
    a.write_bytes((fixtures / "elicznik_surowy_a.csv").read_bytes())
    b.write_bytes((fixtures / "elicznik_surowy_b.csv").read_bytes())
    ustaw_mtime(a, 1_000_000)
    ustaw_mtime(b, 2_000_000)  # b nowszy
    szac, bledne = elicznik.wczytaj_szacunki([b, a])
    assert not bledne
    # godz. 1: a=szacunek, b=prawidłowy → prawidłowy; godz. 2: a=prawidłowy, b=szacunek → prawidłowy
    # (odczyt wygrywa z szacunkiem); godz. 3: tylko b=szacunek
    assert szac == {datetime(2023, 1, 31, 1, tzinfo=UTC)}  # 02:00–03:00 CET


def test_szacunki_ten_sam_status_nowszy_plik(tmp_path):
    a = tmp_path / "a.csv"
    a.write_text("Data;Wartość kWh;Rodzaj;Status\n2023-01-31 1:00;1;pobór;szacunek CBP\n", encoding="utf-8")
    szac, _ = elicznik.wczytaj_szacunki([a])
    assert szac == {datetime(2023, 1, 30, 23, tzinfo=UTC)}


def test_szacunek_dowolnego_rodzaju_oznacza_godzine(tmp_path):
    a = tmp_path / "a.csv"
    a.write_text("Data;Wartość kWh;Rodzaj;Status\n"
                 "2023-01-31 1:00;1;pobór;prawidłowy\n2023-01-31 1:00;1;oddanie;Szacunek\n", encoding="utf-8")
    szac, _ = elicznik.wczytaj_szacunki([a])
    assert szac == {datetime(2023, 1, 30, 23, tzinfo=UTC)}


def test_oznacz_szacunki_i_wiersze_do_bazy(tmp_path):
    p = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 31): pelna_doba()})
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    elicznik.oznacz_szacunki(w, {datetime(2023, 1, 31, 1, tzinfo=UTC), datetime(2030, 1, 1, tzinfo=UTC)})
    assert sum(g.szacunek for g in w.godziny) == 1
    assert w.szacunki_bez_godziny == 1
    wiersze = elicznik.wiersze_do_bazy(w, "hh")
    assert wiersze[0] == {"household_id": "hh", "od": "2023-01-30T23:00:00+00:00", "pobor_kwh": Decimal("1.000"),
                          "oddanie_kwh": Decimal("0.100"), "pobor_bil_kwh": Decimal("0.900"),
                          "oddanie_bil_kwh": Decimal("0.000"), "szacunek": False, "zrodlo": "elicznik_csv"}
