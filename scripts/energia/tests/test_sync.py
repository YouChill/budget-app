import json
import logging
import re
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
    assert (q["latitude"], q["longitude"]) == ("52.12", "21.99") and "models" not in q  # model domyślny (#208)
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
    assert kod == 0 and "Starsze luki w bazie: 730 dni (2028-01-01…2029-12-30), pobierane osobno, zapytań: 1" in out
    t = swiat.baza.tabele["pogoda_dzienna"]
    assert min(t) == "2028-01-01" and len(t) == 366 + 365 + 14
    # potem już tylko zakładka
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert "Zakres: 2029-12-31 … 2030-01-19 (początek: ostatni dzień z danymi 2030-01-14 minus 14 dni)" in out
    swiat.baza.tabele["licznik_godzinowy"].clear()
    t.clear()
    assert swiat.uruchom("--zrodlo", "pogoda")[0] == 0 and min(t) == "2028-01-01"  # nie wymaga licznika


@pytest.fixture
def pelny(swiat):
    """Baza z kompletem odczytów od 1.11.2029, Tauron oddaje ten sam okres."""
    for d in dni(date(2029, 11, 1), date(2029, 12, 31)):
        swiat.tauron.dane |= doba(d)
        swiat.baza.wstaw("licznik_godzinowy", *godziny(d))
    return swiat


@pytest.mark.parametrize("rodzaj", ["szacunek", "brak odczytu", "brak wiersza"])
@pytest.mark.parametrize("dzien,start", [
    (date(2029, 11, 21), date(2029, 11, 21)),  # 60. dzień wstecz
    (date(2029, 11, 20), date(2030, 1, 7)),    # starszy: tylko --od
    (date(2030, 1, 9), date(2030, 1, 7)),      # nigdy później niż zakładka
])
def test_szacunki_i_braki_cofaja_poczatek(pelny, rodzaj, dzien, start):
    t = pelny.baza.tabele["licznik_godzinowy"]
    klucz = godziny(dzien)[5]["od"]
    if rodzaj == "szacunek":
        t[klucz]["szacunek"] = True
    elif rodzaj == "brak odczytu":
        t[klucz]["pobor_kwh"] = None
    else:
        del t[klucz]
    kod, out = pelny.uruchom("--zrodlo", "elicznik")
    powod = f"najstarszy {rodzaj.replace('wiersza', 'odczytu')} z ostatnich 60 dni" if start == dzien else "minus 3 dni"
    assert kod == 0 and f"Zakres: {start} … 2030-01-19" in out and powod in out
    assert pelny.tauron.zapytania[0][0] == start and pelny.tauron.zapytania[-1][1] == WCZORAJ
    assert all((b - a).days < tauron.OKNO for a, b in pelny.tauron.zapytania)
    naprawiony = klucz in t and not t[klucz]["szacunek"] and t[klucz]["pobor_kwh"] is not None
    assert naprawiony == (dzien >= start)
    if naprawiony:  # kolejny raz zwykła zakładka
        assert "minus 3 dni" in pelny.uruchom("--zrodlo", "elicznik")[1]


def test_szacunek_i_brak_w_jednej_dobie(pelny):
    a, b = godziny(date(2029, 12, 5))[3:5]
    pelny.baza.tabele["licznik_godzinowy"][a["od"]]["szacunek"] = True
    del pelny.baza.tabele["licznik_godzinowy"][b["od"]]
    assert "najstarszy szacunek i brak odczytu z ostatnich 60 dni" in pelny.uruchom("--zrodlo", "elicznik")[1]


@pytest.mark.parametrize("zmiana,godzin", [(date(2030, 3, 31), 23), (date(2030, 10, 27), 25)])
def test_zmiana_czasu_to_nie_brak(zmiana, godzin):
    """Doba 23 h, pełna doba 25 h i jesienna godzina zgubiona w imporcie nie cofają początku."""
    from energia.czas import godzin_w_dobie, godzina_cest_jesienia
    assert godzin_w_dobie(zmiana) == godzin
    baza = Baza()
    klient = Klient("https://atrapa.supabase.co", "anon", transport=httpx.MockTransport(baza))
    p = sync.Przebieg(klient, None, None, zmiana + timedelta(days=10), True, None)
    wiersze = {}
    for d in dni(zmiana - timedelta(days=5), p.do):
        for h in range(godzin_w_dobie(d)):
            od = (polnoc_utc(d) + timedelta(hours=h)).isoformat()
            wiersze[od] = {"od": od, "pobor_kwh": 1, "szacunek": False}
    baza.tabele["licznik_godzinowy"] = wiersze
    assert p._najstarszy_do_poprawy() is None
    if godzin == 25:
        del wiersze[godzina_cest_jesienia(zmiana).isoformat()]
        assert p._najstarszy_do_poprawy() is None
    # ostatnia godzina tej doby (23. albo 25.) to już brak
    del wiersze[(polnoc_utc(zmiana + timedelta(days=1)) - timedelta(hours=1)).isoformat()]
    assert p._najstarszy_do_poprawy()[0] == zmiana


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
    assert "dni bez danych 2: 2030-01-14, 2030-01-16" in out and "nie nadpisały wartości: 2030-01-09" in out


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
    assert e.value.code == 2 and swiat.capsys.readouterr().out.splitlines()[-1] == "WYNIK: BŁĄD"


