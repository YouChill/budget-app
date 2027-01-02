"""Synchronizacja modułu Prąd (#167): `python -m energia sync`.

Kolejność: pliki CSV z dane/wejscie → eLicznik → Aquarea → Open-Meteo. Każde źródło
osobno: awaria jednego nie blokuje reszty. Zakres: od (ostatni dzień z danymi − 3 dni,
pogoda − 14 dni) do wczoraj; eLicznik cofa się do najstarszego szacunku lub braku z 60 dni. Starsze luki
w pogodzie, od początku roku uruchomienia instalacji, są pobierane osobno. Zapis jako zalogowany użytkownik (RLS), tylko wiersze nowe i zmienione.

Ostatnia linia: WYNIK: OK | BŁĄD W ŹRÓDŁACH: … | BŁĄD. Kod wyjścia: 0 = w porządku,
1 = któreś źródło zawiodło (pozostałe zapisane), 2 = złe argumenty lub plik raportu,
3 = konfiguracja, logowanie do Supabase albo przerwanie.
"""
from __future__ import annotations

import argparse
import shutil
import sys
import traceback
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from . import aquarea, chmura_panasonic, elicznik, pogoda, raport, scalanie, tauron
from .czas import GODZINA, PL, godzin_w_dobie, godzina_cest_jesienia, lokalna_doba, polnoc_utc
from .konfiguracja import adres_i_klucz, dane_logowania
from .pliki import BladFormatu, data, wczytaj_csv
from .supabase import BladSupabase, Klient
from .wyjscie import Parser, Wyjscie
from .zrodla import BladZrodla

DZIEN = timedelta(days=1)
# Dni pobierane ponownie. eLicznik, pompa: 3 (Tauron zamienia szacunki na odczyty). Pogoda: 14, bo
# domyślny model Open-Meteo może korygować ostatnie dni: źródła archiwum dochodzą z opóźnieniem
# 2–5 dni, reszta to zapas. Dzień przestaje być pobierany dopiero, gdy w chwili pobrania miał ponad 14 dni.
ZAKLADKI = {"elicznik": 3, "aquarea": 3, "pogoda": 14}
LUKI_ZAPYTAN = 5      # najwyżej tyle zapytań o starsze luki w pogodzie na jedno uruchomienie
LUKI_ODSTEP = 14      # luki rozdzielone najwyżej tyloma dniami to jedno zapytanie
OKNO_POPRAWEK = 60    # dni wstecz, z których szacunki i braki są pobierane ponownie
OKNO_BRAKOW = 90      # dni wstecz, w których raport szuka braków
DANE = Path(__file__).resolve().parents[1] / "dane"
NAZWY = {"csv": "pliki CSV", "elicznik": "eLicznik", "aquarea": "Aquarea", "pogoda": "Open-Meteo"}
IMPORT_NAJPIERW = "w bazie nie ma jeszcze danych — najpierw import historii (README) albo podaj --od RRRR-MM-DD"


@dataclass(frozen=True)
class Tabela:
    nazwa: str
    klucz: str
    pola: tuple[str, ...]
    glowne: str  # kolumna, której wartość oznacza „ten dzień ma dane”
    regula: Callable

    def wartosc_klucza(self, w: dict):
        return datetime.fromisoformat(w["od"]).astimezone(timezone.utc) if self.klucz == "od" else w["data"]

    def dzien(self, w: dict) -> date:
        return lokalna_doba(self.wartosc_klucza(w)) if self.klucz == "od" else date.fromisoformat(w["data"])

    def filtr(self, od: date, do: date) -> list[tuple[str, str]]:
        if self.klucz == "od":
            return [("od", f"gte.{polnoc_utc(od).isoformat()}"), ("od", f"lt.{polnoc_utc(do + DZIEN).isoformat()}")]
        return [("data", f"gte.{od}"), ("data", f"lte.{do}")]


LICZNIK = Tabela("licznik_godzinowy", "od", scalanie.POLA_LICZNIKA, "pobor_kwh", scalanie.scal_godzine)
POMPA = Tabela("pompa_dzienna", "data", scalanie.POLA_POMPY, "ogrzewanie_kwh", scalanie.scal_dzien_pompy)
POGODA = Tabela("pogoda_dzienna", "data", scalanie.POLA_POGODY, "temp_sr_c", scalanie.scal_dzien_pogody)
TABELE = {"elicznik": LICZNIK, "aquarea": POMPA, "pogoda": POGODA}


