import logging
import shlex
from datetime import date, timedelta
from decimal import Decimal as D

import httpx
import pytest
import requests

from atrapy import Baza, OpenMeteo, Panasonic, Tauron, csv_elicznika, doba
from energia import chmura_panasonic, konfiguracja, pogoda, sync, tauron
from energia.__main__ import main as polecenie
from energia.czas import polnoc_utc
from energia.supabase import Klient

DZIS = date(2030, 1, 20)
WCZORAJ = date(2030, 1, 19)
KONTA = {"supabase": ("ja@example.com", "haslo-supabase"), "tauron": ("login-tauron", "haslo-tauron"),
         "panasonic": ("pompa@example.com", "haslo-panasonic")}
TAJNE = [x for k in KONTA.values() for x in k] + ["SEKRETNY", "TOKEN-SUPABASE", "52.12", "21.99", "GUID-"]


def dni(a: date, b: date) -> list[date]:
    return [a + timedelta(days=i) for i in range((b - a).days + 1)]


def godziny(d: date, pobor="1.000", szacunek=False, **kw) -> list[dict]:
    w = {"pobor_kwh": pobor, "oddanie_kwh": "0.200", "pobor_bil_kwh": "0.800", "oddanie_bil_kwh": "0.000", **kw}
    return [{"household_id": "hh-1", "od": (polnoc_utc(d) + timedelta(hours=h)).isoformat(), "szacunek": szacunek,
             "zrodlo": "elicznik_csv", **{k: None if v is None else D(v) for k, v in w.items()}} for h in range(24)]


class Swiat:
    """Wszystkie usługi naraz; baza ma dane do 10.01, wczoraj = 19.01."""

    def __init__(self, tmp_path, monkeypatch, capsys):
        self.katalog, self.capsys = tmp_path / "dane", capsys
        (self.katalog / "wejscie").mkdir(parents=True)
        self.baza, self.tauron = Baza(), Tauron()
        self.panasonic, self.meteo = Panasonic(), OpenMeteo(date(2030, 1, 14))
        self.konta = dict(KONTA)
        self.baza.wstaw("inwestycja", {"household_id": "hh-1", "szer_geo": 52.12345, "dl_geo": 21.98765})
        for d in dni(date(2030, 1, 1), date(2030, 1, 10)):
            self.baza.wstaw("licznik_godzinowy", *godziny(d))
            self.baza.wstaw("pompa_dzienna", {"household_id": "hh-1", "data": str(d), "ogrzewanie_kwh": 10,
                                              "cwu_kwh": 2, "chlodzenie_kwh": 0, "temp_zewn_c": -1})
        for d in dni(date(2030, 1, 1), WCZORAJ):
            self.tauron.dane |= doba(d)
            self.panasonic.dni[d] = (10.0, 2.0, 0.0, -1.0)

        class Teraz(sync.datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2030, 1, 20, 9, 0, tzinfo=tz)

        monkeypatch.setattr(sync, "datetime", Teraz)
        monkeypatch.setattr(sync, "dane_logowania", self._konto)
        monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", lambda s, r, **kw: self.tauron(s, r, **kw))

        async def bez_app_store(_):
            return None
        monkeypatch.setattr("aioaquarea.auth.CCAppVersion.init", bez_app_store)
        monkeypatch.setattr("aioaquarea.auth.CCAppVersion.refresh", bez_app_store)
        pobierz_pompe, pobierz_pogode = chmura_panasonic.pobierz, pogoda.pobierz
        monkeypatch.setattr(chmura_panasonic, "pobierz", lambda *a: pobierz_pompe(*a, sesja=self.panasonic))
        monkeypatch.setattr(pogoda, "pobierz", lambda *a: pobierz_pogode(*a, httpx.MockTransport(self.meteo)))

    def _konto(self, konto="supabase"):
        if konto not in self.konta:
            raise SystemExit(f"Brak danych logowania w pęku kluczy ({konto})")
        return self.konta[konto]

    def uruchom(self, *argi) -> tuple[int, str]:
        klient = Klient("https://atrapa.supabase.co", "anon", transport=httpx.MockTransport(self.baza))
        kod = sync.main(list(argi), klient, self.katalog)
        io = self.capsys.readouterr()
        tekst = io.out + io.err
        for t in TAJNE:  # w każdym teście: żadnych haseł, loginów, tokenów i współrzędnych
            assert t not in tekst, t
        ostatnia = io.out.splitlines()[-1]
        assert ostatnia.startswith("WYNIK: ") and (ostatnia == "WYNIK: OK") == (kod == 0)
        return kod, tekst

    def licznik(self, d: date) -> list[dict]:
        ody = {(polnoc_utc(d) + timedelta(hours=h)).isoformat() for h in range(24)}
        return [w for k, w in self.baza.tabele["licznik_godzinowy"].items() if k in ody]