def test_kazdy_kod_2_ma_linie_wynik(tmp_path, capsys):
    import import_historii
    with pytest.raises(SystemExit) as e:
        import_historii.main([])
    assert e.value.code == 2 and capsys.readouterr().out.splitlines()[-1] == "WYNIK: BŁĄD"
    zly = ["--raport", str(tmp_path / "nie" / "ma.txt")]
    for co in (lambda: sync.main(zly), lambda: import_historii.main(["--parametry", "x", *zly]), lambda: polecenie(["synk"])):
        assert co() == 2 and capsys.readouterr().out.splitlines()[-1] == "WYNIK: BŁĄD"


def test_godziny_z_samych_zer_to_brak_i_uzupelniaja_sie(swiat):
    """Doba częściowo gotowa: zera z końca dnia → NULL, liczone jako brak, uzupełnione później."""
    czesc = {k: v[:10] + ["0.000"] * 14 for k, v in doba(WCZORAJ).items()}
    swiat.tauron.dane |= czesc
    kod, out = swiat.uruchom("--zrodlo", "elicznik")
    w = swiat.licznik(WCZORAJ)
    assert kod == 0 and sum(x["pobor_kwh"] is None and x["oddanie_bil_kwh"] is None for x in w) == 14
    assert "brak odczytu → NULL, do uzupełnienia później): 14" in out and "dni niepełne 1: 2030-01-19" in out
    swiat.tauron.dane |= doba(WCZORAJ)
    kod, out = swiat.uruchom("--zrodlo", "elicznik")
    assert "nowe 0, zmienione 14" in out and all(x["pobor_kwh"] is not None for x in swiat.licznik(WCZORAJ))
    assert "dni niepełne 0" in out


def test_godziny_z_samych_zer_w_recznym_csv(swiat):
    d = date(2030, 1, 11)
    (swiat.katalog / "wejscie" / "x.csv").write_bytes(
        csv_elicznika({k: ["0.000"] + v[1:] for k, v in doba(d).items()}))
    assert swiat.uruchom("--zrodlo", "csv")[0] == 0
    assert [w["pobor_kwh"] is None for w in swiat.licznik(d)].count(True) == 1


BIL = ("pobrana po zbilansowaniu", "oddana po zbilansowaniu")


@pytest.mark.parametrize("bez", [(), BIL[:1], BIL[1:], BIL])
def test_import_historii_zostawia_pojedyncze_zera(tmp_path, bez):
    from energia import elicznik
    p = tmp_path / "x.csv"
    p.write_bytes(csv_elicznika({k: ["0.000"] + v[1:] for k, v in doba(date(2030, 1, 11)).items() if k[1] not in bez}))
    g = elicznik.wczytaj_surowe([p]).godziny[0]
    assert g.pobor == 0 and g.oddanie == 0


