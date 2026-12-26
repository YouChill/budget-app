"""Atrapy usług do testów synchronizacji (#167): PostgREST w pamięci, eLicznik, Panasonic.
Wszystkie dane syntetyczne; żaden test nie łączy się z siecią."""
import json
import re
from datetime import date, datetime, timedelta
from decimal import Decimal

import httpx
import requests

KLUCZE = {"licznik_godzinowy": "od", "pompa_dzienna": "data", "pogoda_dzienna": "data", "inwestycja": "household_id"}


class Baza:
    """GoTrue + PostgREST: filtry gte/lt/lte/not.is.null, order, limit/offset (z max_rows), upsert."""

    def __init__(self, max_rows=1000):
        self.tabele = {t: {} for t in KLUCZE}
        self.max_rows = max_rows
        self.zapisy: list[tuple[str, int]] = []
        self.zepsute: set[str] = set()  # tabele, których zapis kończy się błędem
        self.login_ok = True
        self.przerwij_po: int | None = None  # po tylu udanych paczkach zapisu: Ctrl+C

    def wstaw(self, tabela, *wiersze):
        for w in wiersze:
            stary = self.tabele[tabela].get(w[KLUCZE[tabela]], {})
            self.tabele[tabela][w[KLUCZE[tabela]]] = {**stary, **w}

    def __call__(self, r: httpx.Request) -> httpx.Response:
        p = r.url.path
        if p == "/auth/v1/token":
            return httpx.Response(200, json={"access_token": "TOKEN-SUPABASE", "user": {"id": "u"}}) if self.login_ok \
                else httpx.Response(400, json={})
        if p == "/rest/v1/profiles":
            return httpx.Response(200, json=[{"household_id": "hh-1"}])
        assert r.headers["accept-profile"] == "energia"
        tabela = p.rsplit("/", 1)[1]
        if r.method == "POST":
            if tabela in self.zepsute:
                return httpx.Response(400, json={"message": "naruszony CHECK"})
            assert r.url.params["on_conflict"] == f"household_id,{KLUCZE[tabela]}"
            if self.przerwij_po is not None and len(self.zapisy) >= self.przerwij_po:
                raise KeyboardInterrupt
            wiersze = json.loads(r.content, parse_float=Decimal)
            self.zapisy.append((tabela, len(wiersze)))
            self.wstaw(tabela, *wiersze)
            return httpx.Response(201)
        wiersze = list(self.tabele[tabela].values())
        limit, offset, kolumny = self.max_rows, 0, []
        for k, v in r.url.params.multi_items():
            if k == "select":
                kolumny = v.split(",")
            elif k == "limit":
                limit = min(int(v), self.max_rows)
            elif k == "offset":
                offset = int(v)
            elif k == "order":
                pole = v.split(".")[0]
                wiersze.sort(key=lambda w: w[pole], reverse=v.endswith(".desc"))
            else:
                wiersze = [w for w in wiersze if self._pasuje(w.get(k), v)]
        strona = [{k: w.get(k) for k in kolumny} for w in wiersze[offset:offset + limit]]
        return httpx.Response(200, text=json.dumps(strona, default=float))

    @staticmethod
    def _pasuje(x, warunek):
        if warunek == "not.is.null":
            return x is not None
        if warunek == "is.true":
            return x is True
        op, v = warunek.split(".", 1)
        x, v = (datetime.fromisoformat(x), datetime.fromisoformat(v))
        return {"gte": x >= v, "lt": x < v, "lte": x <= v}[op]


def csv_elicznika(wartosci: dict[tuple[date, str], list], status="licznik") -> bytes:
    """Surowy eksport: {(dzień, rodzaj): [wartość, …]} — kolejne godziny doby 24 h."""
    linie = ["Data; Strefa; Wartość ;Rodzaj;Status;"]
    for (d, rodzaj), ws in wartosci.items():
        linie += [f"{d} {h}:00; T1;{str(w).replace('.', ',')};{rodzaj} [kWh]; {status}; " for h, w in enumerate(ws, 1)]
    return ("\n".join(linie) + "\n").encode()


