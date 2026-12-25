"""Zapis do Supabase jako zalogowany użytkownik (RLS), bez klucza service role.

Logowanie: email + hasło (GoTrue) → token użytkownika; household_id z public.profiles.
Zapis: PostgREST, schemat `energia` (nagłówki Accept-/Content-Profile), upsert
`Prefer: resolution=merge-duplicates` z `on_conflict` = klucz naturalny.
"""
from __future__ import annotations

import json
from collections.abc import Callable
from decimal import Decimal

import httpx

SCHEMAT = "energia"
PACZKA = 1000


class BladSupabase(RuntimeError):
    pass


class BladSieci(BladSupabase):
    """Brak połączenia, timeout, błędny adres — odpowiedź nie dotarła."""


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

    def _wyslij(self, metoda: str, sciezka: str, co: str, **kw) -> httpx.Response:
        try:
            return self.http.request(metoda, sciezka, **kw)
        except httpx.TimeoutException as e:
            raise BladSieci(f"{co}: serwer nie odpowiedział na czas ({type(e).__name__})") from e
        except (httpx.HTTPError, httpx.InvalidURL) as e:
            raise BladSieci(f"{co}: brak połączenia z Supabase ({type(e).__name__}: {e})") from e

    @staticmethod
    def _tresc(r: httpx.Response, co: str):
        try:
            return r.json()
        except ValueError as e:
            raise BladSupabase(f"{co}: odpowiedź to nie JSON — sprawdź adres Supabase i sieć (np. strona logowania Wi-Fi)") from e

    def zaloguj(self, email: str, haslo: str) -> None:
        r = self._wyslij("POST", "/auth/v1/token", "logowanie", params={"grant_type": "password"},
                         json={"email": email, "password": haslo})
        if r.status_code in (400, 401):
            raise BladSupabase("logowanie do Supabase nieudane — sprawdź email/hasło (`python -m energia setup`)")
        _sprawdz(r, "logowanie")
        dane = self._tresc(r, "logowanie")
        try:
            self.token, self.user_id = dane["access_token"], dane["user"]["id"]
        except (KeyError, TypeError) as e:
            raise BladSupabase("logowanie: odpowiedź bez tokenu użytkownika — sprawdź adres Supabase w .env") from e
        self.http.headers["Authorization"] = f"Bearer {self.token}"
        r = _sprawdz(self._wyslij("GET", "/rest/v1/profiles", "odczyt profilu",
                                  params={"select": "household_id", "id": f"eq.{self.user_id}"}), "odczyt profilu")
        wiersze = self._tresc(r, "odczyt profilu")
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

    def pobierz(self, tabela: str, kolumny: str, filtry: list[tuple[str, str]] | None = None,
                sortuj: str | None = None, limit: int | None = None) -> list[dict]:
        """Wiersze jako słowniki (liczby jako Decimal). Bez `limit` — wszystkie strony:
        PostgREST obcina odpowiedź do max_rows, więc czytamy aż do pustej strony."""
        wynik: list[dict] = []
        while True:
            parametry = [("select", kolumny), *(filtry or []), ("limit", str(limit or PACZKA)), ("offset", str(len(wynik)))]
            if sortuj:
                parametry.append(("order", sortuj))
            r = _sprawdz(self._wyslij("GET", f"/rest/v1/{tabela}", f"odczyt {tabela}", params=parametry,
                                      headers=self._naglowki()), f"odczyt {tabela}")
            try:
                strona = json.loads(r.text, parse_float=Decimal)
            except ValueError as e:
                raise BladSupabase(f"odczyt {tabela}: odpowiedź to nie JSON") from e
            wynik += strona
            if limit or not strona:
                return wynik

    def policz(self, tabela: str) -> int:
        r = _sprawdz(self._wyslij("GET", f"/rest/v1/{tabela}", f"liczenie {tabela}",
                                   params={"select": "household_id", "limit": "1"},
                                   headers={**self._naglowki("count=exact"), "Range-Unit": "items", "Range": "0-0"}),
                     f"liczenie {tabela}")
        zakres = r.headers.get("content-range", "")
        try:
            return int(zakres.rsplit("/", 1)[1])
        except (IndexError, ValueError) as e:
            raise BladSupabase(f"liczenie {tabela}: brak Content-Range ({zakres!r})") from e

    def upsert(self, tabela: str, wiersze: list[dict], on_conflict: str, paczka: int = PACZKA,
               postep: Callable[[str, int, int], None] | None = None) -> int:
        """Idempotentny upsert. Wiersze grupowane po zestawie kluczy — PostgREST
        wymaga jednakowych kluczy w paczce, a brakujące pole nie może nadpisać
        wartości domyślnej NULL-em. `postep(tabela, zapisane, wszystkie)` — po każdej paczce."""
        grupy: dict[tuple, list[dict]] = {}
        for w in wiersze:
            grupy.setdefault(tuple(sorted(w)), []).append(w)
        n = 0
        for grupa in grupy.values():
            for i in range(0, len(grupa), paczka):
                kawalek = grupa[i:i + paczka]
                _sprawdz(self._wyslij("POST", f"/rest/v1/{tabela}", f"zapis {tabela}",
                                      params={"on_conflict": on_conflict}, content=_json(kawalek),
                                      headers=self._naglowki("resolution=merge-duplicates,return=minimal", zapis=True)),
                         f"zapis {tabela}")
                n += len(kawalek)
                if postep:
                    postep(tabela, n, len(wiersze))
        return n

    def zapisz_fakture_bez_numeru(self, wiersz: dict) -> str:
        """Faktura bez numeru: szukaj po (typ, data_wystawienia, okres_od, okres_do)
        → PATCH albo POST (decyzja właściciela, opcja A). Częściowy UNIQUE w bazie
        blokuje duplikat. Zwraca 'zaktualizowano' / 'dodano'."""
        filtr = {"select": "id", "household_id": f"eq.{wiersz['household_id']}", "numer": "is.null"}
        for k in ("typ", "data_wystawienia", "okres_od", "okres_do"):
            v = wiersz.get(k)
            filtr[k] = "is.null" if v is None else f"eq.{v}"
        r = _sprawdz(self._wyslij("GET", "/rest/v1/faktury", "szukanie faktury", params=filtr,
                                  headers=self._naglowki()), "szukanie faktury")
        znalezione = self._tresc(r, "szukanie faktury")
        if len(znalezione) > 1:
            raise BladSupabase(f"kilka faktur bez numeru o tym samym kluczu: {filtr}")
        if znalezione:
            _sprawdz(self._wyslij("PATCH", "/rest/v1/faktury", "aktualizacja faktury",
                                  params={"id": f"eq.{znalezione[0]['id']}"}, content=_json(wiersz),
                                  headers=self._naglowki("return=minimal", zapis=True)), "aktualizacja faktury")
            return "zaktualizowano"
        _sprawdz(self._wyslij("POST", "/rest/v1/faktury", "dodanie faktury", content=_json(wiersz),
                              headers=self._naglowki("return=minimal", zapis=True)), "dodanie faktury")
        return "dodano"