@pytest.mark.parametrize("zrodlo", ["csv", "elicznik"])
@pytest.mark.parametrize("wartosci,puste", [
    (("0", "0", None, None), True),     # Tauron nie oddał wierszy po bilansowaniu (#206)
    (("0", "0", "0", None), True),
    (("0", "0", None, "0"), True),
    (("0", "0", "", ""), True),         # wiersze są, wartości puste
    (("0", "0", "0.3", None), False),
    (("0", "0", None, "0.3"), False),
    (("0.3", "0", None, None), False),
    (("0", "0.3", None, None), False),
    (("0", None, None, None), False),   # nie wiadomo, czy oddanie było zerem
])
def test_zera_bez_wartosci_po_bilansowaniu(swiat, zrodlo, wartosci, puste):
    d = date(2030, 1, 11)
    nowe = {}
    for (k, v), w in zip(doba(d).items(), wartosci):  # pierwsza godzina doby; brak rodzaju = brak wierszy
        if w is None:
            del swiat.tauron.dane[k]
        else:
            nowe[k] = [w] + v[1:]
    swiat.tauron.dane |= nowe
    (swiat.katalog / "wejscie" / "x.csv").write_bytes(csv_elicznika(nowe))
    kod, out = swiat.uruchom("--zrodlo", zrodlo)
    w = swiat.licznik(d)[0]
    assert kod == 0 and all(w[k] is None for k in ("pobor_kwh", "oddanie_kwh", "pobor_bil_kwh", "oddanie_bil_kwh")) == puste
    assert ("do uzupełnienia później): 1\n" in out) == puste
    assert (w["pobor_kwh"] is None) == puste


def test_pusty_status_w_recznym_csv(swiat):
    p = swiat.katalog / "wejscie" / "x.csv"
    p.write_bytes(csv_elicznika(doba(date(2030, 1, 11)), status=""))
    kod, out = swiat.uruchom("--zrodlo", "csv")
    assert kod == 1 and "pustym statusem" in out and p.exists() and swiat.baza.zapisy == []


def test_puste_okno_w_srodku_to_blad_z_datami(swiat):
    for d in dni(date(2029, 11, 1), date(2029, 12, 1)):
        swiat.tauron.dane |= doba(d)
    for k in [k for k in swiat.tauron.dane if k[0] == date(2030, 1, 1)]:
        del swiat.tauron.dane[k]
    kod, out = swiat.uruchom("--zrodlo", "elicznik", "--od", "2029-11-01")
    assert kod == 1 and "nie oddał żadnych odczytów za: 2029-12-02 … 2030-01-01." in out
    assert len(swiat.licznik(date(2029, 11, 5))) == 24 and len(swiat.licznik(WCZORAJ)) == 24  # reszta zapisana


def test_braki_od_poczatku_pobieranego_zakresu(swiat):
    """Luka starsza niż 90 dni jest widoczna, gdy ten okres był właśnie pobierany."""
    for d in dni(date(2029, 8, 3), date(2029, 12, 31)):
        swiat.tauron.dane |= doba(d)
    kod, out = swiat.uruchom("--zrodlo", "elicznik", "--od", "2029-08-01")
    assert kod == 0 and "Braki od 2029-08-01: dni bez danych 2" in out and "2029-08-01…2029-08-02" in out


@pytest.mark.parametrize("dni_okna,puste,blad", [
    (2, [False, True], False),   # ostatnie 2 dni jeszcze bez odczytów
    (4, [False, True], True),    # dłuższa pustka na końcu
    (2, [True, False], True),
])
def test_bez_wierszy(dni_okna, puste, blad):
    from energia.pliki import TrescCsv
    nagl = "Data; Strefa; Wartość ;Rodzaj;Status;\n"
    teksty = [TrescCsv("x", (nagl + ("" if p else "2030-01-01 1:00; T1;1;pobór [kWh]; licznik; \n")).encode()) for p in puste]
    okna = [(date(2030, 1, 1), date(2030, 1, dni_okna)), (date(2030, 2, 1), date(2030, 2, dni_okna))]
    assert bool(tauron._bez_wierszy(teksty, okna)) == blad


def test_wspolrzedne_nie_wychodza_z_bledu_open_meteo(swiat):
    powod = "Parameter out of range. Given: 52.12, 52.119998 and 52.12345 / 21.99 21.98765."
    swiat.meteo = lambda r: httpx.Response(400, json={"error": True, "reason": powod})
    kod, out = swiat.uruchom("--zrodlo", "pogoda")  # TAJNE sprawdza też 52.12 i 21.99
    assert kod == 1 and "HTTP 400 Parameter out of range. Given: ***" in out
    assert "52." not in out and "21.9" not in out


def test_wspolrzedne_zaslania_tez_wyjscie(swiat, monkeypatch):
    def wybuch(szer, dl, *a):
        raise pogoda.BladZrodla(f"lat={szer} lon={dl} 52.12345 21.98765")
    monkeypatch.setattr(pogoda, "pobierz", wybuch)
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 1 and "lat=*** lon=***" in out and "52.1" not in out and "21.9" not in out