def zapytania_o_luki(dni: list[date]) -> list[tuple[date, date]]:
    """Okresy, które razem obejmują wszystkie dni (rosnąco). Dzielimy w największych odstępach,
    więc liczba zapytań jest ograniczona, a żadna luka nie czeka przez inne, trwałe."""
    odstepy = sorted(((dni[i] - dni[i - 1]).days - 1, i) for i in range(1, len(dni)))
    ciecia = sorted(i for odstep, i in odstepy[-(LUKI_ZAPYTAN - 1):] if odstep > LUKI_ODSTEP)
    return [(dni[a], dni[b - 1]) for a, b in zip([0, *ciecia], [*ciecia, len(dni)])]


@dataclass
class Przebieg:
    klient: Klient
    wy: Wyjscie
    od: date | None
    do: date
    dry_run: bool
    katalog: Path
    starty: dict[str, tuple[date, str]] = field(default_factory=dict)
    luki_pogody: list[date] = field(default_factory=list)  # dni starsze niż zakładka, pobierane osobno (#212)
    start_pogody: date | None = None  # od tego dnia luki uzupełniają się same; None przy --od
    zapisane: dict[str, int] = field(default_factory=dict)

    # ── baza ──────────────────────────────────────────────────────────────
    def skrajny_dzien(self, t: Tabela, ostatni: bool = True) -> date | None:
        w = self.klient.pobierz(t.nazwa, t.klucz, [(t.glowne, "not.is.null")],
                                sortuj=f"{t.klucz}.{'desc' if ostatni else 'asc'}", limit=1)
        return t.dzien(w[0]) if w else None

    def poczatek(self, zrodlo: str) -> tuple[date, str]:
        """Od którego dnia pobierać i dlaczego. Liczone od ostatniego dnia Z DANYMI: wiersze
        NULL (brak odczytu) nie przesuwają zakresu, więc opóźnione odczyty się dociągną."""
        if self.od:
            return self.od, "podany w --od"
        ostatni = self.skrajny_dzien(TABELE[zrodlo])
        if zrodlo == "pogoda":
            start, powod = self._poczatek_pogody()
            if start and not ostatni:
                self.start_pogody = start
                return start, powod
            pierwszy = self.skrajny_dzien(POGODA, ostatni=False)
            self.start_pogody = start or pierwszy
        if not ostatni:
            raise BladZrodla(IMPORT_NAJPIERW)
        zakladka = min(ostatni, self.do) - ZAKLADKI[zrodlo] * DZIEN
        if zrodlo == "elicznik":
            do_poprawy = self._najstarszy_do_poprawy()
            if do_poprawy and do_poprawy[0] < zakladka:
                return do_poprawy
        elif zrodlo == "pogoda":
            najwczesniej = min(start or pierwszy, pierwszy)
            if zakladka < najwczesniej <= self.do:  # świeża baza: nie dokładać dni sprzed początku
                return najwczesniej, powod if najwczesniej == start else "początek pogody w bazie"
            self.luki_pogody = self._luki_pogody(self.start_pogody, zakladka - DZIEN)
        return zakladka, f"ostatni dzień z danymi {ostatni} minus {ZAKLADKI[zrodlo]} dni"

    def _najstarszy_do_poprawy(self) -> tuple[date, str] | None:
        """Najstarsza doba z ostatnich 60 dni z szacunkiem albo brakiem odczytu (NULL lub brak
        wiersza). Dni sprzed pierwszych danych w bazie to nie brak. Nie jest nim też jesienna
        godzina 02–03 czasu letniego: połączony plik z importu ją gubi (#166)."""
        pierwszy = self.skrajny_dzien(LICZNIK, ostatni=False)
        if not pierwszy:
            return None
        od = max(pierwszy, self.do - (OKNO_POPRAWEK - 1) * DZIEN)
        wiersze = {LICZNIK.wartosc_klucza(w): w for w in self.klient.pobierz(
            LICZNIK.nazwa, "od,pobor_kwh,szacunek", LICZNIK.filtr(od, self.do), sortuj="od")}
        for i in range((self.do - od).days + 1):
            dzien = od + i * DZIEN
            doba = {g: wiersze.get(g) for g in (polnoc_utc(dzien) + h * GODZINA for h in range(godzin_w_dobie(dzien)))}
            szacunek = any(w and w["szacunek"] for w in doba.values())
            brak = any(w is None or w["pobor_kwh"] is None for g, w in doba.items() if g != godzina_cest_jesienia(dzien))
            if szacunek or brak:
                co = " i ".join(n for n, jest in (("szacunek", szacunek), ("brak odczytu", brak)) if jest)
                return dzien, f"najstarszy {co} z ostatnich {OKNO_POPRAWEK} dni"
        return None

    def _luki_pogody(self, od: date, do: date) -> list[date]:
        """Dni bez pogody: brakujący początek, przerwane uzupełnianie (#206) albo dni, których
        dostawca nie ma i może nigdy nie mieć (#212)."""
        if od > do:
            return []
        sa = {POGODA.dzien(w) for w in self.klient.pobierz(
            POGODA.nazwa, "data", [*POGODA.filtr(od, do), (POGODA.glowne, "not.is.null")], sortuj="data")}
        return [d for d in (od + i * DZIEN for i in range((do - od).days + 1)) if d not in sa]

    def _samo_od(self) -> date | None:
        """Skąd pobierałby zwykły przebieg, gdy ten ma --od. Liczone dopiero w raporcie: nie wstrzymuje
        pobierania i zna dane, które ten przebieg właśnie zapisał (#267)."""
        return self._poczatek_pogody()[0] or self.skrajny_dzien(POGODA, ostatni=False)

    def _poczatek_pogody(self) -> tuple[date | None, str]:
        inw = self.klient.pobierz("inwestycja", "data_uruchomienia", limit=1)
        if inw and inw[0]["data_uruchomienia"]:
            return date.fromisoformat(inw[0]["data_uruchomienia"]).replace(month=1, day=1), "początek roku uruchomienia instalacji"
        return self.skrajny_dzien(LICZNIK, ostatni=False), "początek danych licznika"

    def zapisz(self, t: Tabela, wiersze: list[dict]) -> None:
        """Scala z bazą i zapisuje wiersze nowe lub zmienione."""
        if not wiersze:
            self.wy.pisz("Brak wierszy do zapisu.")
            return
        dni = [t.dzien(w) for w in wiersze]
        kolumny = [t.klucz, *t.pola] + (["szacunek"] if t is LICZNIK else [])
        w_bazie = {t.wartosc_klucza(w): w for w in
                   self.klient.pobierz(t.nazwa, ",".join(kolumny), t.filtr(min(dni), max(dni)), sortuj=t.klucz)}
        s = scalanie.scal(wiersze, w_bazie, t.wartosc_klucza, t.pola, t.regula)
        if not self.dry_run and s.do_zapisu:
            def postep(_nazwa: str, n: int, _wszystkie: int, przed=self.zapisane.get(t.nazwa, 0)) -> None:
                self.zapisane[t.nazwa] = przed + n
            self.klient.upsert(t.nazwa, s.do_zapisu, f"household_id,{t.klucz}", postep=postep)
        self.wy.pisz(f"{'Do zapisu (dry-run)' if self.dry_run else 'Zapis'} → {t.nazwa}: nowe {s.dodane}, "
                     f"zmienione {s.zmienione}, bez zmian {s.bez_zmian}")
        if t is POMPA and s.zmienione_klucze:
            daty = raport._zakresy_dat([date.fromisoformat(k) for k in s.zmienione_klucze])
            self.wy.pisz(f"  zmienione dni pompy: {', '.join(daty)}")
        if s.zdjete_szacunki:
            self.wy.pisz(f"  szacunki zastąpione odczytem: {s.zdjete_szacunki} h")
        if s.zachowane:
            self.wy.pisz(f"  wiersze, w których zostały lepsze dane z bazy (nowe były puste, zerowe albo szacowane): "
                         f"{s.zachowane}")
            if t is POMPA:
                daty = raport._zakresy_dat([date.fromisoformat(k) for k in s.zachowane_klucze])
                self.wy.pisz(f"  dni pompy, w których zera lub puste dane nie nadpisały wartości: {', '.join(daty)}")

    def braki(self, zrodlo: str, udane: bool) -> None:
        """Dni bez danych od początku okna (albo pobieranego zakresu, jeśli wcześniejszy)
        do ostatniego dnia z danymi. `udane`: ten przebieg pobrał i zapisał swój zakres."""
        t = TABELE[zrodlo]
        start = self.starty[zrodlo][0] if zrodlo in self.starty else None
        if zrodlo == "pogoda" and self.luki_pogody:
            start = self.luki_pogody[0]
        okno_od = min(filter(None, (start, self.do - OKNO_BRAKOW * DZIEN)))
        wiersze = self.klient.pobierz(t.nazwa, t.klucz, [*t.filtr(okno_od, self.do),
                                                         (t.glowne, "not.is.null")], sortuj=t.klucz)
        godzin: dict[date, int] = {}
        for w in wiersze:
            godzin[t.dzien(w)] = godzin.get(t.dzien(w), 0) + 1
        if not godzin:
            self.wy.pisz(f"W bazie nie ma danych od {okno_od}.")
            return
        # dni sprzed pierwszych danych to brak tylko wtedy, gdy były właśnie pobierane
        pierwszy, ostatni = min(filter(None, (min(godzin), start))), max(godzin)
        dni = [pierwszy + i * DZIEN for i in range((ostatni - pierwszy).days + 1)]
        brak = [d for d in dni if d not in godzin]
        niepelne = [d for d in dni if t is LICZNIK and 0 < godzin.get(d, 0) < godzin_w_dobie(d)]
        self.wy.pisz(f"Ostatni dzień z danymi w bazie: {ostatni}. Braki od {okno_od}: "
                     f"dni bez danych {len(brak)}" + (f", dni niepełne {len(niepelne)}" if t is LICZNIK else "")
                     + (": " + raport._lista(raport._zakresy_dat(brak + niepelne)) if brak or niepelne else ""))
        do_ponowienia = brak + niepelne
        if zrodlo == "pogoda":
            # późniejsze dni uzupełni zwykły przebieg albo były właśnie pobierane z --od
            granice = [d for d in (self.start_pogody or self._samo_od(), self.od if udane else None) if d]
            do_ponowienia = [d for d in brak if not granice or d < min(granice)]
        if do_ponowienia:
            self.wy.pisz(f"  Ponowna próba: python -m energia sync --zrodlo {zrodlo} --od {min(do_ponowienia)}")

    # ── źródła ────────────────────────────────────────────────────────────
    def csv(self) -> None:
        pliki = sorted((p for p in (self.katalog / "wejscie").glob("*") if p.is_file() and p.suffix.lower() == ".csv"),
                       key=lambda p: (p.stat().st_mtime, p.name))
        if not pliki:
            self.wy.pisz("Brak plików w dane/wejscie.")
            return
        zle = []
        for p in pliki:
            self.wy.pisz(f"— {p.name}")
            try:
                self._jeden_csv(p)
            except (BladFormatu, BladSupabase, OSError) as e:
                self.wy.pisz(f"  BŁĄD, plik zostaje w dane/wejscie: {e}", blad=True)
                zle.append(p.name)
        if zle:
            raise BladZrodla(f"nie wczytano: {', '.join(zle)}")

    def _jeden_csv(self, p: Path) -> None:
        naglowek = " ".join(wczytaj_csv(p).naglowek).lower()
        hh = self.klient.household_id
        if "rodzaj" in naglowek and "status" in naglowek:
            w = elicznik.wczytaj_surowe([p])
            self._przygotuj_licznik(w, None)
            if w.bledne_doby:
                raise BladFormatu("nie dało się przeliczyć godzin w dobach: " + ", ".join(map(str, sorted(w.bledne_doby))))
            self.zapisz(LICZNIK, elicznik.wiersze_do_bazy(w, hh, "elicznik_csv"))
        elif "ogrzewanie" in naglowek:
            a = aquarea.wczytaj_dzienne(p, self.do)
            self.wy.pisz("\n".join(raport.raport_aquarea(a)[2:]))
            self.zapisz(POMPA, aquarea.wiersze_do_bazy(a, hh))
        else:
            raise BladFormatu("nieznany rodzaj pliku — oczekiwano surowego eksportu z eLicznika (kolumny Rodzaj i Status) "
                              "albo aquarea_dzienne.csv")
        if self.dry_run:
            return
        cel = self.katalog / "przetworzone" / p.name
        cel.parent.mkdir(parents=True, exist_ok=True)
        if cel.exists():
            cel = cel.with_name(f"{p.stem}_{datetime.now(PL):%Y%m%d_%H%M%S_%f}{p.suffix}")
        shutil.move(p, cel)
        self.wy.pisz(f"  przeniesiony do dane/przetworzone/{cel.name}")

    def _przygotuj_licznik(self, w: elicznik.WynikElicznika, od: date | None) -> None:
        """Wspólne dla API i ręcznego CSV: kontrola statusu, zakres dat, puste godziny, raport."""
        if "" in w.statusy:
            raise BladFormatu(f"{w.statusy['']} wierszy z pustym statusem, więc nie wiadomo, które wartości są "
                              "szacunkiem. Nic z tych danych nie zapisano")
        odrzucone = elicznik.ogranicz(w, od, self.do)
        puste = elicznik.puste_godziny(w)
        self.wy.pisz("\n".join(raport.raport_elicznik(w)[2:]))
        if puste:
            self.wy.pisz(f"Godziny z samymi zerami, także bez wartości po bilansowaniu (brak odczytu → NULL, do uzupełnienia później): {puste}")
        if odrzucone:
            self.wy.pisz(f"Godziny spoza zakresu dat (pominięte): {odrzucone}")

    def elicznik(self) -> None:
        od, powod_startu = self.starty["elicznik"]
        konto = dane_logowania("tauron")
        self.wy.ukryj(*konto)
        self.wy.pisz(f"Zakres: {od} … {self.do} (początek: {powod_startu})")
        teksty, powod = tauron.pobierz(*konto, od, self.do)
        w = elicznik.wczytaj_surowe_kolejno(teksty)
        if not w.godziny and not powod:
            raise BladZrodla(f"eLicznik nie oddał żadnych odczytów za {od} … {self.do}. Spróbuj później. {tauron.RECZNIE}")
        try:
            self._przygotuj_licznik(w, od)
        except BladFormatu as e:
            raise BladZrodla(f"{e}. {tauron.RECZNIE}") from e
        self.zapisz(LICZNIK, elicznik.wiersze_do_bazy(w, self.klient.household_id, "elicznik_api"))
        if w.bledne_doby:
            powod = powod or "nie dało się przeliczyć godzin w dobach: " + ", ".join(map(str, sorted(w.bledne_doby)))
        if powod:
            raise BladZrodla(powod)

    def aquarea(self) -> None:
        od, powod_startu = self.starty["aquarea"]
        konto = dane_logowania("panasonic")
        self.wy.ukryj(*konto)
        self.wy.pisz(f"Zakres: {od} … {self.do} (początek: {powod_startu})")
        rekordy, powod = chmura_panasonic.pobierz(*konto, od, self.do)
        a = aquarea.z_odpowiedzi(rekordy, self.do)
        aquarea.ogranicz(a, od, self.do)
        self.wy.pisz("\n".join(raport.raport_aquarea(a)[2:]))
        self.zapisz(POMPA, aquarea.wiersze_do_bazy(a, self.klient.household_id))
        if powod:
            raise BladZrodla(powod)

    def pogoda(self) -> None:
        od, powod_startu = self.starty["pogoda"]
        inw = self.klient.pobierz("inwestycja", "szer_geo,dl_geo", limit=1)
        if not inw or inw[0]["szer_geo"] is None or inw[0]["dl_geo"] is None:
            raise BladZrodla("brak współrzędnych domu — uzupełnij szer_geo i dl_geo w dane/parametry.toml "
                             "i zaimportuj parametry (README, sekcja „Współrzędne domu”)")
        szer, dl = pogoda.wspolrzedna(inw[0]["szer_geo"]), pogoda.wspolrzedna(inw[0]["dl_geo"])
        # także pełna i skrócona postać, gdyby usługa powtórzyła je w błędzie
        self.wy.ukryj(szer, dl, *(str(inw[0][k]) for k in ("szer_geo", "dl_geo")), str(float(szer)), str(float(dl)))
        self.wy.pisz(f"Zakres: {od} … {self.do} (początek: {powod_startu})")
        self._pobierz_pogode(szer, dl, od, self.do)  # najpierw świeże dni: awaria przy luce ich nie zabierze
        if self.luki_pogody:
            self._uzupelnij_luki(szer, dl)

    def _pobierz_pogode(self, szer: str, dl: str, od: date, do: date) -> None:
        p = pogoda.pobierz(szer, dl, od, do)
        granica = datetime.now(PL).date() - (ZAKLADKI["pogoda"] + 1) * DZIEN
        if swieze := [d for d in p.bez_danych if d >= granica]:
            self.wy.pisz(f"Dni, których archiwum jeszcze nie ma: {len(swieze)} "
                         f"({raport._lista(raport._zakresy_dat(swieze))}) — dociągnie je następne uruchomienie")
        self._opisz_stare([d for d in p.bez_danych if d < granica])
        self._zapisz_pogode(p.dni)

    def _uzupelnij_luki(self, szer: str, dl: str) -> None:
        """Błąd jednego zapytania nie zatrzymuje pozostałych, poza limitem dostawcy: kolejne też by odmówił."""
        luki = set(self.luki_pogody)
        zapytania = zapytania_o_luki(self.luki_pogody)
        self.wy.pisz(f"Starsze luki w bazie: {len(luki)} dni ({raport._lista(raport._zakresy_dat(self.luki_pogody))}), "
                     f"pobierane osobno, zapytań: {len(zapytania)}")
        wiersze, bez_danych, bledy = [], [], []
        for od, do in zapytania:
            try:
                p = pogoda.pobierz(szer, dl, od, do)
            except (BladZrodla, BladFormatu) as e:
                bledy.append(str(e))
                if isinstance(e, pogoda.LimitZapytan):
                    break
                continue
            # dni między lukami są już w bazie i zostają bez zmian
            wiersze += [w for w in p.dni if date.fromisoformat(w["data"]) in luki]
            bez_danych += [d for d in p.bez_danych if d in luki]
        self._opisz_stare(bez_danych)
        powody = [f"nie pobrano części starszych luk: {'; '.join(dict.fromkeys(bledy))}"] if bledy else []
        try:
            self._zapisz_pogode(wiersze)
        except BladSupabase as e:  # nie może zasłonić błędu dostawcy
            powody.append(str(e))
        if powody:
            raise BladZrodla("; ".join(powody))

    def _opisz_stare(self, dni: list[date]) -> None:
        if not dni:
            return
        # przy --od i przed początkiem zakresu nikt o te dni sam nie zapyta
        zapyta = self.start_pogody and min(dni) >= self.start_pogody
        self.wy.pisz(f"Stare dni, których dostawca nie ma: {len(dni)} ({raport._lista(raport._zakresy_dat(dni))}) — "
                     "mogą nie pojawić się nigdy" + ("; kolejne uruchomienia nadal będą o nie pytać" if zapyta else ""))

    def _zapisz_pogode(self, dni: list[dict]) -> None:
        self.zapisz(POGODA, [{"household_id": self.klient.household_id, **w} for w in dni])

    # ── całość ────────────────────────────────────────────────────────────
    def uruchom(self, zrodla: list[str]) -> list[str]:
        """Zwraca nazwy źródeł zakończonych błędem."""
        przyczyny: dict[str, str] = {}

        def probuj(z: str, co: Callable[[], None]) -> None:
            try:
                co()
            except (BladZrodla, BladFormatu, BladSupabase) as e:
                przyczyny[z] = str(e)
            except SystemExit as e:  # brak hasła w pęku kluczy
                przyczyny[z] = str(e)
            except ImportError as e:
                przyczyny[z] = f"brak biblioteki {e.name} — uruchom: pip install -r requirements-lock.txt"
            except Exception as e:  # nieoficjalne API: nieznany błąd nie może zatrzymać reszty
                przyczyny[z] = _nieoczekiwany(e)

        # zakresy przed CSV: ręczny plik z końca okresu nie może ukryć wcześniejszej luki
        for z in zrodla:
            if z != "csv":
                probuj(z, lambda z=z: self.starty.update({z: self.poczatek(z)}))
        for z in zrodla:
            self.wy.pisz(f"\n══ {NAZWY[z]} ══")
            if z not in przyczyny:
                probuj(z, getattr(self, z))
            if z in przyczyny:
                self.wy.pisz(f"BŁĄD: {przyczyny[z]}", blad=True)
        self.wy.pisz("\n══ Braki w bazie ══")
        for z in zrodla:
            if z != "csv":
                self.wy.pisz(f"{NAZWY[z]}:")
                try:
                    self.braki(z, z not in przyczyny and not self.dry_run)
                except BladSupabase as e:
                    self.wy.pisz(f"nie sprawdzono: {e}", blad=True)
        self.wy.pisz("\n══ Podsumowanie ══")
        for z in zrodla:
            self.wy.pisz(f"{NAZWY[z]}: " + (f"BŁĄD — {przyczyny[z]}" if z in przyczyny else "OK"))
        return [NAZWY[z] for z in zrodla if z in przyczyny]