@pytest.fixture
def swiat(tmp_path, monkeypatch, capsys):
    return Swiat(tmp_path, monkeypatch, capsys)


def test_pelna_synchronizacja_i_idempotencja(swiat):
    kod, out = swiat.uruchom()
    assert kod == 0, out
    # od ostatniego dnia − 3 do wczoraj, jedno logowanie, limity czasu mimo braku ich w bibliotece
    assert swiat.tauron.zapytania == [(date(2030, 1, 7), WCZORAJ)] and swiat.tauron.logowania == 1
    assert set(swiat.tauron.timeouty) == {tauron.LIMIT_CZASU}
    assert swiat.panasonic.miesiace == ["20300101"]
    t = swiat.baza.tabele
    assert len(t["licznik_godzinowy"]) == 19 * 24 and len(t["pompa_dzienna"]) == 19
    assert "licznik_godzinowy: nowe 216, zmienione 0, bez zmian 96" in out
    assert "pompa_dzienna: nowe 9, zmienione 0, bez zmian 4" in out
    # pogoda pierwszy raz: od początku licznika; dni bez danych w archiwum nie zapisane
    assert min(t["pogoda_dzienna"]) == "2030-01-01" and max(t["pogoda_dzienna"]) == "2030-01-14"
    w = t["pogoda_dzienna"]["2030-01-01"]
    assert (D(w["naslonecznienie_kwh_m2"]), D(w["temp_sr_c"])) == (D("1.00"), D("1.3"))  # 3,6 MJ/m² = 1 kWh/m²
    q = swiat.meteo.zapytania[0]
    assert (q["latitude"], q["longitude"], q["models"]) == ("52.12", "21.99", "era5")
    assert {w["zrodlo"] for w in swiat.licznik(WCZORAJ)} == {"elicznik_api"}
    assert {w["zrodlo"] for w in swiat.licznik(date(2030, 1, 8))} == {"elicznik_csv"}  # bez zmian = bez zapisu

    swiat.baza.zapisy.clear()
    kod, out = swiat.uruchom()
    assert kod == 0 and swiat.baza.zapisy == [], out


def test_pogoda_od_roku_uruchomienia_i_uzupelnia_poczatek(swiat):
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 0 and "Zakres: 2030-01-01 … 2030-01-19 (początek: początek danych licznika)" in out
    # data uruchomienia dopisana później: brakujący początek dociągnięty mimo nowszych danych
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2028-06-15"})
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 0 and "początek roku uruchomienia instalacji; w bazie pogoda jest dopiero od 2030-01-01" in out
    t = swiat.baza.tabele["pogoda_dzienna"]
    assert min(t) == "2028-01-01" and len(t) == 366 + 365 + 14
    # potem już tylko zakładka
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert "Zakres: 2030-01-11 … 2030-01-19 (początek: ostatni dzień z danymi 2030-01-14 minus 3 dni)" in out
    swiat.baza.tabele["licznik_godzinowy"].clear()
    t.clear()
    assert swiat.uruchom("--zrodlo", "pogoda")[0] == 0 and min(t) == "2028-01-01"  # nie wymaga licznika


@pytest.mark.parametrize("szacunek,start,powod", [
    (date(2029, 11, 21), date(2029, 11, 21), "najstarszy szacunek z ostatnich 60 dni"),  # 60. dzień wstecz
    (date(2029, 11, 20), date(2030, 1, 7), "minus 3 dni"),                               # starszy: tylko --od
    (date(2030, 1, 9), date(2030, 1, 7), "minus 3 dni"),                                 # nigdy później niż zakładka
])
def test_szacunki_cofaja_poczatek(swiat, szacunek, start, powod):
    swiat.baza.wstaw("licznik_godzinowy", *godziny(szacunek, "0.500", szacunek=True))
    for d in dni(date(2029, 11, 20), date(2029, 12, 31)):
        swiat.tauron.dane |= doba(d)
    kod, out = swiat.uruchom("--zrodlo", "elicznik")
    assert kod == 0 and f"Zakres: {start} … 2030-01-19" in out and powod in out
    assert swiat.tauron.zapytania[0][0] == start and swiat.tauron.zapytania[-1][1] == WCZORAJ
    assert all((b - a).days < tauron.OKNO for a, b in swiat.tauron.zapytania)
    assert any(w["szacunek"] for w in swiat.licznik(szacunek)) == (szacunek < start)
    if szacunek == start:  # szacunek zastąpiony odczytem → kolejny raz zwykła zakładka
        _, out = swiat.uruchom("--zrodlo", "elicznik")
        assert "minus 3 dni" in out