def test_logi_bibliotek_http_wyciszone(swiat, caplog):
    """Nawet przy włączonym logowaniu DEBUG adresy z kodem sesji i współrzędnymi nie wychodzą."""
    caplog.set_level(logging.DEBUG)
    adapter, meteo = swiat.tauron, swiat.meteo

    def tauron_z_logiem(s, r, **kw):
        logging.getLogger("urllib3.connectionpool").debug("GET %s", "https://x/login?session_code=SEKRETNY-KOD")
        return adapter(s, r, **kw)

    swiat.tauron = tauron_z_logiem
    kod, _ = swiat.uruchom("--zrodlo", "elicznik", "pogoda")
    assert kod == 0 and meteo.zapytania and adapter.zapytania
    assert not [r for r in caplog.records if "SEKRETNY" in r.getMessage() or "latitude" in r.getMessage()]
    assert logging.getLogger("urllib3").propagate


def test_raport_podaje_dni_pompy_z_zachowana_wartoscia(swiat):
    swiat.panasonic.dni[date(2030, 1, 8)] = (0.0, 0.0, 0.0, 1.0)
    kod, out = swiat.uruchom("--zrodlo", "aquarea")
    assert kod == 0 and "nie nadpisały wartości: 2030-01-08\n" in out
    assert D(swiat.baza.tabele["pompa_dzienna"]["2030-01-08"]["ogrzewanie_kwh"]) == 10


@pytest.mark.parametrize("dry_run", [True, False])
def test_raport_podaje_zmienione_dni_pompy(swiat, dry_run):
    argi = ["--zrodlo", "aquarea"] + ["--dry-run"] * dry_run
    assert "zmienione dni pompy" not in swiat.uruchom("--dry-run", "--zrodlo", "aquarea")[1]
    for d in (8, 9):
        swiat.panasonic.dni[date(2030, 1, d)] = (11.0, 2.0, 0.0, -1.0)
    kod, out = swiat.uruchom(*argi)
    assert kod == 0 and "zmienione 2" in out and "  zmienione dni pompy: 2030-01-08…2030-01-09\n" in out


def test_lock_zawiera_wszystkie_zaleznosci():
    """Pełne przypięcie: każda zależność (także pośrednia, dla macOS i Linuksa) jest w pliku lock."""
    from importlib.metadata import requires
    from packaging.requirements import Requirement
    katalog = sync.DANE.parent

    def wczytaj(nazwa):
        return [Requirement(x) for x in (katalog / nazwa).read_text(encoding="utf-8").splitlines() if "==" in x]

    def norm(n):
        return n.lower().replace("_", "-").replace(".", "-")

    lock = wczytaj("requirements-lock.txt")
    for system in ("darwin", "linux"):
        env = {"sys_platform": system, "platform_system": system.capitalize(), "python_version": "3.12",
               "python_full_version": "3.12.8", "extra": ""}
        przypiete = {norm(r.name): r.specifier for r in lock if not r.marker or r.marker.evaluate(env)}
        for r in wczytaj("requirements.txt"):
            assert przypiete[norm(r.name)] == r.specifier
        for nazwa in przypiete:
            for d in map(Requirement, requires(nazwa) or []):
                if not d.marker or d.marker.evaluate(env):
                    assert norm(d.name) in przypiete, f"{system}: {nazwa} wymaga {d.name}"


def test_pogoda_zmiana_jednostki_i_blad(monkeypatch):
    def odp(status, dane):
        return httpx.MockTransport(lambda r: httpx.Response(status, json=dane))
    with pytest.raises(pogoda.BladFormatu, match="jednostka"):
        pogoda.pobierz("1", "2", DZIS, DZIS, odp(200, {"daily": {}, "daily_units": dict.fromkeys(pogoda.JEDNOSTKI, "°F")}))
    with pytest.raises(pogoda.BladZrodla, match="HTTP 400 za dużo"):
        pogoda.pobierz("1", "2", DZIS, DZIS, odp(400, {"error": True, "reason": "za dużo"}))


