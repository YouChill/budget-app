from collections import Counter
from datetime import date, datetime, timedelta, timezone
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
    })
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    assert w.doby_bez_odczytu == [date(2023, 2, 1)]
    d1 = [g for g in w.godziny if lokalna_doba(g.od) == date(2023, 2, 1)]
    assert all(g.pobor is None and g.oddanie is None and g.pobor_bil == Decimal("0.5") for g in d1)
    assert not w.doby_same_zera


ZERA = dict(pobor="0", oddanie="0", pbil="0,000", obil="0")


def wartosci(w, dzien: date) -> set:
    return {getattr(g, r) for g in w.godziny if lokalna_doba(g.od) == dzien for r in elicznik.RODZAJE}


def test_doba_samych_zer_to_brak_odczytu(tmp_path):
    pelne = [date(2022, 4, 1), date(2023, 2, 2)]
    dst = {date(2023, 3, 26): 23, date(2023, 10, 29): 25}
    p = plik_godzinowy(tmp_path / "g.csv", {**{d: pelna_doba(**ZERA) for d in pelne},
                                            **{d: pelna_doba(n, **ZERA) for d, n in dst.items()}})
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    assert w.doby_same_zera == [*pelne, *dst] and not w.doby_bez_odczytu
    assert all(wartosci(w, d) == {None} for d in w.doby_same_zera)
    assert len(w.godziny) == 24 * 2 + 23 + 25  # wiersze zostają, tylko z NULL


@pytest.mark.parametrize("dzien,ws", [
    (date(2022, 3, 31), pelna_doba(**ZERA)),                                     # przed 1.04.2022
    (date(2023, 2, 2), pelna_doba(23, **ZERA)),                                  # niepełna doba
    (date(2023, 2, 2), pelna_doba(23, **ZERA) + [(24, "0,1", "0", "0", "0")]),   # jedna godzina z poborem
    (date(2023, 2, 2), pelna_doba(23, **ZERA) + [(24, "0", "0", "0", "")]),      # brak wartości ≠ 0
])
def test_doba_samych_zer_tylko_pelna_od_kwietnia_2022(tmp_path, dzien, ws):
    w = elicznik.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {dzien: ws}), "koniec")
    assert not w.doby_same_zera and all(g.pobor == 0 for g in w.godziny[:23])


R4 = ("pobór [kWh]", "oddanie [kWh]", "pobrana po zbilansowaniu [kWh]", "oddana po zbilansowaniu [kWh]")


def doba_surowa(dzien: str, wartosc: str, rodzaje=R4) -> list[tuple]:
    return [(f"{dzien} {h}:00", wartosc, r, "licznik") for r in rodzaje for h in range(1, 25)]


def test_scal_doby_samych_zer(tmp_path):
    d = [date(2023, 7, i) for i in range(1, 7)]
    w = elicznik.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {
        **{x: pelna_doba(**ZERA) for x in d[:4]}, d[4]: pelna_doba()}), "koniec")
    assert w.doby_same_zera == d[:4]
    s = elicznik.wczytaj_surowe([surowy(tmp_path / "s.csv", [
        *doba_surowa("2023-07-02", "0,000", R4[:2]),   # F2 bez bilansu: zera nie mogą wrócić
        *doba_surowa("2023-07-03", "0,700"),           # F2 przywraca wartości
        *doba_surowa("2023-07-04", "0,300", R4[2:3]),  # F2 ma tylko bilans > 0: doba bez odczytu
        *doba_surowa("2023-07-06", "0,000")])])        # doba tylko w F2
    assert s.doby_same_zera == [d[5]]
    elicznik.scal(w, s)
    assert w.doby_same_zera == [d[0], d[1], d[5]] and w.doby_bez_odczytu == [d[3]]
    assert all(wartosci(w, x) == {None} for x in w.doby_same_zera)
    assert wartosci(w, d[2]) == {Decimal("0.700")} and wartosci(w, d[3]) == {None, Decimal("0.300")}


def szacunki(w) -> Counter:
    return Counter(lokalna_doba(g.od) for g in w.godziny if g.szacunek)