def test_dry_run_nic_nie_zapisuje(swiat):
    (swiat.katalog / "wejscie" / "Dane_1.csv").write_bytes(csv_elicznika(doba(date(2030, 1, 11))))
    kod, out = swiat.uruchom("--dry-run")
    assert kod == 0 and swiat.baza.zapisy == [] and "DRY-RUN: nic nie zapisano" in out
    assert "Do zapisu (dry-run) → licznik_godzinowy: nowe 216" in out
    assert (swiat.katalog / "wejscie" / "Dane_1.csv").exists()


def test_test_na_zywo_jednego_zrodla(swiat):
    """Polecenie sprawdzające samo logowanie i format — inne usługi nietknięte."""
    kod, out = swiat.uruchom("--dry-run", "--zrodlo", "elicznik")
    assert kod == 0 and swiat.panasonic.miesiace == [] and "„licznik”:" in out
    kod, _ = swiat.uruchom("--dry-run", "--zrodlo", "aquarea")
    assert kod == 0 and swiat.tauron.logowania == 1


def test_szacunki_z_arkusza_zdjete_odczytem_a_puste_nie_psuja(swiat):
    d8, d9, d10 = (date(2030, 1, x) for x in (8, 9, 10))
    swiat.baza.wstaw("licznik_godzinowy", *godziny(d8, "0.500", szacunek=True), *godziny(d9), *godziny(d10))
    swiat.tauron.dane |= doba(d9, "0.000", "0.000", "0.000", "0.000") | doba(d10, "", "", "", "")
    kod, out = swiat.uruchom("--zrodlo", "elicznik")
    assert kod == 0, out
    assert {(D(w["pobor_kwh"]), w["szacunek"]) for w in swiat.licznik(d8)} == {(D(1), False)}
    for d in (d9, d10):
        assert {D(w["pobor_kwh"]) for w in swiat.licznik(d)} == {D(1)}
    assert "szacunki zastąpione odczytem: 24 h" in out
    assert "zostały lepsze dane z bazy" in out and ": 48" in out


def test_szacunek_z_api_i_opoznione_odczyty(swiat):
    d18 = date(2030, 1, 18)
    swiat.tauron.statusy[d18] = "szacunek CBP"
    swiat.tauron.dane |= doba(WCZORAJ, "0", "0", "0", "0")
    kod, out = swiat.uruchom("--zrodlo", "elicznik")
    assert kod == 0 and all(w["szacunek"] for w in swiat.licznik(d18))
    assert all(w["pobor_kwh"] is None for w in swiat.licznik(WCZORAJ))
    # wiersze NULL nie przesuwają zakresu
    swiat.tauron.dane |= doba(WCZORAJ)
    swiat.tauron.statusy.clear()
    kod, _ = swiat.uruchom("--zrodlo", "elicznik")
    assert swiat.tauron.zapytania[-1][0] == d18 - timedelta(days=3)
    assert not any(w["szacunek"] for w in swiat.licznik(d18)) and swiat.licznik(WCZORAJ)[0]["pobor_kwh"] is not None


@pytest.mark.parametrize("konto,nazwa,fraza", [
    ("panasonic", "Aquarea", "logowanie do Panasonic nieudane"),
    ("tauron", "eLicznik", "zamiast danych przyszła strona logowania"),
])
def test_zle_haslo_nie_blokuje_reszty(swiat, konto, nazwa, fraza):
    swiat.konta[konto] = (KONTA[konto][0], "zle-haslo-123")
    kod, out = swiat.uruchom()
    assert kod == 1 and f"WYNIK: BŁĄD W ŹRÓDŁACH: {nazwa}\n" in out and fraza in out
    assert "zle-haslo-123" not in out
    zapisane = {t for t, _ in swiat.baza.zapisy}
    assert len(zapisane) == 2 and "pogoda_dzienna" in zapisane


