import shlex
from datetime import date, timedelta
from decimal import Decimal

import pytest

import import_historii
from conftest import pelna_doba, plik_godzinowy
from energia import konfiguracja
from energia.supabase import BladSieci

SZABLON = import_historii.Path(import_historii.__file__).parent / "parametry.example.toml"


def pliki(tmp_path, fixtures):
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 30): pelna_doba(), date(2023, 1, 31): pelna_doba()})
    aq = tmp_path / "aq.csv"
    aq.write_text("data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c\r\n2023-01-30,10.0,2.0,0.0,-1.0\r\n"
                  "2023-01-31,10.0,2.0,0.0,-1.0\r\n", encoding="utf-8")
    return g, aq


def test_dry_run_zgodny_z_arkuszem(tmp_path, fixtures, parametry_wypelnione, monkeypatch, capsys):
    def brak():
        raise SystemExit("Brak adresu Supabase")
    monkeypatch.setattr(konfiguracja, "adres_i_klucz", brak)
    g, aq = pliki(tmp_path, fixtures)
    surowy = tmp_path / "s.csv"
    surowy.write_text("Data; Strefa; Wartość ;Rodzaj;Status;\n" +
                      "".join(f"2023-01-31 {h}:00; T1;1,000;pobór [kWh]; szacunek; \n" for h in range(1, 25)),
                      encoding="utf-8")
    kod = import_historii.main([
        "--elicznik", str(g), "--elicznik-godzina", "koniec", "--elicznik-surowe", str(surowy),
        "--aquarea", str(aq), "--arkusz-odczyty", str(fixtures / "arkusz_odczyty.csv"),
        "--parametry", str(parametry_wypelnione),
        "--porownaj-elicznik-dziennie", str(fixtures / "arkusz_elicznik_dziennie.csv"), "--dry-run"])
    out = capsys.readouterr().out
    assert "rozbieżności: 0" in out, out
    assert "Godzin do zapisu: 48; szacunek: 24" in out
    assert "2023-01  | 48,0 | 4,8 | 43,2 | 0,0 | 48 | 0 | 24" in out
    assert "Miesięcy do zapisu: 5" in out and "DRY-RUN" in out
    assert "taryfy: 1 wiersz(y)\n  od 2021-01-01" in out and "  numer TEST/1" in out  # klucze w raporcie (#197)
    assert "UWAGA: nie porównano taryf, faktur i dziennika ustawień z bazą. Brak adresu" in out
    assert out.splitlines()[-1] == "WYNIK: OK (parametrów nie porównano z bazą)"
    assert kod == 0


def test_dry_run_rozbieznosc_zwraca_1(tmp_path, fixtures, capsys):
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 30): pelna_doba(pobor="2,000")})
    kod = import_historii.main(["--elicznik", str(g), "--elicznik-godzina", "koniec", "--dry-run",
                                "--porownaj-elicznik-dziennie", str(fixtures / "arkusz_elicznik_dziennie.csv")])
    out = capsys.readouterr().out
    assert kod == 1
    assert "2023-01-30: pobor import 48,0 ≠ arkusz 24,0" in out
    assert "2023-01-31: dzień tylko w arkuszu" in out


def test_porownanie_aquarea(tmp_path, fixtures, capsys):
    _, aq = pliki(tmp_path, fixtures)
    kod = import_historii.main(["--aquarea", str(aq), "--porownaj-aquarea", str(fixtures / "arkusz_aquarea.csv"), "--dry-run"])
    out = capsys.readouterr().out
    assert kod == 1  # w imporcie 2 dni (20 kWh), w arkuszu cały styczeń (70)
    assert "2023-01: ogrzewanie import 20,0 ≠ arkusz 70,0" in out


def test_dry_run_tylko_surowe(fixtures, capsys):
    kod = import_historii.main(["--elicznik-surowe", str(fixtures / "elicznik_surowy_wiosna.csv"),
                                str(fixtures / "elicznik_surowy_jesien.csv"), "--dry-run"])
    out = capsys.readouterr().out
    assert kod == 0
    assert "Godzin do zapisu: 96; szacunek: 0" in out
    assert "2022-03  | 11,5 | 2,3 | — | — | 23 | 0 | 0" in out   # doba 23 h, bez bilansowania
    assert "2022-10  | 24,5 | 4,9 | 19,6 | 0,0 | 49 | 0 | 0" in out
    assert "„licznik”: 338" in out