def test_pogoda_korekta_ostatnich_dni_a_null_nie_nadpisuje(swiat):
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2029-06-15"})
    swiat.uruchom("--zrodlo", "pogoda")
    t = swiat.baza.tabele["pogoda_dzienna"]
    odpowiedz = swiat.meteo

    def skorygowana(r):
        d = json.loads(odpowiedz(r).content)
        i = d["daily"]["time"].index("2029-12-31")  # najstarszy dzień zakładki
        d["daily"]["temperature_2m_mean"][i] = -7.0
        i = d["daily"]["time"].index("2030-01-13")
        d["daily"]["temperature_2m_mean"][i] = 2.0
        d["daily"]["shortwave_radiation_sum"][i] = None
        for k in pogoda.KOLUMNY:  # dzień, który nagle zniknął z archiwum
            d["daily"][k][i - 1] = None
        return httpx.Response(200, json=d)

    swiat.meteo = skorygowana
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 0 and "nowe 0, zmienione 2" in out and "zmienione dni pompy" not in out
    assert D(t["2029-12-31"]["temp_sr_c"]) == -7
    assert (D(t["2030-01-13"]["temp_sr_c"]), D(t["2030-01-13"]["naslonecznienie_kwh_m2"])) == (2, 1)
    assert D(t["2030-01-12"]["temp_sr_c"]) == D("1.3")


def test_pogoda_przerwane_uzupelnianie_poczatku(swiat):
    """Ctrl+C na drugiej paczce zostawia lukę w środku; następne uruchomienie ją zamyka (#206)."""
    swiat.uruchom("--zrodlo", "pogoda")
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2026-06-15"})
    swiat.baza.zapisy.clear()
    swiat.baza.przerwij_po = 2  # świeże dni, potem pierwsza paczka początku
    assert swiat.uruchom("--zrodlo", "pogoda")[0] == 3
    swiat.baza.przerwij_po = None
    t = swiat.baza.tabele["pogoda_dzienna"]
    assert "2028-09-26" in t and "2028-09-27" not in t and "2030-01-01" in t
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 0 and "(2028-09-27…2029-12-30), pobierane osobno, zapytań: 1" in out
    assert len(t) == (date(2030, 1, 14) - date(2026, 1, 1)).days + 1
    assert "minus 14 dni" in swiat.uruchom("--zrodlo", "pogoda")[1]


@pytest.mark.parametrize("dzien,zapytania", [
    (None, [("2029-12-31", "2030-01-19")]),
    ("2030-01-05", [("2029-12-31", "2030-01-19")]),   # luka w zakładce niczego nie zmienia
    ("2024-02-29", [("2029-12-31", "2030-01-19"), ("2024-02-29", "2024-02-29")]),  # starsza: osobno (#212)
])
@pytest.mark.parametrize("rodzaj", ["brak wiersza", "NULL"])
def test_pogoda_pelna_historia_dociaga_tylko_koniec(swiat, dzien, zapytania, rodzaj):
    """Jak na produkcji: historia od 2019 r. już jest, więc zwykłe uruchomienie pobiera samą zakładkę."""
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2019-06-15"})
    for d in dni(date(2019, 1, 1), date(2030, 1, 14)):
        swiat.baza.wstaw("pogoda_dzienna", {"household_id": "hh-1", "data": str(d), "temp_sr_c": D("1.3"),
                                            "temp_min_c": -3, "temp_max_c": 5, "naslonecznienie_kwh_m2": 1})
    t = swiat.baza.tabele["pogoda_dzienna"]
    if dzien and rodzaj == "NULL":
        t[dzien]["temp_sr_c"] = None
    elif dzien:
        del t[dzien]
    kod, _ = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 0 and [(q["start_date"], q["end_date"]) for q in swiat.meteo.zapytania] == zapytania
    assert swiat.baza.zapisy == ([("pogoda_dzienna", 1)] if dzien else [])
    # --do sprzed luki: luka poza zakresem nie ma znaczenia
    swiat.meteo.zapytania.clear()
    assert swiat.uruchom("--zrodlo", "pogoda", "--do", "2023-05-20")[0] == 0
    assert swiat.meteo.zapytania[0]["start_date"] == "2023-05-06"


def pogoda_od(swiat, od: date, bez: set[date]):
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": str(od)})
    for d in dni(od, date(2030, 1, 14)):
        if d not in bez:
            swiat.baza.wstaw("pogoda_dzienna", {"household_id": "hh-1", "data": str(d), "temp_sr_c": D("1.3"),
                                                "temp_min_c": -3, "temp_max_c": 5, "naslonecznienie_kwh_m2": 1})