def test_brak_hasla_w_peku_kluczy(swiat):
    del swiat.konta["tauron"]
    kod, out = swiat.uruchom()
    assert kod == 1 and "Brak danych logowania w pęku kluczy (tauron)" in out
    assert len(swiat.baza.tabele["pompa_dzienna"]) == 19


@pytest.mark.parametrize("odpowiedz,fraza", [
    ((200, "text/html", b"<html>Zaakceptuj regulamin</html>"), "text/html zamiast CSV"),
    ((200, "application/json", b'{"error": 1}'), "application/json zamiast CSV"),
    ((503, "text/html", b"przerwa"), "HTTP 503"),
    ((200, "text/csv", b""), "pusty plik"),
    ((200, "text/csv", "Data; Strefa; Wartość ;Rodzaj;Status;\n".encode()), "nie oddał żadnych odczytów"),
    ((200, "text/csv", "Data; Strefa; Wartość ;Rodzaj;\n2030-01-11 1:00; T1;1,0;pobór [kWh]; \n".encode()), "innymi kolumnami"),
    ((200, "text/csv", "Data; Taryfa; Wartość ;Rodzaj;Status;\n2030-01-11 1:00; T1;1,0;pobór [kWh]; licznik; \n".encode()),
     "innymi kolumnami"),
    ((200, "text/csv", "Data; Strefa; Wartość ;Rodzaj;Status;\n2030-01-11 1:00; T1;1,0;pobór [kWh]; ; \n".encode()),
     "pustym statusem"),
])
def test_elicznik_zla_odpowiedz_nic_nie_zapisuje(swiat, odpowiedz, fraza):
    swiat.tauron.odpowiedz = odpowiedz
    kod, out = swiat.uruchom("--zrodlo", "elicznik")
    assert kod == 1 and fraza in out and "dane/wejscie" in out
    assert swiat.baza.zapisy == []


def test_elicznik_okna_i_awaria_w_srodku(swiat):
    swiat.tauron.dane |= {k: v for d in dni(date(2029, 11, 1), date(2029, 12, 31)) for k, v in doba(d).items()}
    swiat.tauron.odpowiedz, swiat.tauron.od_okna = (503, "text/html", b"x"), 1
    kod, out = swiat.uruchom("--zrodlo", "elicznik", "--od", "2029-11-01")
    assert swiat.tauron.zapytania == [(date(2029, 11, 1), date(2029, 12, 1)), (date(2029, 12, 2), date(2030, 1, 1))]
    assert kod == 1 and swiat.baza.zapisy == [("licznik_godzinowy", 31 * 24)]  # pierwsze okno zapisane
    # luka 2–31.12 widoczna w raporcie z gotowym poleceniem
    assert "dni bez danych 30" in out and "--zrodlo elicznik --od 2029-12-02" in out


@pytest.mark.parametrize("wyjatek,fraza", [
    (requests.ConnectTimeout("https://x?session_code=SEKRETNY-KOD"), "nie odpowiedział na czas"),
    (requests.ConnectionError("https://x?session_code=SEKRETNY-KOD"), "brak połączenia z eLicznikiem"),
    (RuntimeError("you have been banned"), "zablokował dostęp"),
    (RuntimeError("Keycloak login form not found"), "wygląda inaczej"),
    (KeyError("SEKRETNY"), "nieoczekiwany błąd KeyError"),
])
def test_elicznik_wyjatki_bez_tresci(swiat, monkeypatch, wyjatek, fraza):
    def wybuch(*a, **kw):
        raise wyjatek
    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", wybuch)
    kod, out = swiat.uruchom("--zrodlo", "elicznik", "pogoda")
    assert kod == 1 and fraza in out and swiat.baza.tabele["pogoda_dzienna"]


def test_aquarea_przerwa_w_chmurze(swiat):
    d = date(2030, 1, 14)
    swiat.panasonic.dni[d] = (0.0, 0.0, 0.0, None)
    swiat.panasonic.dni[date(2030, 1, 9)] = (0.0, 0.0, 0.0, None)  # w bazie są dobre dane
    swiat.panasonic.dni[date(2030, 1, 16)] = (-1, 2.0, 0.0, 126)   # znaczniki braku odczytu
    kod, out = swiat.uruchom("--zrodlo", "aquarea")
    t = swiat.baza.tabele["pompa_dzienna"]
    assert kod == 0 and t[str(d)]["ogrzewanie_kwh"] is None and t[str(d)]["temp_zewn_c"] is None
    assert D(t["2030-01-09"]["ogrzewanie_kwh"]) == 10
    assert t["2030-01-16"]["ogrzewanie_kwh"] is None and t["2030-01-16"]["temp_zewn_c"] is None
    assert "dni bez danych 2: 2030-01-14, 2030-01-16" in out