def test_dry_run_f1_i_f2(fixtures, capsys):
    kod = import_historii.main(["--elicznik", str(fixtures / "elicznik_godzinowe.csv"),
                                "--elicznik-surowe", str(fixtures / "elicznik_surowy_jesien.csv"), "--dry-run"])
    out = capsys.readouterr().out
    # syntetyczny surowy eksport różni się w każdej godzinie → podejrzenie przesunięcia
    assert kod == 1 and "WYNIK: ROZBIEŻNOŚCI: 1" in out
    assert "zmienionych 48 z 48 wspólnych godzin, dodanych (np. zgubiona godzina CEST jesienią) 1" in out
    assert "ROZBIEŻNOŚĆ: surowe eksporty zmieniły 48 z 48 wspólnych godzin (> 5%)" in out
    assert "Godzin do zapisu: 72;" in out


def test_dry_run_f1_jesien_dziura(fixtures, capsys):
    import_historii.main(["--elicznik", str(fixtures / "elicznik_godzinowe.csv"), "--dry-run"])
    out = capsys.readouterr().out
    assert "Doby niepełne" in out and "2022-10-30" in out
    assert "2022-10-30 00:00Z+1h" in out  # dziura po zgubionej godzinie CEST


def test_porownanie_null_przy_zerze_w_arkuszu_to_oczekiwane(tmp_path, capsys):
    from energia import arkusz as ark
    from energia import raport
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 7, 10): pelna_doba(pobor="0", oddanie="0", pbil="0,5", obil="0")})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    arkusz_dni = {date(2023, 7, 10): ark.DzienArkusza(Decimal(0), Decimal(0), Decimal("12.0"), Decimal(0),
                                                      Decimal(24), None, None, Decimal(24))}
    linie, n = raport.porownaj_elicznik(w, None, arkusz_dni)
    tekst = "\n".join(linie)
    assert n == 0, tekst                                   # NULL vs 0 i szacunek bez surowych — nie rozbieżności
    assert "Oczekiwane (NULL z reguł #166 w imporcie, 0 w arkuszu — nie liczone do rozbieżności): 2" in tekst
    assert "Dni bez surowego eksportu (godzin szacunku nie porównano): 1" in tekst
    # z surowym eksportem pokrywającym dzień — szacunek porównywany
    w.doby_z_surowych = {date(2023, 7, 10)}
    _, n = raport.porownaj_elicznik(w, None, arkusz_dni)
    assert n == 1


def _dzien(pob, odd, pbil=Decimal("12.0"), obil=Decimal(0), ogrz=None, cwu=None):
    from energia import arkusz as ark
    return ark.DzienArkusza(pob, odd, pbil, obil, Decimal(24), ogrz, cwu, None)


def test_porownanie_null_bez_reguly_to_rozbieznosc(tmp_path):
    from energia import raport
    # zimowa doba bez reguły, kolumna oddanie pusta w imporcie, 0 w arkuszu
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 10): pelna_doba(oddanie="", pbil="0,5")})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    linie, n = raport.porownaj_elicznik(w, None, {date(2023, 1, 10): _dzien(Decimal(24), Decimal(0))})
    assert n == 1 and "oddanie import — ≠ arkusz 0,0" in "\n".join(linie)


def test_porownanie_odwrotna_para_to_rozbieznosc(tmp_path):
    from energia import raport
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 10): pelna_doba(oddanie="0", pbil="0,5")})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    _, n = raport.porownaj_elicznik(w, None, {date(2023, 1, 10): _dzien(Decimal(24), None)})
    assert n == 1  # import 0, arkusz puste


def _styczen(n: int) -> list[date]:
    return [date(2023, 1, 1) + timedelta(days=i) for i in range(n)]


def _z_pustymi(tmp_path, dni: int, puste: int):
    """`dni` zgodnych dób, w pierwszych `puste` arkusz nie ma poboru."""
    from energia import raport
    ds = _styczen(dni)
    w = import_historii.elicznik.wczytaj_godzinowe(
        plik_godzinowy(tmp_path / "g.csv", {d: pelna_doba() for d in ds}), "koniec")
    return raport.porownaj_elicznik(w, None, {
        d: _dzien(None if i < puste else Decimal(24), Decimal("2.4"), pbil=Decimal("21.6")) for i, d in enumerate(ds)})


