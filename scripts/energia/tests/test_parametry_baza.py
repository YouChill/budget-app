"""Import parametrów a zmiany z aplikacji (#228). Dane syntetyczne.

Te same scenariusze idą na atrapie PostgREST w pamięci (zawsze) i na prawdziwym PostgREST
z lokalnym PostgreSQL po migracjach (gdy ustawiono TEST_POSTGREST_URL i TEST_POSTGREST_JWT;
użytkownik i gospodarstwo z migration/tests/014_seed.sql). Nie podawać adresu produkcji:
testy kasują zawartość tabel."""
import json
import os
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from urllib.parse import urlparse

import httpx
import pytest

import import_historii
from energia import konfiguracja, supabase
from energia.plan_parametrow import EDYTOWANE_W_APLIKACJI

HH = "11111111-1111-1111-1111-111111111111"
UNIKALNE = {"taryfy": ("od",), "zmiany_ustawien": ("od", "kategoria"), "faktury": ("numer",)}
BEZ_NUMERU = ("typ", "data_wystawienia", "okres_od", "okres_do")


class Pamiec:
    """PostgREST w pamięci z ograniczeniami z migracji: UNIQUE, częściowy UNIQUE faktur, EXCLUDE taryf."""

    def __init__(self):
        self.t = {t: [] for t in EDYTOWANE_W_APLIKACJI}

    def _konflikt(self, tabela, w, inne):
        def ten_sam(x, pola):
            return all(x.get(k) == w.get(k) for k in pola)
        klucz = UNIKALNE[tabela]
        if any(ten_sam(x, klucz) for x in inne) and all(w.get(k) is not None for k in klucz):
            return ",".join(("household_id", *klucz)), "23505"
        if tabela == "faktury" and not w.get("numer") and any(not x.get("numer") and ten_sam(x, BEZ_NUMERU) for x in inne):
            return None, "23505"
        if tabela == "taryfy" and any(w["od"] <= (x.get("do") or "9") and x["od"] <= (w.get("do") or "9") for x in inne):
            return None, "23P01"
        return None

    def __call__(self, r: httpx.Request) -> httpx.Response:
        tabela, q = r.url.path.rsplit("/", 1)[1], r.url.params
        if tabela not in self.t:
            return httpx.Response(200, json=[], headers={"content-range": "*/0"})
        wiersze = self.t[tabela]
        if r.method == "GET":
            od = int(q.get("offset", 0))
            return httpx.Response(200, json=wiersze[od:], headers={"content-range": f"0-0/{len(wiersze)}"})
        if r.method == "DELETE":
            wiersze.clear()
            return httpx.Response(204)
        if r.method == "PATCH":
            cel = [w for w in wiersze if f"eq.{w['id']}" == q["id"]]
            for w in cel:
                w.update(self._typy(json.loads(r.content)))
            return httpx.Response(200, json=[{"id": w["id"]} for w in cel])
        nowe = []
        for w in json.loads(r.content):
            w = self._typy({"id": str(uuid.uuid4()), **w})
            k = self._konflikt(tabela, w, wiersze + nowe)
            if k and k[0] and k[0] == q.get("on_conflict") and "ignore-duplicates" in r.headers["prefer"]:
                continue
            if k:
                return httpx.Response(409 if k[1] == "23505" else 400, json={"code": k[1], "message": "konflikt"})
            nowe.append(w)
        wiersze += nowe
        return httpx.Response(201, json=[{"id": w["id"]} for w in nowe])

    @staticmethod
    def _typy(w):
        """Jak w bazie: numeric zaokrąglone do skali kolumny (liczba, nie tekst), timestamptz w UTC."""
        skale = {"cena_kwh_brutto": 4, "kwota_brutto": 2}
        return {k: round(float(v), skale[k]) if k in skale else
                datetime.fromisoformat(v).astimezone(timezone.utc).isoformat() if k == "od" and "T" in v else v
                for k, v in w.items()}