RODZAJE = ("pobór", "oddanie", "pobrana po zbilansowaniu", "oddana po zbilansowaniu")


def doba(d: date, pobor="1.000", oddanie="0.200", bil="0.800", obil="0.000") -> dict:
    return {(d, r): [w] * 24 for r, w in zip(RODZAJE, (pobor, oddanie, bil, obil))}


LOGOWANIE = b'<html><form id="kc-form-login" class="x" action="https://logowanie.tauron-dystrybucja.pl/akcja?session_code=SEKRETNY-KOD&amp;a=1"></form></html>'


class Tauron:
    """Adapter requests: strona Keycloak, logowanie i eksport CSV."""

    def __init__(self, dane=None, haslo="haslo-tauron"):
        self.dane = dane or {}           # (dzień, rodzaj) → wartości
        self.statusy: dict[date, str] = {}
        self.haslo = haslo
        self.zapytania: list[tuple[date, date]] = []
        self.logowania = 0
        self.timeouty = []
        self.odpowiedz = None            # (status, typ, treść) zamiast CSV
        self.od_okna = 0                 # od którego zapytania oddawać `odpowiedz`
        self.zalogowany = False

    def __call__(self, adapter, req, timeout=None, **kw):
        self.timeouty.append(timeout)
        r = requests.Response()
        r.request, r.url, r.status_code = req, req.url, 200
        r.headers["content-type"] = "text/html; charset=utf-8"
        r._content = b"<html>panel</html>"
        if req.method == "GET" and "/login" in req.url:
            r._content = LOGOWANIE
        elif req.method == "POST":
            self.logowania += 1
            self.zalogowany = self.haslo in req.body
            if not self.zalogowany:
                r._content = LOGOWANIE
        elif "/energia/do/dane" in req.url:
            if not self.zalogowany:
                r._content = LOGOWANIE
                return r
            q = dict(re.findall(r"form%5B(from|to)%5D=([\d.]+)", req.url))
            od, do = (datetime.strptime(q[k], "%d.%m.%Y").date() for k in ("from", "to"))
            self.zapytania.append((od, do))
            if self.odpowiedz and len(self.zapytania) > self.od_okna:
                r.status_code, r.headers["content-type"], r._content = self.odpowiedz
                return r
            tresc = b""
            for status in ["licznik", *sorted(set(self.statusy.values()) - {"licznik"})]:
                czesc = csv_elicznika({k: v for k, v in self.dane.items() if od <= k[0] <= do
                                       and self.statusy.get(k[0], "licznik") == status}, status)
                tresc += czesc if not tresc else czesc.split(b"\n", 1)[1]
            r.headers["content-type"] = "text/csv"
            r._content = tresc
        else:
            raise AssertionError(f"nieznane żądanie {req.method} {req.url}")
        return r


class OdpAio:
    def __init__(self, status=200, dane=None, tekst="", naglowki=None):
        self.status, self._dane, self._tekst, self.headers = status, dane, tekst, naglowki or {}
        self.content_type = "application/json" if dane is not None else "text/html"
        self.cookies = {"_csrf": "SEKRETNY-CSRF"}
        self.reason = "x"

    async def json(self):
        return self._dane

    async def text(self):
        return self._tekst if self._dane is None else json.dumps(self._dane)


