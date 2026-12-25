#!/usr/bin/env python3
"""Jednorazowy import historii modułu Prąd (#166).

Źródła (każde opcjonalne — importowane jest to, co podano):
  --elicznik-surowe   surowe eksporty eLicznika (Data; Strefa; Wartość; Rodzaj; Status) —
                      wartości godzinowe i flaga szacunek
  --elicznik          połączony plik godzinowy 2022–2026 (godzina_od = początek godziny);
                      z surowymi: surowe mają pierwszeństwo dla godzin, które obejmują
  --szacunki-z-arkusza  zakładka „eLicznik dziennie” (CSV) — flaga szacunek dla godzin
                      bez surowego eksportu
  --aquarea           dzienne dane pompy ciepła
  --arkusz-odczyty    zakładka „Odczyty” arkusza (CSV) → energia.odczyty_miesieczne
  --parametry         wypełniony parametry.toml (taryfy, faktury, inwestycja…)
Kontrola:
  --porownaj-elicznik-dziennie / --porownaj-aquarea  zakładki arkusza do porównania sum
  --dry-run           tylko raport, bez zapisu; loguje się tylko po to, żeby porównać
                      taryfy, faktury i dziennik ustawień z bazą
  --raport            zapis raportu także do pliku

Ostatnia linia: WYNIK: OK | ROZBIEŻNOŚCI: N | ZAPISANO MIMO ROZBIEŻNOŚCI: N | BŁĄD. Kod wyjścia: 0 = w porządku,
1 = rozbieżności (bez zapisu), 2 = zły plik lub nieprzeliczalne doby (bez zapisu),
3 = błąd konfiguracji, Supabase lub sieci.

Zapis jako zalogowany użytkownik (RLS): email i hasło z pęku kluczy
(`python -m energia setup`), URL i klucz anon z env albo .env repo.
Można uruchamiać wielokrotnie. Taryfy, faktury i dziennik ustawień edytuje się w aplikacji
(#228): import dodaje tylko brakujące, a istniejące zmienia wyłącznie z --nadpisz-parametry.
Pozostałe tabele: upsert, źródłem jest plik.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

if sys.version_info < (3, 11):
    sys.exit(f"Wymagany Python ≥ 3.11 (jest {sys.version.split()[0]}) — README: brew install python@3.12")

sys.path.insert(0, str(Path(__file__).resolve().parent))

from energia import aquarea, arkusz, elicznik, parametry, plan_parametrow, raport  # noqa: E402
from energia.czas import SEMANTYKI  # noqa: E402
from energia.pliki import BladFormatu, BrakPliku, data, miesiac  # noqa: E402
from energia.wyjscie import Parser, Wyjscie  # noqa: E402

TABELE_LICZONE = ["licznik_godzinowy", "pompa_dzienna", "odczyty_miesieczne", "taryfy", "faktury",
                  "inwestycja", "ceny_wegla", "instalacja", "zmiany_ustawien"]


def argumenty(argv=None) -> argparse.Namespace:
    p = Parser(description="Import historii modułu Prąd (#166)",
               formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    p.add_argument("--elicznik", type=Path)
    p.add_argument("--elicznik-godzina", choices=SEMANTYKI, default="poczatek",
                   help="semantyka godzina_od w pliku godzinowym: poczatek (0–23, potwierdzone — domyślnie) "
                        "albo koniec (1–24, tylko dla innych eksportów)")
    p.add_argument("--elicznik-surowe", type=Path, nargs="+", default=[])
    p.add_argument("--status-odczytu", default=elicznik.STATUS_ODCZYTU,
                   help="status rzeczywistego odczytu w surowych eksportach; każdy inny = szacunek (domyślnie: licznik)")
    p.add_argument("--szacunki-z-arkusza", type=Path,
                   help="zakładka „eLicznik dziennie” (CSV): doby z godzinami szacowanymi > 0 dostają szacunek = true "
                        "(cała doba; godziny z surowych eksportów zachowują swój status)")
    p.add_argument("--aquarea", type=Path)
    p.add_argument("--aquarea-do", type=data, default=None,
                   help="ostatni dzień pompy do importu (RRRR-MM-DD, domyślnie wczoraj)")
    p.add_argument("--arkusz-odczyty", type=Path)
    p.add_argument("--odczyty-do", type=miesiac, default=arkusz.ODCZYTY_DO,
                   help="ostatni miesiąc odczytów miesięcznych (RRRR-MM, domyślnie 2022-03)")
    p.add_argument("--parametry", type=Path)
    p.add_argument("--porownaj-elicznik-dziennie", type=Path)
    p.add_argument("--porownaj-aquarea", type=Path)
    p.add_argument("--dry-run", action="store_true", help="tylko raport i porównanie parametrów z bazą — bez zapisu")
    p.add_argument("--raport", type=Path, help="zapisz raport także do tego pliku (nadpisuje)")
    p.add_argument("--dopusc-rozbieznosci", action="store_true",
                   help="zapisz mimo rozbieżności wykazanych w raporcie")
    p.add_argument("--dopusc-bledne-doby", action="store_true",
                   help="zapisz mimo dób, których godzin nie dało się przeliczyć (zostaną pominięte)")
    p.add_argument("--nadpisz-parametry", action="store_true",
                   help="nadpisz istniejące taryfy, faktury i wpisy dziennika wartościami z --parametry "
                        "(cofa zmiany z aplikacji; najpierw sprawdź z --dry-run)")
    a = p.parse_args(argv)
    if a.nadpisz_parametry and not a.parametry:
        p.error("--nadpisz-parametry wymaga --parametry")
    if a.porownaj_elicznik_dziennie and not (a.elicznik or a.elicznik_surowe):
        p.error("--porownaj-elicznik-dziennie wymaga --elicznik-surowe lub --elicznik")
    if a.szacunki_z_arkusza and not (a.elicznik or a.elicznik_surowe):
        p.error("--szacunki-z-arkusza wymaga --elicznik lub --elicznik-surowe")
    if a.porownaj_aquarea and not a.aquarea:
        p.error("--porownaj-aquarea wymaga --aquarea")
    if not any([a.elicznik, a.elicznik_surowe, a.aquarea, a.arkusz_odczyty, a.parametry]):
        p.error("podaj co najmniej jedno źródło: --elicznik-surowe, --elicznik, --aquarea, --arkusz-odczyty, --parametry")
    wejscia = [a.elicznik, *a.elicznik_surowe, a.szacunki_z_arkusza, a.aquarea, a.arkusz_odczyty, a.parametry,
               a.porownaj_elicznik_dziennie, a.porownaj_aquarea]
    if a.raport and a.raport.resolve() in [w.resolve() for w in wejscia if w]:
        p.error(f"--raport wskazuje plik wejściowy {a.raport} — zostałby nadpisany")
    return a


def wczytaj(a: argparse.Namespace) -> dict:
    d: dict = {}
    surowe = elicznik.wczytaj_surowe(a.elicznik_surowe, status_odczytu=a.status_odczytu) if a.elicznik_surowe else None
    if a.elicznik:
        d["elicznik"] = elicznik.wczytaj_godzinowe(a.elicznik, a.elicznik_godzina)
        if surowe:
            elicznik.scal(d["elicznik"], surowe)
    elif surowe:
        d["elicznik"] = surowe
    if a.szacunki_z_arkusza:
        dni = arkusz.wczytaj_elicznik_dziennie(a.szacunki_z_arkusza, wymagaj_szacunkow=True)
        elicznik.oznacz_szacunki_z_arkusza(d["elicznik"], {x: w.godzin_szacowanych for x, w in dni.items()})
    if a.aquarea:
        d["aquarea"] = aquarea.wczytaj_dzienne(a.aquarea, a.aquarea_do)
    if a.arkusz_odczyty:
        d["odczyty"] = arkusz.wczytaj_odczyty(a.arkusz_odczyty, a.odczyty_do)
    if a.parametry:
        d["parametry"] = parametry.wczytaj(a.parametry)
    return d


def raport_wczytanych(a, d: dict) -> tuple[list[str], int]:
    linie: list[str] = []
    rozbieznosci = 0
    if "elicznik" in d:
        linie += raport.raport_elicznik(d["elicznik"])
        scalanie = raport.kontrola_scalania(d["elicznik"])
        linie += [f"ROZBIEŻNOŚĆ: {x}" for x in scalanie]
        rozbieznosci += len(scalanie)
    if "aquarea" in d:
        linie += raport.raport_aquarea(d["aquarea"])
    if "odczyty" in d:
        linie += raport.raport_odczyty(d["odczyty"])
    if "parametry" in d:
        linie += ["", "══ Parametry (TOML) ══"]
        for t, w in d["parametry"].items():
            linie.append(f"{t}: {len(w)} wiersz(y)")
            linie += [f"  {parametry.opis_klucza(t, x)}" for x in w]
    if a.porownaj_elicznik_dziennie:
        l, n = raport.porownaj_elicznik(d["elicznik"], d.get("aquarea"),
                                        arkusz.wczytaj_elicznik_dziennie(a.porownaj_elicznik_dziennie))
        linie += l
        rozbieznosci += n
    if a.porownaj_aquarea:
        l, n = raport.porownaj_aquarea(d["aquarea"], arkusz.wczytaj_aquarea_miesiecznie(a.porownaj_aquarea))
        linie += l
        rozbieznosci += n
    return linie, rozbieznosci


def plany_parametrow(klient, d: dict, nadpisz: bool) -> list[plan_parametrow.Plan]:
    """Porównanie z bazą tabel edytowanych w aplikacji — tylko odczyt."""
    plany = []
    for t in plan_parametrow.EDYTOWANE_W_APLIKACJI:
        if wiersze := d.get("parametry", {}).get(t):
            kolumny = ",".join(["id", *sorted(parametry.TABELE[t].kolumny)])
            plany.append(plan_parametrow.zaplanuj(t, wiersze, klient.pobierz(t, kolumny, sortuj="id"), nadpisz))
    return plany


def zapisz_plan(klient, plan: plan_parametrow.Plan, wy: Wyjscie, zapisane: dict[str, int]) -> None:
    t = plan.tabela
    nadpisane = dodane = 0

    def licz(teraz: int = 0) -> None:
        if ile := nadpisane + dodane + teraz:
            zapisane[t] = ile
    for r in plan.nadpisac:  # przed dodawaniem: skrócona taryfa robi miejsce następnej
        nadpisane += klient.popraw(t, r.id, r.zmiany)
        licz()
    wiersze = [{**w, "household_id": klient.household_id} for w in plan.dodac]
    if t == "faktury":
        partie = [([w for w in wiersze if w.get("numer")], "household_id,numer"),
                  ([w for w in wiersze if not w.get("numer")], None)]
    else:
        partie = [(wiersze, parametry.TABELE[t].on_conflict)]
    for partia, klucz in partie:
        if partia:
            dodane += klient.dodaj(t, partia, klucz, postep=licz)
    wy.pisz(f"  {t}: dodano {dodane}, nadpisano {nadpisane}")
    if dodane < len(wiersze):
        wy.pisz(f"    {len(wiersze) - dodane} wiersz(y) pojawiło się w bazie w trakcie importu — nie nadpisano")
    if nadpisane < len(plan.nadpisac):
        wy.pisz(f"    {len(plan.nadpisac) - nadpisane} wiersz(y) usunięto z bazy w trakcie importu — nie nadpisano")


def zapisz(klient, d: dict, wy: Wyjscie, zapisane: dict[str, int], nadpisz: bool = False) -> None:
    """Zapisuje tabele po kolei; `zapisane` (tabela → wiersze) rośnie na bieżąco,
    żeby po przerwaniu było wiadomo, co już jest w bazie."""
    hh = klient.household_id

    def upsert(tabela: str, wiersze: list[dict], klucz: str) -> None:
        def postep(t: str, n: int, wszystkie: int) -> None:
            zapisane[t] = n
            wy.pisz(f"  {t}: {n}/{wszystkie}")
        klient.upsert(tabela, wiersze, klucz, postep=postep)

    plany = {p.tabela: p for p in plany_parametrow(klient, d, nadpisz)}
    if plany:
        wy.pisz("\n".join(plan_parametrow.raport_planu(list(plany.values()))))
    wy.pisz("\n══ Zapis ══")
    if "elicznik" in d:
        upsert("licznik_godzinowy", elicznik.wiersze_do_bazy(d["elicznik"], hh), "household_id,od")
    if "aquarea" in d:
        upsert("pompa_dzienna", aquarea.wiersze_do_bazy(d["aquarea"], hh), "household_id,data")
    if "odczyty" in d:
        upsert("odczyty_miesieczne", arkusz.odczyty_do_bazy(d["odczyty"], hh), "household_id,miesiac")
    for nazwa in parametry.KOLEJNOSC:
        wiersze = [{**w, "household_id": hh} for w in d.get("parametry", {}).get(nazwa, [])]
        if not wiersze:
            continue
        if nazwa in plany:
            zapisz_plan(klient, plany[nazwa], wy, zapisane)
        else:
            upsert(nazwa, wiersze, parametry.TABELE[nazwa].on_conflict)


def sprawdz_polaczenie() -> str:
    """Czy import znajdzie adres i klucz — sprawdzane już w dry-runie, bez łączenia się."""
    from energia.konfiguracja import adres_i_klucz
    try:
        adres_i_klucz()
    except SystemExit as e:
        return f"UWAGA: import się nie uda, dopóki tego nie poprawisz. {e}"
    return "Adres i klucz anon Supabase: znalezione (hasło i połączenie sprawdza dopiero logowanie)."


def zalogowany_klient():
    from energia.konfiguracja import adres_i_klucz, dane_logowania
    from energia.supabase import Klient
    klient = Klient(*adres_i_klucz())
    klient.zaloguj(*dane_logowania())
    return klient


def podglad_parametrow(d: dict, wy: Wyjscie, nadpisz: bool) -> bool | None:
    """Dry-run: co import zrobiłby z taryfami, fakturami i dziennikiem. False = nie porównano
    (brak konfiguracji), None = błąd Supabase albo Ctrl+C."""
    from energia.supabase import BladSupabase
    if not any(d.get("parametry", {}).get(t) for t in plan_parametrow.EDYTOWANE_W_APLIKACJI):
        return True
    try:
        wy.pisz("\n".join(plan_parametrow.raport_planu(plany_parametrow(zalogowany_klient(), d, nadpisz))))
    except SystemExit as e:
        wy.pisz(f"\nUWAGA: nie porównano taryf, faktur i dziennika ustawień z bazą. {e}")
        return False
    except BladSupabase as e:
        wy.pisz(f"BŁĄD SUPABASE: {e}", blad=True)
        return None
    except KeyboardInterrupt:
        wy.pisz("PRZERWANO z klawiatury.", blad=True)
        return None
    return True


def importuj(d: dict, wy: Wyjscie, nadpisz: bool = False) -> int:
    from energia.supabase import BladSupabase
    zapisane: dict[str, int] = {}
    try:
        klient = zalogowany_klient()
        przed = {t: klient.policz(t) for t in TABELE_LICZONE}
        zapisz(klient, d, wy, zapisane, nadpisz)
        po = {t: klient.policz(t) for t in TABELE_LICZONE}
    except SystemExit as e:  # konfiguracja: brak adresu, klucza albo hasła
        wy.pisz(f"BŁĄD: {e}\nNic nie zapisano.", blad=True)
        return 3
    except (BladSupabase, KeyboardInterrupt) as e:
        wy.pisz("PRZERWANO z klawiatury." if isinstance(e, KeyboardInterrupt) else f"BŁĄD SUPABASE: {e}", blad=True)
        wy.pisz("Zapisano przed przerwaniem: " + ", ".join(f"{t} {n}" for t, n in zapisane.items())
                + " (ostatnia paczka mogła też dojść)." if zapisane else
                "Nie ma potwierdzenia zapisu żadnego wiersza.", blad=True)
        wy.pisz("Usuń przyczynę i uruchom to samo polecenie ponownie — nic się nie zdubluje.", blad=True)
        return 3
    wy.pisz("\nLiczba wierszy (przed → po; przy ponownym uruchomieniu bez zmian):")
    for t in TABELE_LICZONE:
        wy.pisz(f"  {t}: {przed[t]} → {po[t]}" + ("" if przed[t] == po[t] else f"  (+{po[t] - przed[t]})"))
    return 0


def uruchom(a: argparse.Namespace, wy: Wyjscie) -> tuple[int, str]:
    """Zwraca (kod wyjścia, treść linii WYNIK)."""
    try:
        d = wczytaj(a)
        linie, rozbieznosci = raport_wczytanych(a, d)
    except BrakPliku as e:
        wy.pisz(f"BRAK PLIKU: {e}", blad=True)
        return 2, "BŁĄD"
    except BladFormatu as e:
        wy.pisz(f"BŁĄD FORMATU: {e}", blad=True)
        return 2, "BŁĄD"
    wy.pisz("\n".join(linie))
    bledne = d["elicznik"].bledne_doby if "elicznik" in d else {}
    problemy = rozbieznosci + len(bledne)
    wynik = f"ROZBIEŻNOŚCI: {problemy}" if problemy else "OK"
    if a.dry_run:
        porownano = podglad_parametrow(d, wy, a.nadpisz_parametry)
        wy.pisz("\nDRY-RUN: nic nie zapisano.\n" + sprawdz_polaczenie())
        if porownano is None:
            return 3, "BŁĄD"
        return (1 if problemy else 0), wynik + ("" if porownano else " (parametrów nie porównano z bazą)")
    kod = 0
    if rozbieznosci and not a.dopusc_rozbieznosci:
        wy.pisz(f"\nPRZERWANO przed logowaniem, nic nie zapisano: rozbieżności: {rozbieznosci} (patrz raport wyżej). "
                "Świadomy zapis mimo nich: --dopusc-rozbieznosci.", blad=True)
        kod = 1
    if bledne and not a.dopusc_bledne_doby:
        wy.pisz(f"\nPRZERWANO przed logowaniem, nic nie zapisano: {len(bledne)} dób nie dało się przeliczyć — sprawdź "
                "format pliku albo uruchom z --dopusc-bledne-doby.", blad=True)
        kod = 2
    if kod:
        return kod, wynik
    kod = importuj(d, wy, a.nadpisz_parametry)
    if kod:
        return kod, "BŁĄD"
    return 0, f"ZAPISANO MIMO ROZBIEŻNOŚCI: {problemy}" if problemy else "OK"


def main(argv=None) -> int:
    a = argumenty(argv)
    try:
        plik = a.raport.open("w", encoding="utf-8") if a.raport else None
    except OSError as e:
        print(f"BŁĄD: nie da się zapisać raportu {a.raport}: {e.strerror}", file=sys.stderr)
        print("\nWYNIK: BŁĄD")
        return 2
    wy = Wyjscie(plik)
    try:
        kod, wynik = uruchom(a, wy)
        wy.pisz(f"\nWYNIK: {wynik}")
    finally:
        if plik:
            plik.close()
    return kod


if __name__ == "__main__":
    sys.exit(main())
