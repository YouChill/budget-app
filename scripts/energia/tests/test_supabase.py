import json
from decimal import Decimal

import httpx
import pytest

from energia.supabase import BladSieci, BladSupabase, Klient

URL = "https://atrapa.supabase.co"


class Atrapa:
    """Udaje GoTrue + PostgREST; zapisuje żądania."""

    def __init__(self, profil=True, login_ok=True):
        self.zadania: list[httpx.Request] = []
        self.profil = profil
        self.login_ok = login_ok

    def __call__(self, r: httpx.Request) -> httpx.Response:
        self.zadania.append(r)
        p = r.url.path
        if p == "/auth/v1/token":
            if not self.login_ok:
                return httpx.Response(400, json={"error_description": "Invalid login credentials"})
            return httpx.Response(200, json={"access_token": "TOKEN", "user": {"id": "uid-1"}})
        if p == "/rest/v1/profiles":
            return httpx.Response(200, json=[{"household_id": "hh-1"}] if self.profil else [])
        if r.method == "GET":
            return httpx.Response(206, json=[], headers={"Content-Range": "0-0/42"})
        if r.method in ("POST", "PATCH"):
            if b"ZLE" in r.content:
                return httpx.Response(409, json={"message": "duplicate key value"})
            return httpx.Response(201)
        return httpx.Response(404)


def klient(atrapa) -> Klient:
    k = Klient(URL, "anon", transport=httpx.MockTransport(atrapa))
    k.zaloguj("a@example.com", "haslo")
    return k


def test_logowanie_i_gospodarstwo():
    a = Atrapa()
    k = klient(a)
    assert k.household_id == "hh-1" and k.user_id == "uid-1"
    login = a.zadania[0]
    assert login.url.params["grant_type"] == "password" and login.headers["apikey"] == "anon"
    assert json.loads(login.content) == {"email": "a@example.com", "password": "haslo"}
    prof = a.zadania[1]
    assert prof.headers["authorization"] == "Bearer TOKEN" and prof.url.params["id"] == "eq.uid-1"


def test_zle_haslo_i_brak_gospodarstwa():
    with pytest.raises(BladSupabase, match="logowanie do Supabase nieudane"):
        klient(Atrapa(login_ok=False))
    with pytest.raises(BladSupabase, match="gospodarstwa"):
        klient(Atrapa(profil=False))


@pytest.mark.parametrize("tresc", [{}, {"access_token": "T"}, []])
def test_logowanie_200_bez_tokenu(tresc):
    k = Klient(URL, "anon", transport=httpx.MockTransport(lambda r: httpx.Response(200, json=tresc)))
    with pytest.raises(BladSupabase, match="bez tokenu"):
        k.zaloguj("a@example.com", "haslo")


def test_upsert_paczki_i_naglowki():
    a = Atrapa()
    k = klient(a)
    wiersze = [{"household_id": "hh-1", "od": f"t{i}", "pobor_kwh": Decimal("0.125"), "x": None} for i in range(5)]
    wiersze.append({"household_id": "hh-1", "od": "inne-klucze"})  # osobna grupa
    assert k.upsert("licznik_godzinowy", wiersze, "household_id,od", paczka=2) == 6
    posty = [r for r in a.zadania if r.method == "POST" and r.url.path.startswith("/rest")]
    assert len(posty) == 4  # 2+2+1 i osobno wiersz o innych kluczach
    r = posty[0]
    assert r.url.path == "/rest/v1/licznik_godzinowy" and r.url.params["on_conflict"] == "household_id,od"
    assert r.headers["content-profile"] == "energia" and r.headers["accept-profile"] == "energia"
    assert r.headers["prefer"] == "resolution=merge-duplicates,return=minimal"
    body = json.loads(r.content)
    assert body[0] == {"household_id": "hh-1", "od": "t0", "pobor_kwh": "0.125", "x": None}  # Decimal bez utraty precyzji
    assert all(len({tuple(sorted(w)) for w in json.loads(p.content)}) == 1 for p in posty)


def test_upsert_postep_po_kazdej_paczce():
    kroki = []
    klient(Atrapa()).upsert("t", [{"od": i} for i in range(5)], "od", paczka=2, postep=lambda *x: kroki.append(x))
    assert kroki == [("t", 2, 5), ("t", 4, 5), ("t", 5, 5)]


@pytest.mark.parametrize("wyjatek,tekst", [(httpx.ReadTimeout, "nie odpowiedział na czas"),
                                           (httpx.ConnectError, "brak połączenia")])
def test_blad_sieci_na_kazdym_zadaniu(wyjatek, tekst):
    k = klient(Atrapa())

    def pada(r):
        raise wyjatek("x", request=r)
    k.http = httpx.Client(base_url=URL, transport=httpx.MockTransport(pada))
    for f in (lambda: k.zaloguj("a", "b"), lambda: k.policz("t"), lambda: k.upsert("t", [{"od": 1}], "od"),
              lambda: k.dodaj("t", [{"od": 1}], "od"),
              lambda: k.popraw("t", "1", {"x": 1})):
        with pytest.raises(BladSieci, match=tekst):
            f()


def test_odpowiedz_nie_json():
    k = Klient(URL, "anon", transport=httpx.MockTransport(lambda r: httpx.Response(200, text="<html>Wi-Fi</html>")))
    with pytest.raises(BladSupabase, match="to nie JSON"):
        k.zaloguj("a", "b")


def test_policz():
    a = Atrapa()
    assert klient(a).policz("licznik_godzinowy") == 42
    r = a.zadania[-1]
    assert r.headers["prefer"] == "count=exact" and r.headers["accept-profile"] == "energia"


def test_blad_zapisu_z_komunikatem_bez_tokenu():
    k = klient(Atrapa())
    with pytest.raises(BladSupabase) as e:
        k.upsert("taryfy", [{"household_id": "hh-1", "taryfa": "ZLE"}], "household_id,od")
    assert "duplicate key value" in str(e.value) and "TOKEN" not in str(e.value)


@pytest.mark.parametrize("kod,on_conflict", [("23503", None), ("23505", "household_id,od")])
def test_dodaj_inny_konflikt_to_blad(kod, on_conflict):
    """Pomijany jest tylko duplikat (23505) faktury bez numeru."""
    k = klient(Atrapa())
    k.http = httpx.Client(base_url=URL, transport=httpx.MockTransport(
        lambda r: httpx.Response(409, json={"code": kod, "message": "konflikt"})))
    with pytest.raises(BladSupabase, match="HTTP 409: konflikt"):
        k.dodaj("faktury", [{"typ": "nota"}], on_conflict)