def test_porownanie_import_ma_wiecej_puste_w_arkuszu(tmp_path):
    from energia import raport
    ds = _styczen(20)
    g = plik_godzinowy(tmp_path / "g.csv", {
        ds[0]: pelna_doba(oddanie="0,001", pbil="", obil="0"), **{d: pelna_doba() for d in ds[1:]}})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    ark = {d: _dzien(Decimal(24), Decimal("2.4"), pbil=Decimal("21.6")) for d in ds}
    ark[ds[0]] = _dzien(None, None, pbil=Decimal(5), obil=None)
    linie, n = raport.porownaj_elicznik(w, None, ark)
    tekst = "\n".join(linie)
    # pobór i oddanie (także mniejsze niż tolerancja) — import ma więcej;
    # bil: import NULL przy wartości i import 0 przy pustym — nadal rozbieżności
    assert n == 2, tekst
    assert "Import ma więcej niż arkusz (nie liczone do rozbieżności): 2 (puste w arkuszu, w imporcie wartość ≠ 0: 2;" in tekst
    assert "pobor import 24,0 ≠ arkusz —" in tekst
    assert "pobor_bil import — ≠ arkusz 5,0" in tekst and "oddanie_bil import 0,0 ≠ arkusz —" in tekst


def test_porownanie_pusta_kolumna_w_arkuszu_to_rozbieznosc(tmp_path):
    assert _z_pustymi(tmp_path, 20, 1)[1] == 0      # dokładnie 5%
    linie, n = _z_pustymi(tmp_path, 40, 40)
    tekst = "\n".join(linie)
    assert n == 1 and "pobor: puste w arkuszu 40 z 40 dni" in tekst
    assert all(f"{d}: pobor import" in tekst for d in _styczen(40))  # pełna lista
    assert _z_pustymi(tmp_path, 39, 2)[1] == 1      # 5,1%


def _jesien(tmp_path, cest: str, z_surowym=True):
    """Doba 25 h: plik godzinowy bez godziny CEST 02–03 (24 × 1,0), surowy eksport ją dodaje."""
    e = import_historii.elicznik
    d = date(2023, 10, 29)
    w = e.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {d: pelna_doba(semantyka="poczatek")}))
    if z_surowym:
        s = tmp_path / "s.csv"
        etyk = [1, 2, 3, 3, *range(4, 25)]
        s.write_text("Data; Strefa; Wartość ;Rodzaj;Status;\n" + "".join(
            f"{d} {h}:00; T1;{cest if i == 2 else '1,000'};pobór [kWh]; licznik; \n" for i, h in enumerate(etyk)),
            encoding="utf-8")
        e.scal(w, e.wczytaj_surowe([s]))
    return d, w


@pytest.mark.parametrize("arkusz_pobor,rozbieznosci,jesienne", [
    ("24.0", 0, 1),   # różnica = dodana godzina
    ("23.95", 0, 1),  # w tolerancji zaokrągleń arkusza
    ("23.8", 1, 0),   # różnica większa niż dodana godzina
    ("24.3", 1, 0),   # różnica mniejsza niż dodana godzina
    ("26.0", 1, 0),   # arkusz ma więcej
])
def test_porownanie_jesienna_godzina_z_surowego(tmp_path, arkusz_pobor, rozbieznosci, jesienne):
    from energia import raport
    d, w = _jesien(tmp_path, "0,600")
    ark = {d: _dzien(Decimal(arkusz_pobor), Decimal("2.4"), pbil=Decimal("21.6"))}
    linie, n = raport.porownaj_elicznik(w, None, ark)
    tekst = "\n".join(linie)
    assert n == rozbieznosci, tekst
    assert f"jesienna godzina CEST dodana z surowego eksportu: {jesienne})" in tekst


def test_porownanie_doba_25h_bez_surowego_to_rozbieznosc(tmp_path):
    """Ta sama różnica, ale godziny nie dodał surowy eksport — rozbieżność."""
    from energia import raport
    d, w = _jesien(tmp_path, "0,600")
    w.godziny_dodane = set()
    _, n = raport.porownaj_elicznik(w, None, {d: _dzien(Decimal(24), Decimal("2.4"), pbil=Decimal("21.6"))})
    assert n == 1