def _postgrest(r: httpx.Request) -> httpx.Response:
    baza = os.environ["TEST_POSTGREST_URL"]
    assert urlparse(baza).hostname in ("localhost", "127.0.0.1"), "tylko lokalna baza"
    naglowki = {k: v for k, v in r.headers.items() if k not in ("host", "authorization", "content-length")}
    return httpx.request(r.method, baza + r.url.raw_path.decode().removeprefix("/rest/v1"), content=r.content,
                         headers={**naglowki, "Authorization": f"Bearer {os.environ['TEST_POSTGREST_JWT']}"})


class Srodowisko:
    def __init__(self, serwer, tmp_path, capsys):
        self.serwer, self.capsys = serwer, capsys
        self.plik = tmp_path / "p.toml"
        self.przed_zapisem = None  # zmiana w bazie między odczytem importu a jego pierwszym zapisem
        self.zapisy = 0

    def transport(self, r):
        if r.url.path == "/auth/v1/token":
            return httpx.Response(200, json={"access_token": "T", "user": {"id": "aaaaaaaa-0000-0000-0000-00000000000a"}})
        if r.url.path == "/rest/v1/profiles":
            return httpx.Response(200, json=[{"household_id": HH}])
        if r.method != "GET":
            self.zapisy += 1
            if self.przed_zapisem:
                zmiana, self.przed_zapisem = self.przed_zapisem, None
                zmiana()
        return self.serwer(r)

    def _zadanie(self, metoda, tabela, **kw):
        r = self.serwer(httpx.Request(metoda, f"http://x/rest/v1/{tabela}", headers={
            "accept-profile": "energia", "content-profile": "energia", "prefer": "return=representation"}, **kw))
        assert r.status_code < 300, r.text
        return r

    def wstaw(self, tabela, **w):
        return self._zadanie("POST", tabela, json=[{"household_id": HH, **w}])

    def baza(self, tabela, *kolumny):
        wiersze = json.loads(self._zadanie("GET", tabela).text, parse_float=Decimal)
        return sorted(tuple(w.get(k) for k in kolumny) for w in wiersze)

    def wyczysc(self):
        for t in EDYTOWANE_W_APLIKACJI:
            self._zadanie("DELETE", t, params={"household_id": f"eq.{HH}"})

    def importuj(self, toml, *argi, kod=0):
        self.plik.write_text(toml, encoding="utf-8")
        self.zapisy = 0
        wynik = import_historii.main(["--parametry", str(self.plik), *argi])
        io = self.capsys.readouterr()
        assert wynik == kod, io
        return io.out + io.err


@pytest.fixture(params=["pamiec", "postgrest"])
def sr(request, tmp_path, monkeypatch, capsys):
    if request.param == "postgrest" and not os.environ.get("TEST_POSTGREST_URL"):
        pytest.skip("brak TEST_POSTGREST_URL")
    s = Srodowisko(Pamiec() if request.param == "pamiec" else _postgrest, tmp_path, capsys)
    klient = supabase.Klient
    monkeypatch.setattr(supabase, "Klient", lambda *a: klient(*a, transport=httpx.MockTransport(s.transport)))
    monkeypatch.setattr(konfiguracja, "adres_i_klucz", lambda: ("https://x", "k"))
    monkeypatch.setattr(konfiguracja, "dane_logowania", lambda: ("a", "b"))
    s.wyczysc()
    yield s
    s.wyczysc()


PLIK = """
[[taryfy]]
od = 2030-01-01
do = 2030-12-31
taryfa = "G11"
cena_kwh_brutto = 1.5
[[taryfy]]
od = 2031-01-01
taryfa = "G11"
cena_kwh_brutto = 2.123456
[[faktury]]
numer = "TEST/1"
data_wystawienia = 2030-02-01
kwota_brutto = 10.00
typ = "rozliczeniowa"
[[faktury]]
data_wystawienia = 2030-03-01
okres_od = 2030-02-01
kwota_brutto = -1.00
typ = "nota"
[[zmiany_ustawien]]
od = 2030-01-10T12:00:00
kategoria = "cwu"
opis = "test"
parametry = { temp = 48.5, tryb = "eko" }
"""