def test_aquarea_none_to_awaria_a_wczesniejsze_miesiace_zapisane(swiat, caplog):
    for d in dni(date(2029, 12, 1), date(2029, 12, 31)):
        swiat.panasonic.dni[d] = (8.0, 2.0, 0.0, 1.0)
    swiat.panasonic.awaria_miesiaca = "20300101"
    kod, out = swiat.uruchom("--zrodlo", "aquarea", "--od", "2029-12-01")
    assert kod == 1 and "nie oddała danych za 2030-01 (1000-0999: Logged out)" in out
    assert swiat.baza.zapisy == [("pompa_dzienna", 31)]
    assert not caplog.records  # logi biblioteki nie wyciekają
    assert logging.getLogger("aioaquarea").propagate


def test_aquarea_2fa_i_liczba_pomp(swiat):
    swiat.panasonic.kod_2fa = True
    kod, out = swiat.uruchom("--zrodlo", "aquarea")
    assert kod == 1 and "przerwane w nieznanym kroku (KeyError)" in out and "2FA" in out
    swiat.panasonic.kod_2fa, swiat.panasonic.pomp = False, 0
    kod, out = swiat.uruchom("--zrodlo", "aquarea")
    assert kod == 1 and "widzi 0 pomp" in out


def test_csv_daje_te_same_wiersze_co_api(swiat):
    swiat.uruchom("--zrodlo", "elicznik")
    z_api = {k: {p: w[p] for p in w if p != "zrodlo"} for k, w in swiat.baza.tabele["licznik_godzinowy"].items()}
    for k in [k for k, w in swiat.baza.tabele["licznik_godzinowy"].items() if w["zrodlo"] == "elicznik_api"]:
        del swiat.baza.tabele["licznik_godzinowy"][k]
    dane = {k: v for d in dni(date(2030, 1, 7), DZIS) for k, v in doba(d).items()}  # eksport z dzisiejszą dobą
    p = swiat.katalog / "wejscie" / "Dane_1.csv"
    p.write_bytes(csv_elicznika(dane))
    kod, out = swiat.uruchom("--zrodlo", "csv")
    assert kod == 0 and "Godziny spoza zakresu dat (pominięte): 24" in out
    z_csv = {k: {p: w[p] for p in w if p != "zrodlo"} for k, w in swiat.baza.tabele["licznik_godzinowy"].items()}
    assert z_csv == z_api
    assert not p.exists() and (swiat.katalog / "przetworzone" / "Dane_1.csv").exists()


def test_csv_zly_plik_zostaje_a_dobry_przechodzi(swiat):
    we = swiat.katalog / "wejscie"
    (we / "zly.csv").write_text("a;b\n1;2\n", encoding="utf-8")
    (we / "Dane_2.csv").write_bytes(csv_elicznika(doba(date(2030, 1, 11))))
    (we / "pompa.csv").write_text("data,ogrzewanie_kwh,cwu_kwh,chlodzenie_kwh,temp_zewn_c\n2030-01-12,5,1,0,2\n",
                                  encoding="utf-8")
    (swiat.katalog / "przetworzone").mkdir()
    (swiat.katalog / "przetworzone" / "Dane_2.csv").write_text("poprzedni", encoding="utf-8")
    kod, out = swiat.uruchom("--zrodlo", "csv")
    assert kod == 1 and "WYNIK: BŁĄD W ŹRÓDŁACH: pliki CSV" in out and "nie wczytano: zly.csv" in out
    assert [p.name for p in we.iterdir()] == ["zly.csv"] and len(swiat.licznik(date(2030, 1, 11))) == 24
    assert len(list((swiat.katalog / "przetworzone").iterdir())) == 3  # nic nie nadpisane
    assert "2030-01-12" in swiat.baza.tabele["pompa_dzienna"]


def test_csv_z_konca_okresu_nie_ukrywa_luki(swiat):
    (swiat.katalog / "wejscie" / "x.csv").write_bytes(csv_elicznika(doba(date(2030, 1, 18))))
    kod, _ = swiat.uruchom("--zrodlo", "csv", "elicznik")
    assert kod == 0 and swiat.tauron.zapytania[0][0] == date(2030, 1, 7)