class Panasonic:
    """Sesja aiohttp: pełny przebieg logowania Auth0 z aioaquarea 1.0.7, lista urządzeń, zużycie."""

    def __init__(self, dni=None, haslo="haslo-panasonic", pomp=1):
        self.dni = dni or {}             # data → (ogrzewanie, cwu, chłodzenie, temperatura)
        self.haslo, self.pomp = haslo, pomp
        self.miesiace = []
        self.awaria_miesiaca = None      # RRRRMM01 → odpowiedź z błędem
        self.kod_2fa = False
        self.cookie_jar = type("Ciasteczka", (), {"clear_domain": lambda *a: None})()

    def __call__(self):
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return None

    async def get(self, url, **kw):
        return await self.request("GET", url, **kw)

    async def post(self, url, **kw):
        return await self.request("POST", url, **kw)

    async def request(self, metoda, url, **kw):
        if url.endswith("/authorize"):
            return OdpAio(302, naglowki={"Location": "login?state=SEKRETNY-STAN"})
        if "/login?state" in url:
            return OdpAio()
        if url.endswith("/usernamepassword/login"):
            if kw["json"]["password"] != self.haslo:
                return OdpAio(401, tekst="Wrong email or password " + kw["json"]["username"])
            return OdpAio(tekst='<input type="hidden" name="wresult" value="SEKRETNY-WYNIK">')
        if url.endswith("/login/callback"):
            return OdpAio(302, naglowki={} if self.kod_2fa else {"Location": "dalej?x=1"})
        if "/dalej" in url:
            return OdpAio(302, naglowki={"Location": "panasonic-iot-cfc://x/callback?code=KOD"})
        if url.endswith("/oauth/token"):
            return OdpAio(dane={"access_token": "SEKRETNY-TOKEN", "refresh_token": "SEKRETNY-R", "expires_in": 3600,
                                "scope": "openid"})
        if url.endswith("/auth/v2/login"):
            return OdpAio(dane={"clientId": "klient"})
        if url.endswith("/device/group"):
            return OdpAio(dane={"groupList": [{"deviceList": [
                {"deviceType": "2", "deviceGuid": f"GUID-{i}", "deviceName": "p", "operationMode": 1, "zoneStatus": []}
                for i in range(self.pomp)]}]})
        if url.endswith("/common/transfer"):
            cialo = kw["json"]["bodyParam"]
            assert cialo["dataMode"] == 1 and cialo["gwid"] == "GUID-0"
            self.miesiace.append(cialo["date"])
            if cialo["date"] == self.awaria_miesiaca:
                return OdpAio(dane={"message": [{"errorCode": "1000-0999", "errorMessage": "Logged out"}]})
            d = datetime.strptime(cialo["date"], "%Y%m%d").date()
            lista, m = [], d.month
            while d.month == m:  # chmura oddaje cały miesiąc, przyszłe dni jako zera bez temperatury
                o, c, ch, t = self.dni.get(d, (0.0, 0.0, 0.0, None))
                lista.append({"dataTime": f"{d:%Y%m%d}", "heatConsumption": o, "tankConsumption": c,
                              "coolConsumption": ch, "outdoorTemp": t})
                d += timedelta(days=1)
            return OdpAio(dane={"historyDataList": lista})
        raise AssertionError(f"nieznane żądanie {metoda} {url}")


class OpenMeteo:
    def __init__(self, ostatni: date):
        self.ostatni = ostatni
        self.nigdy: set[date] = set()    # dni, których archiwum nigdy nie odda
        self.zapytania = []

    def __call__(self, r: httpx.Request) -> httpx.Response:
        q = r.url.params
        self.zapytania.append(dict(q))
        od, do = date.fromisoformat(q["start_date"]), date.fromisoformat(q["end_date"])
        dni = [od + timedelta(days=i) for i in range((do - od).days + 1)]
        jest = [d <= self.ostatni and d not in self.nigdy for d in dni]
        return httpx.Response(200, json={
            "daily_units": {"time": "iso8601", "temperature_2m_mean": "°C", "temperature_2m_min": "°C",
                            "temperature_2m_max": "°C", "shortwave_radiation_sum": "MJ/m²"},
            "daily": {"time": [str(d) for d in dni],
                      "temperature_2m_mean": [1.25 if j else None for j in jest],
                      "temperature_2m_min": [-3.0 if j else None for j in jest],
                      "temperature_2m_max": [5.0 if j else None for j in jest],
                      "shortwave_radiation_sum": [3.6 if j else None for j in jest]}})