def test_pusta_baza_i_powtorny_import(sr):
    out = sr.importuj(PLIK)
    assert "UWAGA: w tabeli są już wpisy" not in out
    assert sr.baza("taryfy", "od", "do", "cena_kwh_brutto")[0] == ("2030-01-01", "2030-12-31", Decimal("1.5"))
    assert len(sr.baza("faktury", "id")) == 2 and len(sr.baza("zmiany_ustawien", "id")) == 1
    przed = {t: sr.baza(t, "id") for t in EDYTOWANE_W_APLIKACJI}
    for argi in ([], ["--nadpisz-parametry"]):  # zaokrąglenie ceny, strefa i jsonb nie są różnicą
        out = sr.importuj(PLIK, *argi)
        assert sr.zapisy == 0 and "POMINIĘTO" not in out, out
        assert "taryfy: w bazie 2, do dodania 0, do nadpisania 0, pominięte 0, bez zmian 2" in out
    assert przed == {t: sr.baza(t, "id") for t in EDYTOWANE_W_APLIKACJI}


def zmieniona_baza(sr):
    sr.wstaw("taryfy", od="2030-01-01", do="2030-12-31", taryfa="G12", cena_kwh_brutto=9)
    sr.wstaw("faktury", numer="TEST/1", data_wystawienia="2030-02-01", kwota_brutto=99, typ="rozliczeniowa", uwagi="z aplikacji")
    sr.wstaw("faktury", data_wystawienia="2030-03-01", okres_od="2030-02-01", kwota_brutto=-9, typ="nota")
    sr.wstaw("zmiany_ustawien", od="2030-01-10T11:00:00Z", kategoria="cwu", opis="z aplikacji", wynik="ok")


def stan(sr):
    return (sr.baza("taryfy", "od", "taryfa", "cena_kwh_brutto"), sr.baza("faktury", "data_wystawienia", "kwota_brutto", "uwagi"),
            sr.baza("zmiany_ustawien", "opis", "wynik"))


def test_istniejace_bez_zmian_nowe_dodane(sr):
    zmieniona_baza(sr)
    przed = stan(sr)
    podglad = sr.importuj(PLIK, "--dry-run")
    assert sr.zapisy == 0 and stan(sr) == przed
    out = sr.importuj(PLIK)
    for tekst in (podglad, out.split("══ Zapis ══")[0]):  # wymienione przed zapisem
        assert "taryfy: w bazie 1, do dodania 1, do nadpisania 0, pominięte 1, bez zmian 0" in tekst
        assert "UWAGA: w tabeli są już wpisy" in tekst and "DODANIE: od 2031-01-01" in tekst
        assert "w bazie jest inaczej: od 2030-01-01 — pola: cena_kwh_brutto, taryfa" in tekst
        assert "numer TEST/1 — pola: kwota_brutto, uwagi (brak w pliku)" in tekst
        assert "bez numeru: typ nota, data_wystawienia 2030-03-01, okres_od 2030-02-01 — pola: kwota_brutto" in tekst
        assert "kategoria cwu — pola: opis, parametry, wynik (brak w pliku)" in tekst
        assert "--nadpisz-parametry" in tekst
    po = stan(sr)
    assert po[0] == [*przed[0], ("2031-01-01", "G11", Decimal("2.1235"))] and po[1:] == przed[1:]


