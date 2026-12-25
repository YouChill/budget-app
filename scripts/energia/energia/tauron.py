"""Pobieranie godzinowego CSV z eLicznika Tauron (#167, decyzja właściciela: opcja A).

Nieoficjalne API. Biblioteka `elicznik` (MIT) tylko loguje; CSV pobieramy sami przez
jej `session` i `DATA_URL`, bo `get_readings()` gubi kolumnę Status (szacunki) i jedną
z dwóch jesiennych godzin 3:00. Treść czyta parser surowych eksportów (`elicznik.py`).

Biblioteka nie rozpoznaje nieudanego logowania — poznajemy je po tym, że zamiast CSV
przychodzi strona HTML. Logujemy się raz na uruchomienie i nie ponawiamy prób:
Tauron blokuje konta po serii nieudanych.
"""
from __future__ import annotations

from datetime import date, timedelta
from functools import partial

from .pliki import BladFormatu, TrescCsv, wczytaj_csv
from .zrodla import BladZrodla, cisza

LIMIT_CZASU = (15, 60)  # s: połączenie, odpowiedź
OKNO = 31               # dni w jednym zapytaniu
BRAK_NA_KONCU = 3       # tyle ostatnich dni może jeszcze nie mieć odczytów
NAGLOWEK = {"data", "strefa", "wartość", "rodzaj", "status"}
RECZNIE = ("Dane wprowadzisz ręcznie: wyeksportuj CSV ze strony eLicznika i wrzuć go do dane/wejscie "
           "(README, „Gdy pobieranie nie działa”)")
PORADA = ("Zaloguj się na https://elicznik.tauron-dystrybucja.pl w przeglądarce. Jeśli tam działa, wpisz hasło ponownie: "
          "python -m energia setup tauron. Nie powtarzaj prób seryjnie, Tauron może zablokować konto. " + RECZNIE)
KOMUNIKATY = {  # RuntimeError z biblioteki → opis
    "you have been banned": "Tauron czasowo zablokował dostęp. Odczekaj kilka godzin. " + RECZNIE,
    "invalid login or password": "logowanie do eLicznika nieudane. " + PORADA,
    "Keycloak login form not found": "strona logowania eLicznika wygląda inaczej niż oczekiwano "
                                     "(zmiana po stronie Taurona albo przerwa techniczna). " + RECZNIE,
}


def okna(od: date, do: date) -> list[tuple[date, date]]:
    wynik = []
    while od <= do:
        koniec = min(do, od + timedelta(days=OKNO - 1))
        wynik.append((od, koniec))
        od = koniec + timedelta(days=1)
    return wynik


def _klient(login: str, haslo: str):
    from elicznik import ELicznikCSV

    class Klient(ELicznikCSV):
        """Biblioteka nie ustawia limitów czasu — dokładamy je do sesji, którą tworzy."""

        @property
        def session(self):
            return self._sesja

        @session.setter
        def session(self, s):
            s.request = partial(s.request, timeout=LIMIT_CZASU)
            self._sesja = s

    return Klient(login, haslo)


def sprawdz_csv(tresc: TrescCsv) -> None:
    """Nagłówek musi być dokładnie taki jak w ręcznym eksporcie — flagi szacunku nie zgadujemy."""
    kolumny = {k.strip().strip('"').lower() for k in wczytaj_csv(tresc).naglowek} - {""}
    if kolumny != NAGLOWEK:
        raise BladFormatu(f"eLicznik oddał CSV z innymi kolumnami: {sorted(kolumny)}, oczekiwano {sorted(NAGLOWEK)}. "
                          f"Nic nie zapisano. {RECZNIE}")


def _okno(klient, od: date, do: date) -> TrescCsv:
    r = klient.session.get(klient.DATA_URL, params={
        "form[from]": f"{od:%d.%m.%Y}", "form[to]": f"{do:%d.%m.%Y}", "form[type]": "godzin",
        "form[energy][consum]": 1, "form[energy][oze]": 1,
        "form[energy][netto]": 1, "form[energy][netto_oze]": 1, "form[fileType]": "CSV"})
    if b"kc-form-login" in r.content or "logowanie." in r.url.split("?")[0]:
        raise BladZrodla("logowanie do eLicznika nieudane: zamiast danych przyszła strona logowania. " + PORADA)
    if r.status_code != 200:
        raise BladZrodla(f"eLicznik odpowiedział HTTP {r.status_code}. Spróbuj później. {RECZNIE}")
    typ = r.headers.get("content-type", "").split(";")[0].strip().lower()
    if "html" in typ or "json" in typ or r.content.lstrip()[:1] in (b"<", b"{"):
        raise BladZrodla(f"eLicznik oddał {typ or 'nieznany typ treści'} zamiast CSV (niezaakceptowany regulamin, kod 2FA "
                         "albo zmiana strony). " + PORADA)
    if not r.content.strip():
        raise BladZrodla(f"eLicznik oddał pusty plik za {od} … {do}. Spróbuj później. {RECZNIE}")
    # bajty, nie r.text: requests zgaduje kodowanie i psuje „Wartość”
    tresc = TrescCsv(f"eLicznik {od}…{do}", r.content)
    sprawdz_csv(tresc)
    return tresc


def pobierz(login: str, haslo: str, od: date, do: date) -> tuple[list[TrescCsv], str | None]:
    """CSV-y kolejnych okien, od najstarszego. Drugi element: przyczyna, jeśli pobieranie
    urwało się po drodze (wcześniejsze okna da się zapisać). Zły format → wyjątek."""
    with cisza("urllib3", "requests"):
        return _pobierz(login, haslo, od, do)


def _bez_wierszy(teksty: list[TrescCsv], zakresy: list[tuple[date, date]]) -> str | None:
    """Okna z samym nagłówkiem. Puste mogą być tylko ostatnie dni, których Tauron jeszcze nie ma."""
    puste = [not wczytaj_csv(t).wiersze for t in teksty]
    zle = [f"{a} … {b}" for i, (a, b) in enumerate(zakresy[:len(teksty)])
           if puste[i] and (not all(puste[i:]) or (b - a).days >= BRAK_NA_KONCU)]
    return f"eLicznik nie oddał żadnych odczytów za: {', '.join(zle)}. Spróbuj później z --od. {RECZNIE}" if zle else None


def _pobierz(login: str, haslo: str, od: date, do: date) -> tuple[list[TrescCsv], str | None]:
    import requests
    teksty: list[TrescCsv] = []
    zakresy = okna(od, do)
    try:
        klient = _klient(login, haslo)
        klient.login()
        for a, b in zakresy:
            teksty.append(_okno(klient, a, b))
    except requests.Timeout:
        powod = "eLicznik nie odpowiedział na czas. Spróbuj później"
    except requests.RequestException as e:  # bez treści wyjątku: ma adres z identyfikatorem sesji
        powod = f"brak połączenia z eLicznikiem ({type(e).__name__}). Sprawdź internet"
    except BladZrodla as e:
        powod = str(e)
    except RuntimeError as e:
        powod = KOMUNIKATY.get(str(e), f"nieznany błąd biblioteki elicznik. {RECZNIE}")
    else:
        return teksty, _bez_wierszy(teksty, zakresy)
    if not teksty:
        raise BladZrodla(powod)
    return teksty, " ".join(x for x in (powod, _bez_wierszy(teksty, zakresy)) if x)
