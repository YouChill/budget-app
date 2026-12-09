from datetime import date, datetime, timedelta, timezone

import pytest

from energia.czas import etykieta, godzin_w_dobie, przelicz_dobe
from energia.pliki import BladFormatu

UTC = timezone.utc
H = timedelta(hours=1)
WIOSNA = date(2023, 3, 26)   # 23 h
JESIEN = date(2023, 10, 29)  # 25 h


def z(s: str) -> datetime:
    return datetime.fromisoformat(s).replace(tzinfo=UTC)


def test_dlugosc_dob():
    assert godzin_w_dobie(date(2023, 1, 10)) == 24
    assert godzin_w_dobie(WIOSNA) == 23
    assert godzin_w_dobie(JESIEN) == 25


@pytest.mark.parametrize("tekst,wynik", [("1", 1), ("01", 1), ("1:00", 1), ("01:00", 1), ("24:00", 24), ("0:00:00", 0)])
def test_etykieta(tekst, wynik):
    assert etykieta(tekst) == wynik


def test_etykieta_zla():
    with pytest.raises(BladFormatu):
        etykieta("1:30")


def test_zwykla_doba_obie_semantyki_dają_to_samo():
    zima = przelicz_dobe(date(2023, 1, 10), list(range(1, 25)), "koniec")
    assert zima == przelicz_dobe(date(2023, 1, 10), list(range(0, 24)), "poczatek")
    assert zima[0] == z("2023-01-09T23:00")  # 00:00 CET
    assert zima[-1] == z("2023-01-10T22:00")
    lato = przelicz_dobe(date(2023, 7, 10), [1], "koniec")
    assert lato == [z("2023-07-09T22:00")]  # 00:00 CEST


def test_semantyka_zmienia_wynik_o_godzine():
    """Ta sama etykieta: koniec vs początek — różnica 1 h (dlatego F1)."""
    k = przelicz_dobe(date(2023, 1, 10), [5], "koniec")[0]
    p = przelicz_dobe(date(2023, 1, 10), [5], "poczatek")[0]
    assert p - k == H


def test_zwykla_doba_z_brakami_wg_etykiet():
    od = przelicz_dobe(date(2023, 1, 10), [1, 2, 10], "koniec")
    assert od == [z("2023-01-09T23:00"), z("2023-01-10T00:00"), z("2023-01-10T08:00")]


@pytest.mark.parametrize("etykiety", [
    list(range(1, 24)),                       # numeracja 1..23
    [1, 2] + list(range(4, 25)),              # zegarowo, pominięta 3
    [1] + list(range(3, 25)),                 # zegarowo, pominięta 2
])
def test_doba_23h_kompletna_pozycyjnie(etykiety):
    od = przelicz_dobe(WIOSNA, etykiety, "koniec")
    assert len(od) == 23
    assert od[0] == z("2023-03-25T23:00")
    assert all(b - a == H for a, b in zip(od, od[1:]))
    assert od[-1] == z("2023-03-26T21:00")  # 23:00 CEST


@pytest.mark.parametrize("etykiety", [
    list(range(1, 26)),                       # numeracja 1..25
    [1, 2, 3, 3] + list(range(4, 25)),        # powtórzona etykieta
    [1, 2, 2, 3] + list(range(4, 25)),
])
def test_doba_25h_kompletna_pozycyjnie(etykiety):
    od = przelicz_dobe(JESIEN, etykiety, "koniec")
    assert len(od) == 25
    assert od[0] == z("2023-10-28T22:00")  # 00:00 CEST
    assert all(b - a == H for a, b in zip(od, od[1:]))
    assert od[-1] == z("2023-10-29T22:00")  # 23:00 CET


def test_doba_25h_poczatek_pozycyjnie():
    od = przelicz_dobe(JESIEN, list(range(0, 25)), "poczatek")
    assert od[0] == z("2023-10-28T22:00") and len(set(od)) == 25


def test_doba_25h_niekompletna_powtorzona_godzina_lato_potem_zima():
    # 02:00–03:00 dwa razy: najpierw CEST (00:00Z), potem CET (01:00Z)
    od = przelicz_dobe(JESIEN, [3, 3, 4], "koniec")
    assert od == [z("2023-10-29T00:00"), z("2023-10-29T01:00"), z("2023-10-29T02:00")]


def test_doba_23h_niekompletna_godzina_nieistniejaca():
    with pytest.raises(BladFormatu, match="nie istnieje"):
        przelicz_dobe(WIOSNA, [3], "koniec")  # start 02:00 — nie istnieje
    assert przelicz_dobe(WIOSNA, [2, 4], "koniec") == [z("2023-03-26T00:00"), z("2023-03-26T01:00")]


def test_duplikat_godziny():
    with pytest.raises(BladFormatu, match="tę samą godzinę"):
        przelicz_dobe(date(2023, 1, 10), [5, 5], "koniec")


def test_etykieta_poza_zakresem():
    with pytest.raises(BladFormatu, match="poza zakresem"):
        przelicz_dobe(date(2023, 1, 10), [0], "koniec")
    with pytest.raises(BladFormatu, match="poza zakresem"):
        przelicz_dobe(date(2023, 1, 10), [24], "poczatek")


def test_f1_jesien_24_wiersze_pojedyncze_2_to_cet():
    """Połączony plik (F1): jesienią 24 wiersze, `2` raz = CET; godzina CEST 02–03 zgubiona."""
    od = przelicz_dobe(JESIEN, list(range(24)), "poczatek", pojedyncza="zima")
    assert od[:4] == [z("2023-10-28T22:00"), z("2023-10-28T23:00"), z("2023-10-29T01:00"), z("2023-10-29T02:00")]
    assert z("2023-10-29T00:00") not in od  # dziura
    # domyślnie (lato) pojedyncza godzina byłaby CEST
    assert przelicz_dobe(JESIEN, [2], "poczatek")[0] == z("2023-10-29T00:00")


def test_f1_wiosna_23_wiersze_bez_2():
    od = przelicz_dobe(WIOSNA, [0, 1] + list(range(3, 24)), "poczatek", pojedyncza="zima")
    assert len(od) == 23 and all(b - a == H for a, b in zip(od, od[1:]))