def test_szacunki_z_arkusza_cala_doba(tmp_path):
    d = [date(2023, 7, i) for i in range(1, 6)]
    jesien = date(2023, 10, 29)
    w = elicznik.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {
        **{x: pelna_doba(semantyka="poczatek") for x in d}, jesien: pelna_doba(semantyka="poczatek")}))
    elicznik.oznacz_szacunki_z_arkusza(w, {d[0]: Decimal(24), d[1]: Decimal(5), d[2]: Decimal(0), d[3]: None,
                                           jesien: Decimal(25), date(2023, 8, 1): Decimal(24),
                                           date(2023, 8, 2): Decimal(0)})
    assert szacunki(w) == {d[0]: 24, d[1]: 24, jesien: 24}   # d[4] nie ma w arkuszu — bez szacunku
    s = w.szacunki_arkusza
    assert s.pelne == [d[0], jesien] and s.czesciowe == {d[1]: 5}
    assert s.bez_wierszy == [date(2023, 8, 1)] and not s.z_surowych
    assert s.godzin_w_arkuszu == 24 + 5 + 25 + 24 and s.oznaczone_godziny == 72


def test_szacunki_z_arkusza_nie_nadpisuja_surowych(tmp_path):
    d = [date(2023, 7, 1), date(2023, 7, 2), date(2023, 7, 3)]
    w = elicznik.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {x: pelna_doba() for x in d}), "koniec")
    s = elicznik.wczytaj_surowe([surowy(tmp_path / "s.csv", [
        *doba_surowa("2023-07-01", "1,000"),                          # cała doba: licznik
        ("2023-07-02 1:00", "1,000", R4[0], "licznik"),               # część doby
        ("2023-07-03 1:00", "1,000", R4[0], "szacunek")])])           # szacunek z eksportu, w arkuszu 0
    elicznik.scal(w, s)
    elicznik.oznacz_szacunki_z_arkusza(w, {d[0]: Decimal(24), d[1]: Decimal(24), d[2]: Decimal(0)})
    assert szacunki(w) == {d[1]: 23, d[2]: 1}
    assert not godzina(w, datetime(2023, 7, 1, 22, tzinfo=UTC)).szacunek
    assert w.szacunki_arkusza.z_surowych == [d[0]] and w.szacunki_arkusza.pelne == [d[1]]
    assert w.szacunki_arkusza.oznaczone_godziny == 23


def test_scal_doba_bez_odczytu_tylko_z_surowych(tmp_path):
    w = elicznik.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {date(2023, 7, 1): pelna_doba()}), "koniec")
    s = elicznik.wczytaj_surowe([surowy(tmp_path / "s.csv", doba_surowa("2023-07-02", "0,000", R4[:2])
                                        + doba_surowa("2023-07-02", "0,300", R4[2:3]))])
    elicznik.scal(w, s)
    assert w.doby_bez_odczytu == [date(2023, 7, 2)]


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


NAGL = "Data; Strefa; Wartość ;Rodzaj;Status;\n"


def surowy(sciezka, wiersze: list[tuple[str, str, str, str]], mtime: int = 1_000_000):
    """wiersze: (data godzina, wartość, rodzaj, status) w formacie eksportu eLicznika (F2)."""
    sciezka.write_text(NAGL + "".join(f"{d}; T1;{w};{r}; {s}; \n" for d, w, r, s in wiersze), encoding="utf-8")
    ustaw_mtime(sciezka, mtime)
    return sciezka


def godzina(w, od: datetime):
    return next(g for g in w.godziny if g.od == od)


def test_surowe_doby_zmiany_czasu(fixtures):
    w = elicznik.wczytaj_surowe([fixtures / "elicznik_surowy_wiosna.csv", fixtures / "elicznik_surowy_jesien.csv"])
    assert not w.bledne_doby and w.statusy == {"licznik": 142 + 196}
    doby = {d: [g for g in w.godziny if lokalna_doba(g.od) == d]
            for d in (date(2022, 3, 27), date(2022, 4, 1), date(2022, 10, 30), date(2022, 10, 31))}
    assert [len(v) for v in doby.values()] == [23, 24, 25, 24]
    # wiosna: 1:00 = 00:00–01:00 CET, ostatnia 24:00 = 23:00–24:00 CEST; brak wierszy po bilansowaniu → NULL
    wiosna = doby[date(2022, 3, 27)]
    assert wiosna[0].od == datetime(2022, 3, 26, 23, tzinfo=UTC) and wiosna[-1].od == datetime(2022, 3, 27, 21, tzinfo=UTC)
    assert all(g.pobor == Decimal("0.500") and g.pobor_bil is None and g.oddanie_bil is None for g in wiosna)
    # jesień: 3:00 dwa razy — najpierw 02:00–03:00 CEST (00:00Z), potem CET (01:00Z)
    jesien = doby[date(2022, 10, 30)]
    assert [g.od.hour for g in jesien[:4]] == [22, 23, 0, 1]
    assert all(b.od - a.od == timedelta(hours=1) for a, b in zip(jesien, jesien[1:]))
    assert all(g.pobor_bil == Decimal("0.400") and g.oddanie_bil == 0 and not g.szacunek for g in jesien)


