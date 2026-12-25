from decimal import Decimal as D

import pytest

from energia import scalanie as s


def g(pobor, oddanie="0", bil="0", obil="0", szacunek=False):
    return {"od": "x", "szacunek": szacunek,
            **{k: None if v is None else D(v) for k, v in zip(s.POLA_LICZNIKA, (pobor, oddanie, bil, obil))}}


NIC = g(None, None, None, None)


def polacz(stary, nowy):
    w, _ = s.scal_godzine(stary, nowy)
    return tuple(w[k] for k in s.POLA_LICZNIKA), w["szacunek"]


def wart(w):
    return tuple(w[k] for k in s.POLA_LICZNIKA)


@pytest.mark.parametrize("opis,stary,nowy,oczekiwane,szacunek", [
    ("odczyt zastępuje szacunek", g("1", "0.2", "0.8", szacunek=True), g("2", "0", "2"), g("2", "0", "2"), False),
    ("ten sam odczyt zdejmuje flagę", g("1", szacunek=True), g("1"), g("1"), False),
    ("NULL nie nadpisuje", g("1", "0.2", "0.8"), NIC, g("1", "0.2", "0.8"), False),
    ("NULL nie zdejmuje flagi", g("1", szacunek=True), NIC, g("1", szacunek=True), True),
    ("NULL nie zdejmuje flagi pustego wiersza", g(None, None, None, None, True), NIC, NIC, True),
    ("zera nie nadpisują", g("1", "0.2", "0.8"), g("0"), g("1", "0.2", "0.8"), False),
    ("zera nie zdejmują flagi", g("1", "0.2", szacunek=True), g("0"), g("1", "0.2"), True),
    ("zero obok wartości to odczyt", g("1", "0.2", "0.8"), g("0", "1.5", "0", "1.5"), g("0", "1.5", "0", "1.5"), False),
    ("bilans jeszcze niepoliczony", g("1", "0.2", "0.8"), g("1.1", "0.2", "0"), g("1.1", "0.2", "0.8"), False),
    ("szacunek nie nadpisuje odczytu", g("1", "0.2", "0.8"), g("3", "3", "3", "3", True), g("1", "0.2", "0.8"), False),
    ("szacunek uzupełnia NULL", g("1", "0.2", None, None), g("3", "3", "3", "3", True), g("1", "0.2", "3", "3"), True),
    ("nowszy szacunek zastępuje szacunek", g("1", szacunek=True), g("3", szacunek=True), g("3"), True),
    ("korekta odczytu", g("1", "0.2", "0.8"), g("1.1", "0.2", "0.9"), g("1.1", "0.2", "0.9"), False),
    ("odczyt w miejsce NULL", NIC, g("1", "0", "1"), g("1", "0", "1"), False),
])
def test_scal_godzine(opis, stary, nowy, oczekiwane, szacunek):
    assert polacz(stary, nowy) == (wart(oczekiwane), szacunek), opis


def test_odczyt_bez_bilansu_zostawia_flage():
    """Została wartość po bilansowaniu z szacunku → wiersz nadal jest szacunkiem."""
    assert polacz(g("1", "0", "1", "0", True), g("2", "0", None, None)) == ((D(2), D(0), D(1), D(0)), True)


def test_scal_zaokragla_i_pomija_bez_zmian():
    pola = s.POLA_POMPY
    nowy = {"data": "2030-01-01", "household_id": "h", **dict(zip(pola, (D("10.200000000000001"), 2, 0, D("-1.04"))))}
    w_bazie = {"2030-01-01": {"data": "2030-01-01", **dict(zip(pola, (D("10.2"), D(2), D(0), D("-1.0"))))}}
    w = s.scal([nowy], w_bazie, lambda x: x["data"], pola, s.scal_dzien_pompy)
    assert (w.bez_zmian, w.do_zapisu) == (1, [])
    w = s.scal([nowy], {}, lambda x: x["data"], pola, s.scal_dzien_pompy)
    assert w.dodane == 1 and w.do_zapisu[0]["ogrzewanie_kwh"] == D("10.20")


def test_pompa_zera_i_temperatura():
    stary = dict(zip(s.POLA_POMPY, (D(10), D(2), D(0), D(-1))))
    zera = dict(zip(s.POLA_POMPY, (D(0), D(0), D(0), D(3))))
    assert s.scal_dzien_pompy(stary, zera) == ({**stary, "temp_zewn_c": D(3)}, True)
    bez_ogrzewania = dict(zip(s.POLA_POMPY, (D(0), D(2), D(0), D(3))))
    assert s.scal_dzien_pompy(stary, bez_ogrzewania) == (bez_ogrzewania, False)