def test_porownanie_godzina_dodana_w_zwyklej_dobie_to_rozbieznosc(tmp_path):
    """Surowy eksport uzupełnił dziurę w zwykłej dobie — wyjątek dotyczy tylko jesiennej zmiany czasu."""
    from energia import raport
    e = import_historii.elicznik
    d = date(2023, 1, 10)
    w = e.wczytaj_godzinowe(plik_godzinowy(tmp_path / "g.csv", {d: [x for x in pelna_doba() if x[0] != 3]}), "koniec")
    s = tmp_path / "s.csv"
    s.write_text(f"Data; Strefa; Wartość ;Rodzaj;Status;\n{d} 3:00; T1;1,000;pobór [kWh]; licznik; \n", encoding="utf-8")
    e.scal(w, e.wczytaj_surowe([s]))
    assert w.z_surowych_dodane == 1
    _, n = raport.porownaj_elicznik(w, None, {d: _dzien(Decimal(23), Decimal("2.3"), pbil=Decimal("20.7"))})
    assert n == 1


ARK_NAGL = "Data;Pobór (kWh);Oddanie (kWh);Pobór po zbilansowaniu (kWh);Oddanie po zbilansowaniu (kWh)"


def test_szacunki_z_arkusza_cli(tmp_path, capsys):
    dni = [date(2023, 7, i) for i in (1, 2, 3)]
    g = plik_godzinowy(tmp_path / "g.csv", {d: pelna_doba() for d in dni})
    surowy = tmp_path / "s.csv"  # jedna godzina 2.07 z odczytu — reszta doby bez surowego eksportu
    surowy.write_text("Data; Strefa; Wartość ;Rodzaj;Status;\n2023-07-02 1:00; T1;1,000;pobór [kWh]; licznik; \n",
                      encoding="utf-8")
    ark = tmp_path / "ark.csv"
    ark.write_text(ARK_NAGL + ";Godzin szacowanych przez Tauron (CBP)\n" + "".join(
        f"2023-07-0{i};24,0;2,4;21,6;0,0;{n}\n" for i, n in ((1, 24), (2, 7), (3, 0))), encoding="utf-8")
    argi = ["--elicznik", str(g), "--elicznik-godzina", "koniec", "--elicznik-surowe", str(surowy), "--dry-run",
            "--szacunki-z-arkusza", str(ark), "--porownaj-elicznik-dziennie", str(ark)]
    kod = import_historii.main(argi)
    out = capsys.readouterr().out
    assert kod == 0, out  # flagi nadanej z arkusza (2.07: 23 ≠ 7) nie liczymy jako rozbieżności
    assert "Godzin do zapisu: 72; szacunek: 47" in out
    assert "dób pełnych 1, częściowych 1; godzin według arkusza: 31, godzin oznaczonych: 47" in out
    assert "oznaczono wszystkie spoza surowego eksportu): 2023-07-02 (arkusz 7 h, oznaczono 23 h)" in out
    assert "(godzin szacunku nie porównano): 3" in out
    ark.write_text(ark.read_text(encoding="utf-8") + "2023-07-09;1;1;1;1;24\n", encoding="utf-8")
    import_historii.main(argi)
    assert "Szacunek w arkuszu, brak doby w imporcie: 1: 2023-07-09" in capsys.readouterr().out


def test_szacunki_z_arkusza_same_zera_ostrzezenie(tmp_path, capsys):
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 7, 1): pelna_doba()})
    ark = tmp_path / "ark.csv"
    for n, jest in (("0", True), ("3", False)):
        ark.write_text(ARK_NAGL + f";Godzin szacowanych\n2023-07-01;24,0;2,4;21,6;0,0;{n}\n", encoding="utf-8")
        import_historii.main(["--elicznik", str(g), "--elicznik-godzina", "koniec", "--dry-run",
                              "--szacunki-z-arkusza", str(ark)])
        assert ("UWAGA: żadna doba w arkuszu nie ma godzin szacowanych" in capsys.readouterr().out) is jest