def test_surowe_status_inny_niz_licznik_to_szacunek(tmp_path):
    a = surowy(tmp_path / "a.csv", [("2023-01-31 1:00", "1,000", "pobór [kWh]", "licznik"),
                                    ("2023-01-31 1:00", "0,000", "oddanie [kWh]", "Szacowany"),
                                    ("2023-01-31 2:00", "1,000", "pobór [kWh]", "LICZNIK")])
    w = elicznik.wczytaj_surowe([a])
    assert godzina(w, datetime(2023, 1, 30, 23, tzinfo=UTC)).szacunek  # którykolwiek rodzaj
    assert not godzina(w, datetime(2023, 1, 31, 0, tzinfo=UTC)).szacunek
    assert elicznik.nieznane_statusy(w) == {"szacowany": 1}


def test_surowe_deduplikacja_miedzy_plikami(tmp_path):
    k = "pobór [kWh]"
    stary = surowy(tmp_path / "stary.csv", [("2023-01-31 1:00", "1,000", k, "szacunek"),
                                            ("2023-01-31 2:00", "2,000", k, "licznik"),
                                            ("2023-01-31 3:00", "3,000", k, "licznik")], mtime=1_000_000)
    nowy = surowy(tmp_path / "nowy.csv", [("2023-01-31 1:00", "1,500", k, "licznik"),
                                          ("2023-01-31 2:00", "2,500", k, "szacunek"),
                                          ("2023-01-31 3:00", "3,500", k, "licznik")], mtime=2_000_000)
    w = elicznik.wczytaj_surowe([nowy, stary])  # kolejność argumentów bez znaczenia — liczy się mtime
    g1, g2, g3 = w.godziny
    assert (g1.pobor, g1.szacunek) == (Decimal("1.500"), False)  # odczyt z nowszego wygrywa z szacunkiem
    assert (g2.pobor, g2.szacunek) == (Decimal("2.000"), False)  # odczyt ze starszego wygrywa z szacunkiem
    assert (g3.pobor, g3.szacunek) == (Decimal("3.500"), False)  # równy status — nowszy plik
    assert w.konflikty_wartosci == 3 and len(w.godziny) == 3


def test_surowe_bledy(tmp_path):
    with pytest.raises(BladFormatu, match="nieznany Rodzaj"):
        elicznik.wczytaj_surowe([surowy(tmp_path / "a.csv", [("2023-01-31 1:00", "1", "moc [kW]", "licznik")])])
    with pytest.raises(BladFormatu, match="RRRR-MM-DD H:00"):
        elicznik.wczytaj_surowe([surowy(tmp_path / "b.csv", [("2023-01-31", "1", "pobór [kWh]", "licznik")])])
    # niekompletna doba jesienna z etykietą nieistniejącą wiosną → doba pominięta, raport
    w = elicznik.wczytaj_surowe([surowy(tmp_path / "c.csv", [("2023-03-26 3:00", "1", "pobór [kWh]", "licznik"),
                                                            ("2023-03-27 1:00", "1", "pobór [kWh]", "licznik")])])
    assert date(2023, 3, 26) in w.bledne_doby and len(w.godziny) == 1


def test_surowe_regula_doby_bez_odczytu(tmp_path):
    wiersze = [(f"2023-02-01 {h}:00", "0,000", r, "licznik") for r in ("pobór [kWh]", "oddanie [kWh]") for h in range(1, 25)]
    wiersze += [(f"2023-02-01 {h}:00", "0,300", "pobrana po zbilansowaniu [kWh]", "licznik") for h in range(1, 25)]
    w = elicznik.wczytaj_surowe([surowy(tmp_path / "a.csv", wiersze)])
    assert w.doby_bez_odczytu == [date(2023, 2, 1)]
    assert all(g.pobor is None and g.oddanie is None and g.pobor_bil == Decimal("0.300") and g.oddanie_bil is None
               for g in w.godziny)


