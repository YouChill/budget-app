#!/usr/bin/env python3
"""Jednorazowy import historii modułu Prąd (#166).

Źródła (każde opcjonalne — importowane jest to, co podano):
  --elicznik          plik godzinowy eLicznika 2022–2026 (+ --elicznik-godzina)
  --elicznik-surowe   surowe eksporty eLicznika ze Statusem (flaga szacunek)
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

sys.path.insert(0, str(Path(__file__).resolve().parent))

from energia import aquarea, arkusz, elicznik, parametry, raport  # noqa: E402
from energia.czas import SEMANTYKI  # noqa: E402
from energia.pliki import BladFormatu, miesiac  # noqa: E402

TABELE_LICZONE = ["licznik_godzinowy", "pompa_dzienna", "odczyty_miesieczne", "taryfy", "faktury",
                  "inwestycja", "ceny_wegla", "instalacja", "zmiany_ustawien"]


def argumenty(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Import historii modułu Prąd (#166)",
                                formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    p.add_argument("--elicznik", type=Path)
    p.add_argument("--elicznik-godzina", choices=SEMANTYKI,
                   help="czy etykieta godziny w pliku godzinowym to koniec (1–24) czy początek (0–23) godziny")
    p.add_argument("--elicznik-surowe", type=Path, nargs="+", default=[])
    p.add_argument("--surowe-godzina", choices=SEMANTYKI, default="koniec",
                   help="semantyka godziny w surowych eksportach (domyślnie koniec — tak podaje eLicznik)")
    p.add_argument("--szacunek-wzorzec", default=elicznik.DOMYSLNY_WZORZEC_SZACUNKU,
                   help="regex statusu szacunku w surowych eksportach (bez rozróżniania wielkości liter)")
    p.add_argument("--aquarea", type=Path)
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
    if a.elicznik and not a.elicznik_godzina:
        p.error("--elicznik wymaga --elicznik-godzina koniec|poczatek (semantyka kolumny godziny, F1 w #166)")
    if a.elicznik_surowe and not a.elicznik:
        p.error("--elicznik-surowe wymaga --elicznik (flaga szacunek dotyczy godzin z pliku godzinowego)")
    if a.porownaj_elicznik_dziennie and not a.elicznik:
        p.error("--porownaj-elicznik-dziennie wymaga --elicznik")
    if a.porownaj_aquarea and not a.aquarea:
        p.error("--porownaj-aquarea wymaga --aquarea")
    if not any([a.elicznik, a.aquarea, a.arkusz_odczyty, a.parametry]):
        p.error("podaj co najmniej jedno źródło: --elicznik, --aquarea, --arkusz-odczyty, --parametry")
    return a


def wczytaj(a: argparse.Namespace) -> dict:
    d: dict = {}
    if a.elicznik:
        d["elicznik"] = elicznik.wczytaj_godzinowe(a.elicznik, a.elicznik_godzina)
        if a.elicznik_surowe:
            szac, bledne = elicznik.wczytaj_szacunki(a.elicznik_surowe, a.surowe_godzina, a.szacunek_wzorzec)
            elicznik.oznacz_szacunki(d["elicznik"], szac)
            d["surowe_bledne"] = bledne
    if a.aquarea:
        d["aquarea"] = aquarea.wczytaj_dzienne(a.aquarea)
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
        if d.get("surowe_bledne"):
            linie.append(f"Surowe eksporty — doby nieprzeliczone: {len(d['surowe_bledne'])}")
            linie += [f"  {k}: {v}" for k, v in list(sorted(d["surowe_bledne"].items()))[:raport.MAX_LISTA]]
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
        print(f"\nPRZERWANO: {len(bledne)} dób nie dało się przeliczyć — popraw --elicznik-godzina "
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
