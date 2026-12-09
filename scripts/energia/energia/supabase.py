"""Zapis do Supabase jako zalogowany użytkownik (RLS), bez klucza service role.

Logowanie: email + hasło (GoTrue) → token użytkownika; household_id z public.profiles.
Zapis: PostgREST, schemat `energia` (nagłówki Accept-/Content-Profile), upsert
`Prefer: resolution=merge-duplicates` z `on_conflict` = klucz naturalny.
"""
from __future__ import annotations

import json
from decimal import Decimal

import httpx

SCHEMAT = "energia"
PACZKA = 1000


class BladSupabase(RuntimeError):
    pass


def _domyslny(x):
    if isinstance(x, Decimal):
        return str(x)  # numeric bez utraty precyzji
    raise TypeError(f"nieserializowalne: {type(x).__name__}")


def _json(obj) -> bytes:
    return json.dumps(obj, default=_domyslny, ensure_ascii=False).encode()


def _sprawdz(r: httpx.Response, co: str) -> httpx.Response:
    if r.status_code >= 400:
        # treść błędu z PostgREST/GoTrue — bez nagłówków (token)
        try:
            szczegoly = r.json()
            szczegoly = szczegoly.get("message") or szczegoly.get("msg") or szczegoly.get("error_description") or szczegoly
        except ValueError:
            szczegoly = r.text[:300]
        raise BladSupabase(f"{co}: HTTP {r.status_code}: {szczegoly}")
    return r


class Klient:
    def __init__(self, url: str, anon_key: str, transport: httpx.BaseTransport | None = None):
        self.url = url.rstrip("/")
        self.anon_key = anon_key
        self.http = httpx.Client(base_url=self.url, transport=transport, timeout=60,
                                 headers={"apikey": anon_key})
        self.token: str | None = None
        self.user_id: str | None = None
        self.household_id: str | None = None

    def zaloguj(self, email: str, haslo: str) -> None:
        r = self.http.post("/auth/v1/token", params={"grant_type": "password"},
                           json={"email": email, "password": haslo})
        if r.status_code in (400, 401):
            raise BladSupabase("logowanie do Supabase nieudane — sprawdź email/hasło (`python -m energia setup`)")
        _sprawdz(r, "logowanie")
        dane = r.json()
        self.token = dane["access_token"]
        self.user_id = dane["user"]["id"]
        self.http.headers["Authorization"] = f"Bearer {self.token}"
        r = _sprawdz(self.http.get("/rest/v1/profiles", params={"select": "household_id", "id": f"eq.{self.user_id}"}),
                     "odczyt profilu")
        wiersze = r.json()
        if not wiersze or not wiersze[0].get("household_id"):
            raise BladSupabase("profil użytkownika nie ma przypisanego gospodarstwa (household_id)")
        self.household_id = wiersze[0]["household_id"]

    def _naglowki(self, prefer: str | None = None, zapis: bool = False) -> dict:
        h = {"Accept-Profile": SCHEMAT}
        if zapis:
            h["Content-Profile"] = SCHEMAT
            h["Content-Type"] = "application/json"
        if prefer:
            h["Prefer"] = prefer
        return h

    def policz(self, tabela: str) -> int:
        r = _sprawdz(self.http.get(f"/rest/v1/{tabela}", params={"select": "household_id", "limit": "1"},
                                   headers={**self._naglowki("count=exact"), "Range-Unit": "items", "Range": "0-0"}),
                     f"liczenie {tabela}")
        zakres = r.headers.get("content-range", "")
        try:
            return int(zakres.rsplit("/", 1)[1])
        except (IndexError, ValueError) as e:
            raise BladSupabase(f"liczenie {tabela}: brak Content-Range ({zakres!r})") from e

    def upsert(self, tabela: str, wiersze: list[dict], on_conflict: str, paczka: int = PACZKA) -> int:
        """Idempotentny upsert. Wiersze grupowane po zestawie kluczy — PostgREST
        wymaga jednakowych kluczy w paczce, a brakujące pole nie może nadpisać
        wartości domyślnej NULL-em."""
        grupy: dict[tuple, list[dict]] = {}
        for w in wiersze:
            grupy.setdefault(tuple(sorted(w)), []).append(w)
        n = 0
        for grupa in grupy.values():
            for i in range(0, len(grupa), paczka):
                kawalek = grupa[i:i + paczka]
                _sprawdz(self.http.post(f"/rest/v1/{tabela}", params={"on_conflict": on_conflict}, content=_json(kawalek),
                                        headers=self._naglowki("resolution=merge-duplicates,return=minimal", zapis=True)),
                         f"zapis {tabela}")
                n += len(kawalek)
        return n

    def zapisz_fakture_bez_numeru(self, wiersz: dict) -> str:
        """Faktura bez numeru: szukaj po (typ, data_wystawienia, okres_od, okres_do)
        → PATCH albo POST (decyzja właściciela, opcja A). Częściowy UNIQUE w bazie
        blokuje duplikat. Zwraca 'zaktualizowano' / 'dodano'."""
        filtr = {"select": "id", "household_id": f"eq.{wiersz['household_id']}", "numer": "is.null"}
        for k in ("typ", "data_wystawienia", "okres_od", "okres_do"):
            v = wiersz.get(k)
            filtr[k] = "is.null" if v is None else f"eq.{v}"
        r = _sprawdz(self.http.get("/rest/v1/faktury", params=filtr, headers=self._naglowki()), "szukanie faktury")
        znalezione = r.json()
        if len(znalezione) > 1:
            raise BladSupabase(f"kilka faktur bez numeru o tym samym kluczu: {filtr}")
        if znalezione:
            _sprawdz(self.http.patch("/rest/v1/faktury", params={"id": f"eq.{znalezione[0]['id']}"}, content=_json(wiersz),
                                     headers=self._naglowki("return=minimal", zapis=True)), "aktualizacja faktury")
            return "zaktualizowano"
        _sprawdz(self.http.post("/rest/v1/faktury", content=_json(wiersz),
                                headers=self._naglowki("return=minimal", zapis=True)), "dodanie faktury")
        return "dodano"