def test_f1_plik_z_fixture(fixtures):
    w = elicznik.wczytaj_godzinowe(fixtures / "elicznik_godzinowe.csv")  # domyślnie: początek godziny
    assert not w.bledne_doby
    po_dobach = Counter(lokalna_doba(g.od) for g in w.godziny)
    assert po_dobach == {date(2022, 3, 27): 23, date(2022, 10, 30): 24, date(2022, 10, 31): 24}
    jesien = [g.od for g in w.godziny if lokalna_doba(g.od) == date(2022, 10, 30)]
    assert datetime(2022, 10, 30, 0, tzinfo=UTC) not in jesien      # zgubiona godzina CEST 02–03
    assert datetime(2022, 10, 30, 1, tzinfo=UTC) in jesien          # pojedyncze `2` = CET
    assert all(g.pobor_bil is None for g in w.godziny if lokalna_doba(g.od) == date(2022, 3, 27))
    puste = [g for g in w.godziny if g.pobor is None]
    assert len(puste) == 2 and all(g.pobor_bil == Decimal("0.200") for g in puste)


def test_f1_scalenie_z_surowymi_jesien(fixtures, tmp_path):
    w = elicznik.wczytaj_godzinowe(fixtures / "elicznik_godzinowe.csv")
    s = elicznik.wczytaj_surowe([fixtures / "elicznik_surowy_jesien.csv"])
    elicznik.scal(w, s)
    jesien = [g for g in w.godziny if lokalna_doba(g.od) == date(2022, 10, 30)]
    assert len(jesien) == 25                                          # godzina CEST uzupełniona z F2
    assert w.z_surowych_dodane == 1
    cest = next(g for g in jesien if g.od == datetime(2022, 10, 30, 0, tzinfo=UTC))
    assert cest.pobor == Decimal("0.500") and cest.pobor_bil == Decimal("0.400")
    # F2 ma pierwszeństwo dla godzin, które obejmuje (0,300 z F1 → 0,500 z F2) — także 31.10 z pustymi polami F1
    assert all(g.pobor == Decimal("0.500") for g in jesien)
    assert all(g.pobor == Decimal("0.500") for g in w.godziny if lokalna_doba(g.od) == date(2022, 10, 31))
    assert w.z_surowych_nadpisane == 24 + 24
    # wiosna tylko w F1 — bez zmian, szacunek false
    assert all(g.pobor == Decimal("0.250") and not g.szacunek for g in w.godziny if lokalna_doba(g.od) == date(2022, 3, 27))


def test_scalenie_tylko_rodzaje_obecne_w_surowym(tmp_path):
    p = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 31): pelna_doba()})
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    s = elicznik.wczytaj_surowe([surowy(tmp_path / "s.csv", [("2023-01-31 3:00", "7,000", "pobór [kWh]", "szacunek"),
                                                            ("2030-01-01 1:00", "1", "pobór [kWh]", "licznik")])])
    elicznik.scal(w, s)
    g = godzina(w, datetime(2023, 1, 31, 1, tzinfo=UTC))
    assert g.szacunek and g.pobor == Decimal("7.000")
    assert g.oddanie == Decimal("0.100") and g.pobor_bil == Decimal("0.900")  # rodzajów spoza F2 nie rusza
    assert sum(x.szacunek for x in w.godziny) == 1
    assert w.z_surowych_dodane == 1  # godzina tylko w F2
    wiersze = elicznik.wiersze_do_bazy(w, "hh")
    assert wiersze[0] == {"household_id": "hh", "od": "2023-01-30T23:00:00+00:00", "pobor_kwh": Decimal("1.000"),
                          "oddanie_kwh": Decimal("0.100"), "pobor_bil_kwh": Decimal("0.900"),
                          "oddanie_bil_kwh": Decimal("0.000"), "szacunek": False, "zrodlo": "elicznik_csv"}


def test_scal_zachowuje_doby_bez_odczytu_z_f1(tmp_path):
    p = plik_godzinowy(tmp_path / "g.csv", {
        date(2023, 7, 10): pelna_doba(pobor="0", oddanie="0", pbil="0,5", obil="0"),   # reguła → NULL
        date(2023, 7, 11): pelna_doba(pobor="0", oddanie="0", pbil="0,5", obil="0"),   # F2 przywraca wartości
        date(2023, 7, 12): pelna_doba()})
    w = elicznik.wczytaj_godzinowe(p, "koniec")
    assert w.doby_bez_odczytu == [date(2023, 7, 10), date(2023, 7, 11)]
    s = elicznik.wczytaj_surowe([surowy(tmp_path / "s.csv",
                                        [(f"2023-07-11 {h}:00", "0,700", r, "licznik")
                                         for r in ("pobór [kWh]", "oddanie [kWh]") for h in range(1, 25)]
                                        + [("2023-07-12 1:00", "1", "pobór [kWh]", "licznik")])])
    elicznik.scal(w, s)
    assert w.doby_bez_odczytu == [date(2023, 7, 10)]
    assert w.doby_z_surowych == {date(2023, 7, 11), date(2023, 7, 12)}