def test_pogoda_trwale_luki_nie_cofaja_pobierania(swiat):
    """Dostawca nigdy nie odda pierwszego dnia zakresu i dwóch ze środka (#212)."""
    swiat.meteo.nigdy = {date(2024, 1, 1), date(2025, 5, 5), date(2025, 5, 6)}
    pogoda_od(swiat, date(2024, 1, 1), swiat.meteo.nigdy)
    for _ in range(2):
        swiat.meteo.zapytania.clear()
        kod, out = swiat.uruchom("--zrodlo", "pogoda")
        assert kod == 0 and swiat.baza.zapisy == []
        assert [(q["start_date"], q["end_date"]) for q in swiat.meteo.zapytania] == [
            ("2029-12-31", "2030-01-19"), ("2024-01-01", "2024-01-01"), ("2025-05-05", "2025-05-06")]
        # świeże dni i stara luka mają różne komunikaty
        assert "nie ma: 5 (2030-01-15…2030-01-19) — dociągnie je następne uruchomienie" in out
        assert "Stare dni, których dostawca nie ma: 3 (2024-01-01, 2025-05-05…2025-05-06) — mogą nie pojawić się nigdy; kolejne uruchomienia nadal" in out
        assert out.count("dociągnie je następne uruchomienie") == 1
        assert "dni bez danych 3: 2024-01-01, 2025-05-05…2025-05-06" in out and "Ponowna próba" not in out


def test_pogoda_stare_dni_w_zakresie_z_od(swiat):
    swiat.meteo.nigdy = {date(2030, 1, 4), date(2030, 1, 5)}
    _, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2030-01-01")
    assert "Stare dni, których dostawca nie ma: 1 (2030-01-04) — mogą nie pojawić się nigdy\n" in out
    assert "nie ma: 6 (2030-01-05, 2030-01-15…2030-01-19) — dociągnie" in out


def test_pogoda_awaria_przy_luce_nie_zabiera_swiezych_dni(swiat):
    pogoda_od(swiat, date(2025, 1, 1), {date(2025, 5, 5), date(2030, 1, 14)})
    dostawca = swiat.meteo
    swiat.meteo = lambda r: httpx.Response(429) if r.url.params["start_date"] == "2025-05-05" else dostawca(r)
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    t = swiat.baza.tabele["pogoda_dzienna"]
    assert kod == 1 and "HTTP 429" in out and "2030-01-14" in t and "2025-05-05" not in t
    swiat.meteo = dostawca
    assert swiat.uruchom("--zrodlo", "pogoda")[0] == 0 and "2025-05-05" in t


def test_pogoda_luka_sprzed_roku_uruchomienia_nie_cofa_poczatku(swiat):
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2029-06-15"})
    for d in dni(date(2028, 1, 1), date(2030, 1, 14)):
        if d != date(2028, 5, 10):
            swiat.baza.wstaw("pogoda_dzienna", {"household_id": "hh-1", "data": str(d), "temp_sr_c": 1})
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 0 and "minus 14 dni" in out and "Ponowna próba" not in out
    assert [(q["start_date"], q["end_date"]) for q in swiat.meteo.zapytania] == [("2029-12-31", "2030-01-19")]


def test_pogoda_luka_sprzed_startu_w_oknie_raportu(swiat):
    """Tej luki sync sam nie pobierze, więc raport podaje polecenie, a po nim niczego nie obiecuje."""
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 11, 5), date(2029, 12, 10)})
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2030-01-02"})
    swiat.meteo.nigdy = {date(2029, 11, 5)}
    _, out = swiat.uruchom("--zrodlo", "pogoda")
    assert len(swiat.meteo.zapytania) == 1 and "Starsze luki" not in out
    assert "Ponowna próba: python -m energia sync --zrodlo pogoda --od 2029-11-05" in out
    _, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2029-11-05")
    assert "2029-12-10" in swiat.baza.tabele["pogoda_dzienna"]
    assert "dostawca nie ma: 1 (2029-11-05) — mogą nie pojawić się nigdy\n" in out and "Ponowna próba" not in out


def test_pogoda_od_pozniejsze_niz_luka_bez_podpowiedzi(swiat):
    """Lukę sprzed --od, ale od początku instalacji, pobierze sam zwykły przebieg (#267)."""
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 12, 10)})
    _, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2030-01-10")
    assert "dni bez danych 1: 2029-12-10" in out and "Ponowna próba" not in out
    _, out = swiat.uruchom("--zrodlo", "pogoda")
    assert "2029-12-10" in swiat.baza.tabele["pogoda_dzienna"]


def test_pogoda_od_pozniejsze_niz_luka_sprzed_startu(swiat):
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 11, 5)})
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2030-01-02"})
    _, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2030-01-10")
    assert "Ponowna próba: python -m energia sync --zrodlo pogoda --od 2029-11-05" in out