def test_blad_zapisu_jednej_tabeli_i_pliku_nie_przenosi(swiat):
    swiat.baza.zepsute.add("licznik_godzinowy")
    p = swiat.katalog / "wejscie" / "x.csv"
    p.write_bytes(csv_elicznika(doba(date(2030, 1, 11))))
    kod, out = swiat.uruchom()
    assert kod == 1 and "BŁĄD W ŹRÓDŁACH: pliki CSV, eLicznik\n" in out and "naruszony CHECK" in out and p.exists()
    assert {t for t, _ in swiat.baza.zapisy} == {"pompa_dzienna", "pogoda_dzienna"}


def test_pusta_baza_i_brak_wspolrzednych(swiat):
    swiat.baza.tabele["licznik_godzinowy"].clear()
    swiat.baza.tabele["pompa_dzienna"].clear()
    kod, out = swiat.uruchom()
    assert kod == 1 and out.count("najpierw import historii") >= 3 and swiat.tauron.logowania == 0
    swiat.baza.tabele["inwestycja"].clear()
    kod, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2030-01-01")
    assert kod == 1 and "brak współrzędnych" in out


def test_zle_haslo_supabase(swiat):
    swiat.baza.login_ok = False
    kod, out = swiat.uruchom()
    assert kod == 3 and "Nic nie zapisano" in out and swiat.tauron.logowania == 0


def test_przerwanie_z_klawiatury(swiat, monkeypatch):
    def przerwij(*a):
        raise KeyboardInterrupt
    monkeypatch.setattr(chmura_panasonic, "pobierz", przerwij)
    kod, out = swiat.uruchom()
    assert kod == 3 and "Zapisano: licznik_godzinowy 216" in out


def test_strony_po_max_rows(swiat):
    swiat.baza.max_rows = 100
    kod, _ = swiat.uruchom("--zrodlo", "elicznik")
    assert kod == 0
    swiat.baza.zapisy.clear()
    kod, _ = swiat.uruchom("--zrodlo", "elicznik")
    assert kod == 0 and swiat.baza.zapisy == []


@pytest.mark.parametrize("argi", [["--do", "2030-01-20"], ["--od", "2030-01-10", "--do", "2030-01-09"], ["--zrodlo", "x"]])
def test_zle_argumenty(swiat, argi):
    with pytest.raises(SystemExit) as e:
        sync.main(argi)
    assert e.value.code == 2


def test_pogoda_zmiana_jednostki_i_blad(monkeypatch):
    def odp(status, dane):
        return httpx.MockTransport(lambda r: httpx.Response(status, json=dane))
    with pytest.raises(pogoda.BladFormatu, match="jednostka"):
        pogoda.pobierz("1", "2", DZIS, DZIS, odp(200, {"daily": {}, "daily_units": dict.fromkeys(pogoda.JEDNOSTKI, "°F")}))
    with pytest.raises(pogoda.BladZrodla, match="HTTP 400 za dużo"):
        pogoda.pobierz("1", "2", DZIS, DZIS, odp(400, {"error": True, "reason": "za dużo"}))


def test_setup_zapisuje_tylko_podane_konta(monkeypatch, capsys):
    import getpass
    import keyring
    pek = {}
    monkeypatch.setattr(keyring, "set_password", lambda u, k, v: pek.update({k: v}))
    monkeypatch.setattr(keyring, "get_password", lambda u, k: pek.get(k))
    loginy = iter(["", "tauron-l", "pana-l"])
    monkeypatch.setattr("builtins.input", lambda _: next(loginy))
    monkeypatch.setattr(getpass, "getpass", lambda _: "tajne-haslo")
    assert polecenie(["setup"]) == 0
    assert set(pek) == {"tauron_login", "tauron_haslo", "panasonic_login", "panasonic_haslo"}
    assert "tajne-haslo" not in capsys.readouterr().out
    assert konfiguracja.dane_logowania("tauron") == ("tauron-l", "tajne-haslo")
    with pytest.raises(SystemExit, match="setup supabase"):
        konfiguracja.dane_logowania()
    assert polecenie(["setup", "x"]) == 2 and polecenie([]) == 2


def test_readme_polecenia_sync(swiat):
    from test_import_historii import bloki_readme
    bloki = [shlex.split(b) for b in bloki_readme() if "energia sync" in b]
    assert len(bloki) >= 4
    for b in bloki:
        assert b[:4] == ["python", "-m", "energia", "sync"]
        sync.argumenty(b[4:])