def test_szacunki_z_arkusza_brak_kolumny_to_blad(tmp_path, capsys):
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 7, 1): pelna_doba()})
    ark = tmp_path / "ark.csv"
    ark.write_text(ARK_NAGL + "\n2023-07-01;24,0;2,4;21,6;0,0\n", encoding="utf-8")
    assert import_historii.main(["--elicznik", str(g), "--elicznik-godzina", "koniec", "--dry-run",
                                 "--szacunki-z-arkusza", str(ark)]) == 2
    assert "Godzin szacowanych" in capsys.readouterr().err


def test_porownanie_doba_samych_zer(tmp_path):
    """NULL z reguły samych zer: 0 w arkuszu oczekiwane, wartość w arkuszu — rozbieżność."""
    from energia import raport
    dni = [date(2023, 7, 10), date(2023, 7, 11)]
    g = plik_godzinowy(tmp_path / "g.csv", {d: pelna_doba(pobor="0", oddanie="0", pbil="0", obil="0") for d in dni})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    zero = Decimal(0)
    linie, n = raport.porownaj_elicznik(w, None, {dni[0]: _dzien(zero, zero, zero, zero),
                                                  dni[1]: _dzien(Decimal(5), zero, zero, zero)})
    assert n == 1 and "nie liczone do rozbieżności): 7" in "\n".join(linie)
    assert "→ wszystkie NULL): 2: 2023-07-10…2023-07-11" in "\n".join(raport.raport_elicznik(w))