def test_przelacznik_nadpisuje(sr):
    zmieniona_baza(sr)
    przed = stan(sr)
    podglad = sr.importuj(PLIK, "--nadpisz-parametry", "--dry-run")
    assert sr.zapisy == 0 and stan(sr) == przed
    assert "NADPISANIE: numer TEST/1 — pola: kwota_brutto; bez zmian zostaje: uwagi (brak w pliku)" in podglad
    sr.importuj(PLIK, "--nadpisz-parametry")
    assert stan(sr) == ([("2030-01-01", "G11", Decimal("1.5")), ("2031-01-01", "G11", Decimal("2.1235"))],
                        [("2030-02-01", 10, "z aplikacji"), ("2030-03-01", -1, None)], [("test", "ok")])
    sr.importuj(PLIK, "--nadpisz-parametry")
    assert sr.zapisy == 0


@pytest.mark.parametrize("argi,okres", [([], "2030-01-01 – 2031-01-31"),
                                        (["--nadpisz-parametry"], "2031-02-01 – nadal")])
def test_taryfa_ze_zmieniona_data_pominieta(sr, argi, okres):
    """W aplikacji początek drugiej taryfy przesunięto z 1.01 na 1.02."""
    sr.wstaw("taryfy", od="2030-01-01", do="2031-01-31", taryfa="G11", cena_kwh_brutto=1.5)
    sr.wstaw("taryfy", od="2031-02-01", taryfa="G11", cena_kwh_brutto=2)
    out = sr.importuj(PLIK, *argi)
    assert f"POMINIĘTO, okres nachodzi na taryfę {okres}: od 2031-01-01" in out
    assert [w[0] for w in sr.baza("taryfy", "od")] == ["2030-01-01", "2031-02-01"]


def test_nadpisanie_nie_wydluza_taryfy_na_nastepna(sr):
    sr.wstaw("taryfy", od="2030-01-01", do="2030-06-30", taryfa="G11", cena_kwh_brutto=1.5)
    sr.wstaw("taryfy", od="2030-07-01", do="2030-12-31", taryfa="G12", cena_kwh_brutto=3)
    out = sr.importuj(PLIK, "--nadpisz-parametry")
    assert "okres nachodzi na taryfę 2030-07-01 – 2030-12-31: od 2030-01-01" in out
    assert sr.baza("taryfy", "od", "do") == [("2030-01-01", "2030-06-30"), ("2030-07-01", "2030-12-31"), ("2031-01-01", None)]


def test_wiersze_dodane_w_trakcie_importu_zostaja(sr):
    sr.przed_zapisem = lambda: zmieniona_baza(sr)
    out = sr.importuj(PLIK)
    assert "taryfy: dodano 1, nadpisano 0" in out and "faktury: dodano 0, nadpisano 0" in out
    assert "2 wiersz(y) pojawiło się w bazie w trakcie importu" in out
    assert stan(sr) == ([("2030-01-01", "G12", 9), ("2031-01-01", "G11", Decimal("2.1235"))],
                        [("2030-02-01", 99, "z aplikacji"), ("2030-03-01", -9, None)], [("z aplikacji", "ok")])


def test_nachodzaca_taryfa_dodana_w_trakcie_importu(sr):
    """Baza odrzuca zapis (EXCLUDE), nic nie jest nadpisane; ponowny import pomija taryfę z uwagą."""
    sr.przed_zapisem = lambda: sr.wstaw("taryfy", od="2029-12-01", do="2030-01-31", taryfa="G12", cena_kwh_brutto=9)
    out = sr.importuj(PLIK, kod=3)
    assert "BŁĄD SUPABASE: dodanie taryfy: HTTP 400" in out
    assert ("2029-12-01", "G12") in sr.baza("taryfy", "od", "taryfa")
    assert "okres nachodzi na taryfę 2029-12-01 – 2030-01-31: od 2030-01-01" in sr.importuj(PLIK)


def test_dry_run_blad_supabase(sr, monkeypatch):
    monkeypatch.setattr(sr, "serwer", lambda r: httpx.Response(500, json={"message": "awaria"}))
    out = sr.importuj(PLIK, "--dry-run", kod=3)
    assert "BŁĄD SUPABASE" in out and "WYNIK: BŁĄD" in out
    monkeypatch.undo()