def test_pogoda_nieudane_od_podpowiada_od_razu(swiat):
    """Luki sprzed startu nikt sam nie pobierze, więc po nieudanym --od polecenie jest już w tym raporcie (#267)."""
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 11, 5), date(2030, 1, 3)})
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2030-01-02"})
    swiat.meteo = lambda r: httpx.Response(500, json={})
    kod, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2029-11-01")
    assert kod == 1 and "Ponowna próba: python -m energia sync --zrodlo pogoda --od 2029-11-05" in out


def test_pogoda_dry_run_z_od_nadal_podpowiada(swiat):
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 11, 5)})
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2030-01-02"})
    _, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2029-11-01", "--dry-run")
    assert "Ponowna próba: python -m energia sync --zrodlo pogoda --od 2029-11-05" in out


def test_pogoda_od_poczatek_po_pobraniu_licznika(swiat):
    """Bez daty uruchomienia początek wynika z licznika, a ten sam przebieg dopiero go wypełnia."""
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 11, 10)})
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": None})
    swiat.baza.tabele["licznik_godzinowy"].clear()
    _, out = swiat.uruchom("--zrodlo", "elicznik", "pogoda", "--od", "2029-12-01")
    assert "Ponowna próba: python -m energia sync --zrodlo pogoda --od 2029-11-10" in out


def test_pogoda_od_bez_licznika_i_daty(swiat):
    """Początkiem jest wtedy pierwszy dzień pogody, więc luka po nim uzupełni się sama."""
    pogoda_od(swiat, date(2029, 1, 1), {date(2029, 11, 10)})
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": None})
    swiat.baza.tabele["licznik_godzinowy"].clear()
    _, out = swiat.uruchom("--zrodlo", "pogoda", "--od", "2029-12-01")
    assert "dni bez danych 1: 2029-11-10" in out and "Ponowna próba" not in out


def test_pogoda_blad_dostawcy_i_bazy_w_jednym_raporcie(swiat):
    luki = {date(2025, 1, 5), date(2026, 1, 5)}
    pogoda_od(swiat, date(2025, 1, 1), luki)
    for d in dni(date(2030, 1, 15), WCZORAJ):
        swiat.meteo.nigdy.add(d)
    dostawca = swiat.meteo
    swiat.meteo = lambda r: httpx.Response(500, json={}) if r.url.params["start_date"] == "2025-01-05" else dostawca(r)
    swiat.baza.zepsute = {"pogoda_dzienna"}
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 1 and "nie pobrano części starszych luk: Open-Meteo: HTTP 500" in out and "naruszony CHECK" in out


def test_pogoda_blad_formatu_przy_jednej_luce(swiat):
    luki = {date(2025, 1, 5), date(2026, 1, 5)}
    pogoda_od(swiat, date(2025, 1, 1), luki)
    dostawca = swiat.meteo
    swiat.meteo = lambda r: httpx.Response(200, json={"daily": {}}) if r.url.params["start_date"] == "2025-01-05" else dostawca(r)
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 1 and "nie pobrano części starszych luk: Open-Meteo: nieznany format odpowiedzi" in out
    assert "2026-01-05" in swiat.baza.tabele["pogoda_dzienna"] and "2025-01-05" not in swiat.baza.tabele["pogoda_dzienna"]


def test_pogoda_stare_dni_tylko_z_luk(swiat):
    """Jedno zapytanie obejmuje dwie luki; dzień między nimi jest w bazie, choć dostawca już go nie oddaje."""
    swiat.meteo.nigdy = {date(2025, 5, 5), date(2025, 5, 7), date(2025, 5, 9)}
    pogoda_od(swiat, date(2025, 1, 1), {date(2025, 5, 5), date(2025, 5, 9)})
    _, out = swiat.uruchom("--zrodlo", "pogoda")
    assert "Stare dni, których dostawca nie ma: 2 (2025-05-05, 2025-05-09)" in out


def test_pogoda_pusta_baza_stare_dni_od_poczatku(swiat):
    """Pierwszy przebieg: początek zakresu jest już znany, więc raport mówi, że następne będą pytać."""
    swiat.baza.wstaw("inwestycja", {"household_id": "hh-1", "data_uruchomienia": "2029-06-15"})
    swiat.meteo.nigdy = {date(2029, 3, 1)}
    _, out = swiat.uruchom("--zrodlo", "pogoda")
    assert "dostawca nie ma: 1 (2029-03-01) — mogą nie pojawić się nigdy; kolejne uruchomienia nadal będą o nie pytać" in out
    assert "Ponowna próba" not in out


