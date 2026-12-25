"""Zapis do Supabase jako zalogowany użytkownik (RLS), bez klucza service role.

Logowanie: email + hasło (GoTrue) → token użytkownika; household_id z public.profiles.
Zapis: PostgREST, schemat `energia` (nagłówki Accept-/Content-Profile), upsert
`Prefer: resolution=merge-duplicates` z `on_conflict` = klucz naturalny. Tabele
edytowane w aplikacji (#228): `dodaj` (tylko brakujące) i `popraw` (jeden wiersz).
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

    @staticmethod
    def _grupy(wiersze: list[dict]) -> list[list[dict]]:
        grupy: dict[tuple, list[dict]] = {}
        for w in wiersze:
            grupy.setdefault(tuple(sorted(w)), []).append(w)
        return list(grupy.values())

    def upsert(self, tabela: str, wiersze: list[dict], on_conflict: str, paczka: int = PACZKA,
               postep: Callable[[str, int, int], None] | None = None) -> int:
        """Idempotentny upsert. Wiersze grupowane po zestawie kluczy — PostgREST
        wymaga jednakowych kluczy w paczce, a brakujące pole nie może nadpisać
        wartości domyślnej NULL-em. `postep(tabela, zapisane, wszystkie)` — po każdej paczce."""
        n = 0
        for grupa in self._grupy(wiersze):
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

    def dodaj(self, tabela: str, wiersze: list[dict], on_conflict: str | None,
              postep: Callable[[int], None] | None = None) -> int:
        """Wstawia tylko brakujące wiersze i zwraca liczbę dodanych. Wiersz, który pojawił się
        w bazie po odczycie, zostaje nietknięty: ON CONFLICT DO NOTHING. `on_conflict=None` —
        faktury bez numeru: PostgREST nie trafi w ich częściowy UNIQUE, więc wstawiamy
        po jednej, a duplikat (23505) pomijamy. `postep(dodane)` — po każdym żądaniu."""
        parametry, prefer = {"select": "id"}, "return=representation"
        if on_conflict:
            parametry["on_conflict"] = on_conflict
            prefer = f"resolution=ignore-duplicates,{prefer}"
        n = 0
        for grupa in self._grupy(wiersze) if on_conflict else [[w] for w in wiersze]:
            r = self._wyslij("POST", f"/rest/v1/{tabela}", f"dodanie {tabela}", params=parametry,
                             content=_json(grupa), headers=self._naglowki(prefer, zapis=True))
            if not on_conflict and r.status_code == 409 and self._tresc(r, f"dodanie {tabela}").get("code") == "23505":
                continue
            n += len(self._tresc(_sprawdz(r, f"dodanie {tabela}"), f"dodanie {tabela}"))
            if postep:
                postep(n)
        return n

    def popraw(self, tabela: str, id_: str, pola: dict) -> bool:
        """Zmienia podane pola jednego wiersza. False = wiersza już nie ma."""
        r = self._wyslij("PATCH", f"/rest/v1/{tabela}", f"nadpisanie {tabela}",
                         params={"id": f"eq.{id_}", "select": "id"}, content=_json(pola),
                         headers=self._naglowki("return=representation", zapis=True))
        return bool(self._tresc(_sprawdz(r, f"nadpisanie {tabela}"), f"nadpisanie {tabela}"))