def test_porownanie_aquarea_miesiac_pusty_w_arkuszu():
    from energia import aquarea, raport
    from energia.arkusz import MiesiacAquarea
    mies = [date(2022 + i // 12, i % 12 + 1, 1) for i in range(20)]
    w = aquarea.WynikAquarea([aquarea.Dzien(m, Decimal(0 if m == mies[0] else 1), Decimal(2), None, None) for m in mies])
    ark = {m: MiesiacAquarea(Decimal(1), Decimal(2), None) for m in mies}
    ark[mies[0]] = MiesiacAquarea(None, None, None)
    linie, n = raport.porownaj_aquarea(w, ark)
    tekst = "\n".join(linie)
    assert n == 1 and "ogrzewanie import 0,0 ≠ arkusz —" in tekst  # import 0 — rozbieżność
    assert "Import ma więcej niż arkusz (nie liczone do rozbieżności): 1 " in tekst and "cwu import 2,0 ≠ arkusz —" in tekst
    ark[mies[1]] = MiesiacAquarea(Decimal(1), None, None)         # 2 z 20 miesięcy > 5%
    linie, n = raport.porownaj_aquarea(w, ark)
    assert n == 2 and "cwu: puste w arkuszu 2 z 20 miesięcy" in "\n".join(linie)


def test_porownanie_pompa_przerwa_vs_poza_przerwa(tmp_path):
    from energia import aquarea, raport
    dni = [date(2024, 1, 28), date(2024, 7, 1)]
    g = plik_godzinowy(tmp_path / "g.csv", {d: pelna_doba(pbil="0,5") for d in dni})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    aq = tmp_path / "aq.csv"
    aq.write_text("data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c\n2024-01-27,5,1,0,\n2024-01-28,0,0,0,\n"
                  "2024-07-01,,,0,\n2024-07-02,0,1,0,20\n", encoding="utf-8")
    a = aquarea.wczytaj_dzienne(aq, do_dnia=date(2024, 7, 2))
    assert a.wyzerowane_przerwy == [date(2024, 1, 28)]
    ark = {d: _dzien(Decimal(24), Decimal("2.4"), ogrz=Decimal(0), cwu=Decimal(0)) for d in dni}
    linie, n = raport.porownaj_elicznik(w, a, ark)
    tekst = "\n".join(linie)
    assert n == 2, tekst  # 2024-07-01: pompa ogrzewanie i cwu NULL poza przerwą
    assert "2024-07-01: pompa ogrzewanie import — ≠ arkusz 0,0" in tekst
    assert "nie liczone do rozbieżności): 2" in tekst  # 2024-01-28 ogrzewanie i cwu


def test_porownanie_bil_null_od_kwietnia_2022_to_rozbieznosc(tmp_path):
    """bil NULL przy 0 w arkuszu: oczekiwane tylko przed 1.04.2022 — 31.03 tak, 1.04 już nie."""
    from energia import raport
    dni = [date(2022, 3, 31), date(2022, 4, 1)]
    g = plik_godzinowy(tmp_path / "g.csv", {d: pelna_doba(pbil="", obil="") for d in dni})
    w = import_historii.elicznik.wczytaj_godzinowe(g, "koniec")
    ark = {d: _dzien(Decimal(24), Decimal("2.4"), pbil=Decimal(0), obil=Decimal(0)) for d in dni}
    linie, n = raport.porownaj_elicznik(w, None, ark)
    tekst = "\n".join(linie)
    assert n == 2, tekst
    assert "2022-04-01: pobor_bil import — ≠ arkusz 0,0" in tekst
    assert "2022-04-01: oddanie_bil import — ≠ arkusz 0,0" in tekst
    assert "nie liczone do rozbieżności): 2" in tekst  # 2022-03-31: oba pola bil


@pytest.mark.parametrize("argv,blad", [
    (["--elicznik", "x.csv", "--elicznik-godzina", "srodek"], "invalid choice"),
    ([], "co najmniej jedno źródło"),
    (["--aquarea", "a.csv", "--nadpisz-parametry"], "--nadpisz-parametry wymaga --parametry"),
    (["--aquarea", "a.csv", "--szacunki-z-arkusza", "x.csv"], "--szacunki-z-arkusza wymaga"),
    (["--aquarea", "a.csv", "--porownaj-elicznik-dziennie", "x.csv"], "wymaga --elicznik-surowe"),
])
def test_argumenty(argv, blad, capsys):
    with pytest.raises(SystemExit):
        import_historii.argumenty(argv)
    assert blad in capsys.readouterr().err


def test_bledny_format_kod_2(tmp_path, capsys):
    p = tmp_path / "g.csv"
    p.write_text("x;y\n1;2\n", encoding="utf-8")
    assert import_historii.main(["--elicznik", str(p), "--elicznik-godzina", "koniec", "--dry-run"]) == 2
    assert "BŁĄD FORMATU" in capsys.readouterr().err


def test_bledne_doby_blokuja_zapis(tmp_path, capsys):
    g = plik_godzinowy(tmp_path / "g.csv", {date(2023, 1, 30): pelna_doba(semantyka="poczatek")})
    assert import_historii.main(["--elicznik", str(g), "--elicznik-godzina", "koniec"]) == 2
    assert "PRZERWANO" in capsys.readouterr().err


class KlientAtrapa:
    household_id = "hh-1"
    pada_na, blad, zalogowany = None, BladSieci("zapis: brak połączenia z Supabase"), False

    def __init__(self):
        self.upserty, self.dodane = [], []

    def zaloguj(self, email, haslo):
        self.zalogowany = True

    def policz(self, tabela):
        return 7

    def upsert(self, tabela, wiersze, on_conflict, postep=None):
        self.upserty.append((tabela, on_conflict, wiersze))
        if tabela == self.pada_na:
            postep(tabela, 1, len(wiersze))
            raise self.blad
        postep(tabela, len(wiersze), len(wiersze))
        return len(wiersze)

    def pobierz(self, tabela, kolumny, filtry=None, sortuj=None, limit=None):
        return []

    def dodaj(self, tabela, wiersze, on_conflict, postep=None):
        self.dodane.append((tabela, on_conflict, wiersze))
        postep(len(wiersze))
        return len(wiersze)


def test_niewypelniony_szablon_odrzucony(capsys):
    assert import_historii.main(["--parametry", str(SZABLON), "--dry-run"]) == 2
    io = capsys.readouterr()
    assert "wartości z szablonu" in io.err and io.out.splitlines()[-1] == "WYNIK: BŁĄD"


def test_zapis_klucze_naturalne(tmp_path, fixtures, parametry_wypelnione, capsys):
    g, aq = pliki(tmp_path, fixtures)
    a = import_historii.argumenty(["--elicznik", str(g), "--elicznik-godzina", "koniec", "--aquarea", str(aq),
                                   "--arkusz-odczyty", str(fixtures / "arkusz_odczyty.csv"), "--parametry",
                                   str(parametry_wypelnione)])
    k = KlientAtrapa()
    zapisane = {}
    import_historii.zapisz(k, import_historii.wczytaj(a), import_historii.Wyjscie(), zapisane)
    klucze = {t: oc for t, oc, _ in k.upserty}
    assert klucze == {"licznik_godzinowy": "household_id,od", "pompa_dzienna": "household_id,data",
                      "odczyty_miesieczne": "household_id,miesiac", "inwestycja": "household_id",
                      "ceny_wegla": "household_id,rok", "instalacja": "household_id,od,typ"}
    # edytowane w aplikacji (#228): tylko dodanie brakujących, nigdy upsert
    assert {t: oc for t, oc, _ in k.dodane} == {"taryfy": "household_id,od", "faktury": "household_id,numer",
                                                "zmiany_ustawien": "household_id,od,kategoria"}
    assert all(w["household_id"] == "hh-1" for _, _, ws in k.upserty + k.dodane for w in ws)
    out = capsys.readouterr().out
    assert "faktury: dodano 1, nadpisano 0" in out and "licznik_godzinowy: 48/48" in out
    assert zapisane["taryfy"] == 1 and zapisane["licznik_godzinowy"] == 48 and zapisane["pompa_dzienna"] == 2


@pytest.fixture
def import_z_atrapa(tmp_path, fixtures, monkeypatch):
    """Uruchamia import (bez --dry-run) na atrapie klienta; zwraca (kod, treść raportu, klient)."""
    import energia.supabase
    k = KlientAtrapa()
    monkeypatch.setattr(energia.supabase, "Klient", lambda *a: k)
    monkeypatch.setattr(konfiguracja, "adres_i_klucz", lambda: ("https://x", "k"))
    monkeypatch.setattr(konfiguracja, "dane_logowania", lambda: ("a", "b"))
    g, aq = pliki(tmp_path, fixtures)
    rap = tmp_path / "raport.txt"

    def uruchom(*argi):
        kod = import_historii.main(["--elicznik", str(g), "--elicznik-godzina", "koniec", "--aquarea", str(aq),
                                    "--raport", str(rap), *argi])
        return kod, rap.read_text(encoding="utf-8"), k
    return uruchom


def test_import_ok(import_z_atrapa, capsys):
    kod, raport_txt, k = import_z_atrapa()
    assert kod == 0 and [t for t, *_ in k.upserty] == ["licznik_godzinowy", "pompa_dzienna"]
    assert raport_txt.splitlines()[-1] == "WYNIK: OK" and "licznik_godzinowy: 7 → 7" in raport_txt
    assert capsys.readouterr().out == raport_txt


def test_import_rozbieznosci_blokuja_przed_logowaniem(import_z_atrapa, fixtures):
    ark = ["--porownaj-aquarea", str(fixtures / "arkusz_aquarea.csv")]
    kod, raport_txt, k = import_z_atrapa(*ark)
    assert kod == 1 and not k.zalogowany and not k.upserty
    assert "PRZERWANO przed logowaniem" in raport_txt and raport_txt.splitlines()[-1] == "WYNIK: ROZBIEŻNOŚCI: 2"
    kod, raport_txt, k = import_z_atrapa(*ark, "--dopusc-rozbieznosci")
    assert kod == 0 and k.upserty and raport_txt.splitlines()[-1] == "WYNIK: ZAPISANO MIMO ROZBIEŻNOŚCI: 2"


@pytest.mark.parametrize("blad,tekst", [(BladSieci("zapis: brak połączenia z Supabase"), "BŁĄD SUPABASE: zapis: brak"),
                                        (KeyboardInterrupt(), "PRZERWANO z klawiatury")])
def test_import_przerwany_mowi_co_zapisano(import_z_atrapa, monkeypatch, blad, tekst):
    monkeypatch.setattr(KlientAtrapa, "blad", blad)
    monkeypatch.setattr(KlientAtrapa, "pada_na", "pompa_dzienna")
    kod, raport_txt, _ = import_z_atrapa()
    assert kod == 3 and tekst in raport_txt
    assert "Zapisano przed przerwaniem: licznik_godzinowy 48, pompa_dzienna 1" in raport_txt
    assert "uruchom to samo polecenie ponownie — nic się nie zdubluje" in raport_txt
    assert raport_txt.splitlines()[-1] == "WYNIK: BŁĄD"


def test_import_bez_konfiguracji(import_z_atrapa, monkeypatch):
    def brak():
        raise SystemExit("Brak danych logowania")
    monkeypatch.setattr(konfiguracja, "dane_logowania", brak)
    kod, raport_txt, k = import_z_atrapa()
    assert kod == 3 and "BŁĄD: Brak danych logowania" in raport_txt and not k.upserty


def test_dry_run_sprawdza_adres(import_z_atrapa, monkeypatch):
    kod, raport_txt, k = import_z_atrapa("--dry-run")
    assert kod == 0 and not k.zalogowany and "klucz anon Supabase: znalezione" in raport_txt
    assert raport_txt.splitlines()[-1] == "WYNIK: OK"

    def brak():
        raise SystemExit("Brak adresu Supabase")
    monkeypatch.setattr(konfiguracja, "adres_i_klucz", brak)
    kod, raport_txt, _ = import_z_atrapa("--dry-run")
    assert kod == 0 and "UWAGA: import się nie uda, dopóki tego nie poprawisz. Brak adresu Supabase" in raport_txt


def test_raport_bledy_i_ochrona_wejscia(tmp_path, capsys):
    rap = tmp_path / "r.txt"
    assert import_historii.main(["--elicznik", str(tmp_path / "brak.csv"), "--dry-run", "--raport", str(rap)]) == 2
    tresc = rap.read_text(encoding="utf-8")
    assert "BRAK PLIKU: " in tresc and tresc.splitlines()[-1] == "WYNIK: BŁĄD"
    assert import_historii.main(["--elicznik", "x.csv", "--dry-run", "--raport", str(tmp_path / "brak" / "r.txt")]) == 2
    assert "nie da się zapisać raportu" in capsys.readouterr().err
    with pytest.raises(SystemExit):
        import_historii.argumenty(["--elicznik", str(rap), "--raport", str(tmp_path / "." / "r.txt")])
    assert "zostałby nadpisany" in capsys.readouterr().err


def test_kontrola_scalania_prog():
    from energia import elicznik, raport
    def zmienione(x, y):
        return raport.kontrola_scalania(elicznik.WynikElicznika([], z_surowych_nadpisane=x, z_surowych_wspolne=y))
    assert not zmienione(0, 0) and not zmienione(5, 100) and zmienione(6, 100)


def bloki_readme() -> list[str]:
    tekst = (SZABLON.parent / "README.md").read_text(encoding="utf-8")
    return [b.split("```", 1)[0].strip() for b in tekst.split("```bash\n")[1:]]


def test_readme_polecenia_do_wklejenia():
    """Interaktywny zsh nie zna komentarzy `#`; jedno polecenie na blok."""
    bloki = bloki_readme()
    assert len(bloki) > 10
    for b in bloki:
        assert "#" not in b, b
        assert all(l.endswith("\\") for l in b.splitlines()[:-1]), b


def test_readme_dry_run_i_import_to_te_same_dane():
    polecenia = [shlex.split(b.replace("\\\n", " "))[2:] for b in bloki_readme() if "--elicznik " in b]
    a, b = (import_historii.argumenty(p) for p in polecenia)
    assert a.dry_run and not b.dry_run and a.raport != b.raport
    pomin = {"dry_run", "raport"}
    assert {k: v for k, v in vars(a).items() if k not in pomin} == {k: v for k, v in vars(b).items() if k not in pomin}
    assert not b.dopusc_rozbieznosci and not b.dopusc_bledne_doby


def test_konfiguracja_z_env_i_pliku(tmp_path):
    env = tmp_path / ".env"
    env.write_text("VITE_SUPABASE_URL=https://z-pliku.supabase.co\nVITE_SUPABASE_ANON_KEY='klucz'\n"
                   "SUPABASE_PASSWORD=niebrane\n", encoding="utf-8")
    assert konfiguracja.adres_i_klucz({}, env) == ("https://z-pliku.supabase.co", "klucz")
    assert konfiguracja.adres_i_klucz({"SUPABASE_URL": "https://env", "SUPABASE_ANON_KEY": "k"}, env) == ("https://env", "k")
    with pytest.raises(SystemExit):
        konfiguracja.adres_i_klucz({}, tmp_path / "brak.env")
    with pytest.raises(SystemExit, match="z szablonu"):
        konfiguracja.adres_i_klucz({}, SZABLON.parents[2] / ".env.example")