def test_pogoda_wiele_luk_kilka_zapytan(swiat):
    """Co drugi dzień bez pogody i trwałe braki: najwyżej 5 zapytań, każda luka objęta, reszta nietknięta."""
    bez = set(dni(date(2024, 1, 1), date(2029, 12, 1))[::2])
    swiat.meteo.nigdy = set(sorted(bez)[::3])
    pogoda_od(swiat, date(2024, 1, 1), bez)
    swiat.baza.tabele["pogoda_dzienna"]["2024-01-02"]["temp_sr_c"] = 9
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    t = swiat.baza.tabele["pogoda_dzienna"]
    assert kod == 0 and len(swiat.meteo.zapytania) <= 1 + sync.LUKI_ZAPYTAN
    assert {d for d in bez if str(d) not in t} == swiat.meteo.nigdy and t["2024-01-02"]["temp_sr_c"] == 9
    assert out.count("Starsze luki") == out.count("Stare dni") == 1


def test_zapytania_o_luki():
    d = [date(2024, 1, 1) + timedelta(days=i) for i in (0, 1, 16, 32, 400, 500, 700, 1000, 1300)]
    # 14 dni między lukami łączy, 15 dzieli, a powyżej limitu zostają podziały w największych odstępach
    assert sync.zapytania_o_luki(d[:4]) == [(d[0], d[2]), (d[3], d[3])]
    assert sync.zapytania_o_luki(d) == [(d[0], d[3]), (d[4], d[5]), (d[6], d[6]), (d[7], d[7]), (d[8], d[8])]
    assert sync.zapytania_o_luki(d[:1]) == [(d[0], d[0])]


@pytest.mark.parametrize("status,pytane,zostaje", [
    (500, ["2025-01-05", "2026-01-05", "2027-01-05"], {"2026-01-05"}),
    (429, ["2025-01-05", "2026-01-05"], {"2026-01-05", "2027-01-05"}),  # limit: dalej nie pytamy
])
def test_pogoda_blad_jednej_luki(swiat, status, pytane, zostaje):
    luki = [date(r, 1, 5) for r in (2025, 2026, 2027)]
    pogoda_od(swiat, date(2025, 1, 1), set(luki))
    dostawca, starty = swiat.meteo, []

    def awaria(r):
        starty.append(r.url.params["start_date"])
        return httpx.Response(status, json={}) if starty[-1] == "2026-01-05" else dostawca(r)

    swiat.meteo = awaria
    kod, out = swiat.uruchom("--zrodlo", "pogoda")
    assert kod == 1 and starty[1:] == pytane and f"HTTP {status}" in out
    assert {str(d) for d in luki} - set(swiat.baza.tabele["pogoda_dzienna"]) == zostaje


@pytest.mark.parametrize("tresc", [
    {"json": {"error": True, "reason": "Daily API request limit exceeded. Please try again tomorrow."}},
    {"text": "<html>Too Many Requests</html>"},
])
def test_pogoda_limit_zapytan_bez_ponawiania(swiat, tresc):
    proby = []

    def limit(r):
        proby.append(r)
        return httpx.Response(429, **tresc)

    swiat.meteo = limit
    kod, out = swiat.uruchom()
    assert kod == 1 and len(proby) == 1 and "WYNIK: BŁĄD W ŹRÓDŁACH: Open-Meteo\n" in out
    assert "Open-Meteo: limit zapytań (HTTP 429), spróbuj później, najdalej jutro" in out
    assert {x for x, _ in swiat.baza.zapisy} == {"licznik_godzinowy", "pompa_dzienna"}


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


def test_readme_kotwice():
    """Odnośniki wewnątrz README prowadzą do istniejących nagłówków."""
    tekst = (sync.DANE.parent / "README.md").read_text(encoding="utf-8")
    kotwice = {re.sub(r"[^\w\- ]", "", n.lower()).replace(" ", "-") for n in re.findall(r"^#+ (.+)$", tekst, re.M)}
    assert not {k for k in re.findall(r"\]\(#([^)]+)\)", tekst)} - kotwice


def test_same_wspolrzedne_w_parametrach(tmp_path):
    """README, „Współrzędne domu”: sekcja z dwoma polami wystarcza i nie dotyka pozostałych."""
    from energia import parametry
    p = tmp_path / "parametry.toml"
    p.write_text("[inwestycja]\nszer_geo = 1.5\ndl_geo = 2.5\n", encoding="utf-8")
    assert parametry.wczytaj(p) == {"inwestycja": [{"szer_geo": D("1.5"), "dl_geo": D("2.5")}]}
