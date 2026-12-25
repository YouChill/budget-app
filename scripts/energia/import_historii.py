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
  --dry-run           tylko raport, bez logowania i zapisu

Zapis jako zalogowany użytkownik (RLS): email i hasło z pęku kluczy
(`python -m energia setup`), URL i klucz anon z env albo .env repo.
Upsert idempotentny — można uruchamiać wielokrotnie.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

if sys.version_info < (3, 11):
    sys.exit(f"Wymagany Python ≥ 3.11 (jest {sys.version.split()[0]}) — README: brew install python@3.12")

sys.path.insert(0, str(Path(__file__).resolve().parent))

from energia import aquarea, arkusz, elicznik, parametry, raport  # noqa: E402
from energia.czas import SEMANTYKI  # noqa: E402
from energia.pliki import BladFormatu, data, miesiac  # noqa: E402

TABELE_LICZONE = ["licznik_godzinowy", "pompa_dzienna", "odczyty_miesieczne", "taryfy", "faktury",
                  "inwestycja", "ceny_wegla", "instalacja", "zmiany_ustawien"]


def argumenty(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Import historii modułu Prąd (#166)",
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
    p.add_argument("--dry-run", action="store_true", help="tylko raport — bez logowania i zapisu")
    p.add_argument("--dopusc-bledne-doby", action="store_true",
                   help="zapisz mimo dób, których godzin nie dało się przeliczyć (zostaną pominięte)")
    a = p.parse_args(argv)
    if a.porownaj_elicznik_dziennie and not (a.elicznik or a.elicznik_surowe):
        p.error("--porownaj-elicznik-dziennie wymaga --elicznik-surowe lub --elicznik")
    if a.szacunki_z_arkusza and not (a.elicznik or a.elicznik_surowe):
        p.error("--szacunki-z-arkusza wymaga --elicznik lub --elicznik-surowe")
    if a.porownaj_aquarea and not a.aquarea:
        p.error("--porownaj-aquarea wymaga --aquarea")
    if not any([a.elicznik, a.elicznik_surowe, a.aquarea, a.arkusz_odczyty, a.parametry]):
        p.error("podaj co najmniej jedno źródło: --elicznik-surowe, --elicznik, --aquarea, --arkusz-odczyty, --parametry")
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
    if "aquarea" in d:
        linie += raport.raport_aquarea(d["aquarea"])
    if "odczyty" in d:
        linie += raport.raport_odczyty(d["odczyty"])
    if "parametry" in d:
        linie += ["", "══ Parametry (TOML) ══"]
        linie += [f"{t}: {len(w)} wiersz(y)" for t, w in d["parametry"].items()]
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


def zapisz(klient, d: dict) -> list[str]:
    hh = klient.household_id
    linie = ["", "══ Zapis ══"]
    if "elicznik" in d:
        n = klient.upsert("licznik_godzinowy", elicznik.wiersze_do_bazy(d["elicznik"], hh), "household_id,od")
        linie.append(f"licznik_godzinowy: wysłano {n}")
    if "aquarea" in d:
        n = klient.upsert("pompa_dzienna", aquarea.wiersze_do_bazy(d["aquarea"], hh), "household_id,data")
        linie.append(f"pompa_dzienna: wysłano {n}")
    if "odczyty" in d:
        n = klient.upsert("odczyty_miesieczne", arkusz.odczyty_do_bazy(d["odczyty"], hh), "household_id,miesiac")
        linie.append(f"odczyty_miesieczne: wysłano {n}")
    for nazwa in parametry.KOLEJNOSC:
        wiersze = [{**w, "household_id": hh} for w in d.get("parametry", {}).get(nazwa, [])]
        if not wiersze:
            continue
        if nazwa == "faktury":
            z_numerem = [w for w in wiersze if w.get("numer")]
            if z_numerem:
                klient.upsert("faktury", z_numerem, "household_id,numer")
            wyniki = [klient.zapisz_fakture_bez_numeru(w) for w in wiersze if not w.get("numer")]
            linie.append(f"faktury: z numerem {len(z_numerem)}, bez numeru: dodano {wyniki.count('dodano')}, "
                         f"zaktualizowano {wyniki.count('zaktualizowano')}")
        else:
            n = klient.upsert(nazwa, wiersze, parametry.TABELE[nazwa].on_conflict)
            linie.append(f"{nazwa}: wysłano {n}")
    return linie


def main(argv=None) -> int:
    a = argumenty(argv)
    try:
        d = wczytaj(a)
        linie, rozbieznosci = raport_wczytanych(a, d)
    except BladFormatu as e:
        print(f"BŁĄD FORMATU: {e}", file=sys.stderr)
        return 2
    print("\n".join(linie))
    bledne = d["elicznik"].bledne_doby if "elicznik" in d else {}
    if a.dry_run:
        print("\nDRY-RUN: nic nie zapisano.")
        return 1 if (bledne or rozbieznosci) else 0
    if bledne and not a.dopusc_bledne_doby:
        print(f"\nPRZERWANO: {len(bledne)} dób nie dało się przeliczyć — sprawdź format pliku "
              "albo uruchom z --dopusc-bledne-doby.", file=sys.stderr)
        return 2

    from energia.konfiguracja import adres_i_klucz, dane_logowania
    from energia.supabase import BladSupabase, Klient
    url, klucz = adres_i_klucz()
    klient = Klient(url, klucz)
    try:
        klient.zaloguj(*dane_logowania())
        przed = {t: klient.policz(t) for t in TABELE_LICZONE}
        print("\n".join(zapisz(klient, d)))
        po = {t: klient.policz(t) for t in TABELE_LICZONE}
    except BladSupabase as e:
        print(f"BŁĄD SUPABASE: {e}", file=sys.stderr)
        return 3
    print("\nLiczba wierszy (przed → po; przy ponownym uruchomieniu bez zmian):")
    for t in TABELE_LICZONE:
        print(f"  {t}: {przed[t]} → {po[t]}" + ("" if przed[t] == po[t] else f"  (+{po[t] - przed[t]})"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