def _nieoczekiwany(e: Exception) -> str:
    """Rodzaj i miejsce błędu, bez treści: bywają w niej adresy z tokenami albo odpowiedzi serwera."""
    slad = traceback.extract_tb(e.__traceback__)
    miejsce = f" ({Path(slad[-1].filename).name}:{slad[-1].lineno})" if slad else ""
    return f"nieoczekiwany błąd {type(e).__name__}{miejsce} — usługa mogła się zmienić"


def argumenty(argv: list[str]) -> argparse.Namespace:
    p = Parser(prog="python -m energia sync", description="Synchronizacja modułu Prąd (#167)",
               formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    p.add_argument("--dry-run", action="store_true",
                   help="loguje się i pobiera dane, ale niczego nie zapisuje w bazie i nie przenosi plików")
    p.add_argument("--od", type=data, help="pobierz od tego dnia (RRRR-MM-DD) zamiast od ostatniego w bazie minus 3 dni (pogoda: 14)")
    p.add_argument("--do", type=data, help="pobierz do tego dnia (domyślnie i najpóźniej: wczoraj)")
    p.add_argument("--zrodlo", choices=list(NAZWY), nargs="+", default=list(NAZWY), help="tylko wybrane źródła")
    p.add_argument("--raport", type=Path, help="zapisz raport także do tego pliku (nadpisuje)")
    a = p.parse_args(argv)
    wczoraj = datetime.now(PL).date() - DZIEN
    a.do = a.do or wczoraj
    if a.do > wczoraj:
        p.error(f"--do może być najpóźniej wczoraj ({wczoraj}) — dzisiejsze dane są niepełne")
    if a.od and a.od > a.do:
        p.error("--od jest później niż --do")
    a.zrodlo = [z for z in NAZWY if z in a.zrodlo]  # stała kolejność, bez powtórzeń
    return a


def _uruchom(a: argparse.Namespace, wy: Wyjscie, klient: Klient | None, katalog: Path) -> tuple[int, str]:
    if a.dry_run:
        wy.pisz("DRY-RUN: pobieram dane, ale nic nie zapisuję.")
    przebieg = None
    try:
        klient = klient or Klient(*adres_i_klucz())
        konto = dane_logowania("supabase")
        wy.ukryj(*konto)
        klient.zaloguj(*konto)
        przebieg = Przebieg(klient, wy, a.od, a.do, a.dry_run, katalog)
        zle = przebieg.uruchom(a.zrodlo)
    except (SystemExit, BladSupabase) as e:
        wy.pisz(f"BŁĄD: {e}\nNic nie zapisano.", blad=True)
        return 3, "BŁĄD"
    except KeyboardInterrupt:
        zapisane = przebieg.zapisane if przebieg else {}
        wy.pisz("PRZERWANO z klawiatury. Zapisano: " + (", ".join(f"{t} {n}" for t, n in zapisane.items()) or "nic")
                + ". Uruchom to samo polecenie ponownie — nic się nie zdubluje.", blad=True)
        return 3, "BŁĄD"
    if a.dry_run:
        wy.pisz("\nDRY-RUN: nic nie zapisano.")
    return (1, "BŁĄD W ŹRÓDŁACH: " + ", ".join(zle)) if zle else (0, "OK")


def main(argv: list[str], klient: Klient | None = None, katalog: Path = DANE) -> int:
    a = argumenty(argv)
    try:
        plik = a.raport.open("w", encoding="utf-8") if a.raport else None
    except OSError as e:
        print(f"BŁĄD: nie da się zapisać raportu {a.raport}: {e.strerror}", file=sys.stderr)
        print("\nWYNIK: BŁĄD")
        return 2
    wy = Wyjscie(plik)
    try:
        kod, wynik = _uruchom(a, wy, klient, katalog)
        wy.pisz(f"\nWYNIK: {wynik}")
    finally:
        if plik:
            plik.close()
    return kod
