"""Raport importu (dry-run i po zapisie): sumy miesięczne, dziury, szacunki,
porównanie z zakładkami arkusza. Tylko liczby — wynik trafia do terminala,
nie do repo."""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal

from .aquarea import WynikAquarea
from .arkusz import DzienArkusza, MiesiacAquarea, WynikOdczytow
from .czas import GODZINA, godzin_w_dobie, godzina_cest_jesienia, lokalna_doba
from .elicznik import BILANSOWANIE_OD, STATUS_ODCZYTU, SzacunkiArkusza, WynikElicznika

TOLERANCJA_DZIEN = Decimal("0.1")       # kWh/dzień (kryteria akceptacji #166)
TOLERANCJA_MIESIAC_AQUAREA = Decimal("1")  # zakładka Aquarea ma liczby całkowite
MAX_LISTA = 15
PROG_UDZIALU = Decimal("0.05")  # powyżej: to nie pojedyncze przypadki, tylko zły plik albo kolumna


def _s(x: Decimal | None) -> str:
    return "—" if x is None else f"{x:.1f}".replace(".", ",")


def _suma(xs) -> Decimal | None:
    xs = [x for x in xs if x is not None]
    return sum(xs, Decimal(0)) if xs else None


def _lista(xs, fmt=str) -> str:
    xs = list(xs)
    tekst = ", ".join(fmt(x) for x in xs[:MAX_LISTA])
    return tekst + (f" … (+{len(xs) - MAX_LISTA})" if len(xs) > MAX_LISTA else "")


def _wiersze(xs: list[str], limit: int = MAX_LISTA) -> list[str]:
    return ["  " + x for x in xs[:limit]] + ([f"  … (+{len(xs) - limit})"] if len(xs) > limit else [])


def _linie_wiecej(puste: list[str], jesien: list[str] | None = None) -> list[str]:
    """Kategoria „import ma więcej niż arkusz” — nie wchodzi do rozbieżności ani kodu wyjścia."""
    opis = f"puste w arkuszu, w imporcie wartość ≠ 0: {len(puste)}"
    if jesien is not None:
        opis += f"; jesienna godzina CEST dodana z surowego eksportu: {len(jesien)}"
    return ([f"Import ma więcej niż arkusz (nie liczone do rozbieżności): {len(puste) + len(jesien or [])} ({opis})"]
            + ["  " + x for x in (jesien or []) + puste])  # pełna lista


def _puste_kolumny(puste: Counter, porownane: Counter, okres: str) -> list[str]:
    """Kolumny arkusza puste zbyt często, żeby uznać je za „import ma więcej”."""
    return [f"{k}: puste w arkuszu {n} z {porownane[k]} {okres}, dla których import ma wartość "
            f"— niewypełniona albo źle wyeksportowana kolumna?"
            for k, n in puste.items() if n > PROG_UDZIALU * porownane[k]]


def kontrola_scalania(wynik: WynikElicznika) -> list[str]:
    """Rozbieżność, gdy surowe eksporty zmieniły zbyt wiele godzin pliku połączonego."""
    x, y = wynik.z_surowych_nadpisane, wynik.z_surowych_wspolne
    if x <= PROG_UDZIALU * y:
        return []
    return [f"surowe eksporty zmieniły {x} z {y} wspólnych godzin (> 5%) — możliwe przesunięcie godzin w dobie "
            "(sprawdź --elicznik-godzina)"]


def _okres(od: date, do: date) -> str:
    return f"{od}" if od == do else f"{od}…{do}"


def _zakresy_dat(dni: list[date]) -> list[str]:
    wynik, start, prev = [], None, None
    for d in sorted(dni):
        if start is None:
            start = prev = d
        elif d == prev + timedelta(days=1):
            prev = d
        else:
            wynik.append(_okres(start, prev))
            start = prev = d
    if start is not None:
        wynik.append(_okres(start, prev))
    return wynik


def dziury(ody: list[datetime]) -> list[tuple[datetime, datetime, int]]:
    """Brakujące godziny między kolejnymi odczytami: (od, do, liczba godzin)."""
    wynik = []
    for a, b in zip(ody, ody[1:]):
        if b - a > GODZINA:
            wynik.append((a + GODZINA, b - GODZINA, int((b - a) / GODZINA) - 1))
    return wynik


def powtorzone_doby(wynik: WynikElicznika) -> list[tuple[date, date]]:
    """Doby o identycznym profilu godzinowym poboru jak wcześniejsza doba
    (charakterystyczne dla szacunków Taurona — bloki powtarzających się dni)."""
    profile: dict[date, list] = defaultdict(list)
    for g in wynik.godziny:
        profile[lokalna_doba(g.od)].append(g.pobor)
    pierwsze: dict[tuple, date] = {}
    pary = []
    for d in sorted(profile):
        p = tuple(profile[d])
        if None in p or not any(p):
            continue
        if p in pierwsze:
            pary.append((d, pierwsze[p]))
        else:
            pierwsze[p] = d
    return pary


def dzienne_sumy(wynik: WynikElicznika) -> dict[date, dict]:
    doby: dict[date, dict] = defaultdict(lambda: defaultdict(list))
    for g in wynik.godziny:
        d = doby[lokalna_doba(g.od)]
        for k in ("pobor", "oddanie", "pobor_bil", "oddanie_bil"):
            d[k].append(getattr(g, k))
        d["szacunek"].append(g.szacunek)
    return {dz: {**{k: _suma(v[k]) for k in ("pobor", "oddanie", "pobor_bil", "oddanie_bil")},
                 "godzin": len(v["pobor"]), "szacunek": sum(v["szacunek"])}
            for dz, v in doby.items()}


def _linie_szacunkow_arkusza(s: SzacunkiArkusza) -> list[str]:
    linie = [f"Szacunki z arkusza (godziny bez surowego eksportu): dób pełnych {len(s.pelne)}, "
             f"częściowych {len(s.czesciowe)}; godzin według arkusza: {s.godzin_w_arkuszu:f}, "
             f"godzin oznaczonych: {s.oznaczone_godziny}"]
    if not s.godzin_w_arkuszu:
        linie.append("  UWAGA: żadna doba w arkuszu nie ma godzin szacowanych > 0 — sprawdź kolumnę „Godzin szacowanych…”")
    if s.czesciowe:  # pełna lista — te doby mają więcej godzin szacunku, niż podaje arkusz
        linie.append("  Doby częściowe (nie wiadomo, które godziny; oznaczono wszystkie spoza surowego eksportu): "
                     + ", ".join(f"{d} (arkusz {n:f} h, oznaczono {s.oznaczone_w_dobie[d]} h)"
                                 for d, n in s.czesciowe.items()))
    if s.z_surowych:
        linie.append(f"  W całości z surowego eksportu (status z eksportu, arkusz pominięty): {len(s.z_surowych)}: "
                     + ", ".join(_zakresy_dat(s.z_surowych)))
    if s.bez_wierszy:
        linie.append(f"  Szacunek w arkuszu, brak doby w imporcie: {len(s.bez_wierszy)}: "
                     + ", ".join(_zakresy_dat(s.bez_wierszy)))
    return linie


def raport_elicznik(wynik: WynikElicznika) -> list[str]:
    g = wynik.godziny
    linie = ["", "══ eLicznik (energia.licznik_godzinowy) ══",
             f"Godzin do zapisu: {len(g)}; szacunek: {sum(x.szacunek for x in g)}; "
             f"pobór NULL: {sum(x.pobor is None for x in g)}; pobór po bil. NULL: {sum(x.pobor_bil is None for x in g)}"]
    if g:
        linie.append(f"Zakres: {g[0].od.isoformat()} … {g[-1].od.isoformat()} (UTC, początek godziny)")
    mies: dict[date, list] = defaultdict(list)
    for x in g:
        d = lokalna_doba(x.od)
        mies[d.replace(day=1)].append(x)
    linie.append("Miesiąc  | pobór | oddanie | pobór bil. | oddanie bil. | godzin | NULL pob. | szacunek")
    for m in sorted(mies):
        xs = mies[m]
        linie.append(f"{m:%Y-%m}  | {_s(_suma(x.pobor for x in xs))} | {_s(_suma(x.oddanie for x in xs))} | "
                     f"{_s(_suma(x.pobor_bil for x in xs))} | {_s(_suma(x.oddanie_bil for x in xs))} | {len(xs)} | "
                     f"{sum(x.pobor is None for x in xs)} | {sum(x.szacunek for x in xs)}")
    dz = dziury([x.od for x in g])
    linie.append(f"Dziury (brak wierszy): {len(dz)}, razem {sum(n for *_, n in dz)} h"
                 + (": " + _lista(dz, lambda t: f"{t[0]:%Y-%m-%d %H:%M}Z+{t[2]}h") if dz else ""))
    if wynik.bledne_doby:
        linie.append(f"BŁĘDNE DOBY (pominięte, sprawdź semantykę godzin F1): {len(wynik.bledne_doby)}")
        linie += [f"  {d}: {p}" for d, p in list(sorted(wynik.bledne_doby.items()))[:MAX_LISTA]]
    linie.append(f"Doby bez odczytu (pobór i oddanie = 0 przy bil. > 0 → NULL): {len(wynik.doby_bez_odczytu)}"
                 + (": " + _lista(_zakresy_dat(wynik.doby_bez_odczytu)) if wynik.doby_bez_odczytu else ""))
    linie.append(f"Doby samych zer (pobór, oddanie i obie po bil. = 0 przez całą dobę → wszystkie NULL): "
                 f"{len(wynik.doby_same_zera)}"
                 + (": " + _lista(_zakresy_dat(wynik.doby_same_zera)) if wynik.doby_same_zera else ""))
    linie.append(f"Godzin z wartościami po bil. przed {date(2022, 4, 1)} → NULL: {wynik.bil_wyzerowane_przed}")
    if wynik.statusy:
        linie.append("Statusy w surowych eksportach (wiersze): " +
                     ", ".join(f"„{k}”: {v}" for k, v in sorted(wynik.statusy.items())))
        nieznane = [k for k in wynik.statusy if k != STATUS_ODCZYTU]
        if nieznane:
            linie.append(f"UWAGA: statusy inne niż „{STATUS_ODCZYTU}” (liczone jako szacunek): {nieznane}")
    if wynik.z_surowych_wspolne or wynik.z_surowych_dodane:
        linie.append(f"Scalanie z surowymi eksportami: zmienionych {wynik.z_surowych_nadpisane} z "
                     f"{wynik.z_surowych_wspolne} wspólnych godzin, "
                     f"dodanych (np. zgubiona godzina CEST jesienią) {wynik.z_surowych_dodane}")
    niepelne = sorted(d for d, n in Counter(lokalna_doba(x.od) for x in g).items() if n < godzin_w_dobie(d))
    if niepelne:
        linie.append(f"Doby niepełne (mniej godzin niż długość doby; jesienią w pliku godzinowym brak godziny CEST): "
                     f"{len(niepelne)}: " + _lista(_zakresy_dat(niepelne)))
    if wynik.konflikty_wartosci:
        linie.append(f"Godzin×rodzaj z różnymi wartościami w kilku plikach (wygrał odczyt / nowszy plik): {wynik.konflikty_wartosci}")
    if wynik.szacunki_bez_godziny:
        linie.append(f"Szacunki z surowych eksportów bez godziny w pliku godzinowym: {wynik.szacunki_bez_godziny}")
    szac_dni = sorted({lokalna_doba(x.od) for x in g if x.szacunek})
    linie.append(f"Dni z szacunkiem: {len(szac_dni)}" + (": " + _lista(_zakresy_dat(szac_dni)) if szac_dni else ""))
    if wynik.szacunki_arkusza is not None:
        linie += _linie_szacunkow_arkusza(wynik.szacunki_arkusza)
    pow_ = powtorzone_doby(wynik)
    linie.append(f"Doby z profilem identycznym jak wcześniejsza (podejrzenie szacunku): {len(pow_)}"
                 + (": " + _lista(pow_, lambda p: f"{p[0]}={p[1]}") if pow_ else ""))
    return linie


def raport_aquarea(wynik: WynikAquarea) -> list[str]:
    linie = ["", "══ Aquarea (energia.pompa_dzienna) ══",
             f"Dni do zapisu: {len(wynik.dni)}; pominięte przed 2023-01-25: {wynik.pominiete_przed}; "
             f"pominięte przyszłe / bez danych na końcu pliku: {wynik.pominiete_przyszle}",
             "Miesiąc  | ogrzewanie | CWU | dni | dni NULL"]
    mies: dict[date, list] = defaultdict(list)
    for d in wynik.dni:
        mies[d.data.replace(day=1)].append(d)
    for m in sorted(mies):
        xs = mies[m]
        linie.append(f"{m:%Y-%m}  | {_s(_suma(x.ogrzewanie for x in xs))} | {_s(_suma(x.cwu for x in xs))} | "
                     f"{len(xs)} | {sum(x.ogrzewanie is None and x.cwu is None for x in xs)}")
    linie.append(f"Przerwy chmury (same zera i pusta temperatura albo dzień przylegający → NULL): {len(wynik.wyzerowane_przerwy)}"
                 + (": " + _lista(_zakresy_dat(wynik.wyzerowane_przerwy)) if wynik.wyzerowane_przerwy else ""))
    linie.append(f"Podejrzane zera (z temperaturą, bez przyległej przerwy; zostaje 0, do sprawdzenia): {len(wynik.podejrzane_zera)}"
                 + (": " + _lista(_zakresy_dat(wynik.podejrzane_zera)) if wynik.podejrzane_zera else ""))
    linie.append(f"Dni z danymi pompy bez temperatury: {len(wynik.bez_temperatury)}"
                 + (": " + _lista(_zakresy_dat(wynik.bez_temperatury)) if wynik.bez_temperatury else ""))
    obecne = {d.data for d in wynik.dni}
    if obecne:
        brak = [wynik.dni[0].data + timedelta(days=i)
                for i in range((wynik.dni[-1].data - wynik.dni[0].data).days + 1)]
        brak = [d for d in brak if d not in obecne]
        linie.append(f"Brakujące dni: {len(brak)}" + (": " + _lista(_zakresy_dat(brak)) if brak else ""))
    return linie


def raport_odczyty(wynik: WynikOdczytow) -> list[str]:
    linie = ["", "══ Odczyty miesięczne (energia.odczyty_miesieczne) ══",
             f"Miesięcy do zapisu: {len(wynik.odczyty)}; pominięte (po okresie sprzed eLicznika): {wynik.pominiete_po}",
             "Rok  | pobór | produkcja | oddanie | miesięcy"]
    lata: dict[int, list] = defaultdict(list)
    for o in wynik.odczyty:
        lata[o.miesiac.year].append(o)
    for r in sorted(lata):
        xs = lata[r]
        linie.append(f"{r} | {_s(_suma(x.pobor for x in xs))} | {_s(_suma(x.produkcja for x in xs))} | "
                     f"{_s(_suma(x.oddanie for x in xs))} | {len(xs)}")
    if wynik.niezgodna_autokonsumpcja:
        linie.append(f"Autokonsumpcja ≠ produkcja − oddanie: {len(wynik.niezgodna_autokonsumpcja)}: "
                     + _lista(wynik.niezgodna_autokonsumpcja, lambda t: f"{t[0]:%Y-%m} ({_s(t[1])} vs {_s(t[2])})"))
    return linie


def porownaj_elicznik(wynik: WynikElicznika, aquarea: WynikAquarea | None,
                      arkusz: dict[date, DzienArkusza]) -> tuple[list[str], int]:
    """Dzienne sumy z importu vs zakładka „eLicznik dziennie” (tolerancja 0,1 kWh/dzień)."""
    nasze = dzienne_sumy(wynik)
    pompa = {d.data: d for d in aquarea.dni} if aquarea else {}
    roznice: list[str] = []
    # NULL w imporcie przy 0 w arkuszu jest oczekiwane tylko tam, gdzie NULL nadała reguła:
    # wszystkie cztery — doby samych zer; pobór/oddanie — doby bez odczytu;
    # po bilansowaniu — przed 1.04.2022; pompa — przerwy chmury.
    oczekiwane: list[str] = []
    wiecej_puste: list[str] = []   # import ma więcej: w arkuszu pusto
    wiecej_jesien: list[str] = []  # import ma więcej: godzina CEST zgubiona w F1, dodana z F2
    bez_odczytu = set(wynik.doby_bez_odczytu)
    same_zera = set(wynik.doby_same_zera)
    s = wynik.szacunki_arkusza
    ze_statusem = wynik.doby_z_surowych - (set(s.pelne) | set(s.czesciowe) if s else set())
    dodane = {g.od: g for g in wynik.godziny if g.od in wynik.godziny_dodane}
    przerwy = set(aquarea.wyzerowane_przerwy) if aquarea else set()
    pola = [("pobor", "pobor"), ("oddanie", "oddanie"), ("pobor_bil", "pobor_bil"), ("oddanie_bil", "oddanie_bil")]

    def z_reguly(d, nazwa) -> bool:
        if nazwa in ("pobor", "oddanie"):
            return d in bez_odczytu or d in same_zera
        if nazwa in ("pobor_bil", "oddanie_bil"):
            return d < BILANSOWANIE_OD or d in same_zera
        return d in przerwy  # pompa

    def z_godziny_jesiennej(d, nazwa, x, y) -> bool:
        """Czy cała różnica to dodana godzina CEST (w tolerancji zaokrągleń arkusza)."""
        g = dodane.get(godzina_cest_jesienia(d))
        v = getattr(g, nazwa, None)  # pompa nie ma godzin
        return None not in (v, x, y) and abs((x - y) - v) <= TOLERANCJA_DZIEN

    puste: Counter = Counter()      # kolumna → dni z pustą komórką przy wartości w imporcie
    porownane: Counter = Counter()  # kolumna → dni z wartością w imporcie

    def sprawdz(d, nazwa, x, y):
        porownane[nazwa] += bool(x)
        if x is None and y == 0 and z_reguly(d, nazwa):
            oczekiwane.append(f"{d}: {nazwa} import — (NULL) / arkusz 0")
        elif (x is None) != (y is None) or (x is not None and abs(x - y) > TOLERANCJA_DZIEN):
            opis = f"{d}: {nazwa} import {_s(x)} ≠ arkusz {_s(y)}"
            if y is None and x != 0:
                wiecej_puste.append(opis)
                puste[nazwa] += 1
            elif z_godziny_jesiennej(d, nazwa, x, y):
                wiecej_jesien.append(opis)
            else:
                roznice.append(opis)

    for d in sorted(set(nasze) | set(arkusz)):
        a, n = arkusz.get(d), nasze.get(d)
        if a is None or n is None:
            roznice.append(f"{d}: dzień tylko w {'imporcie' if a is None else 'arkuszu'}")
            continue
        for p_n, p_a in pola:
            sprawdz(d, p_n, n[p_n], getattr(a, p_a))
        # status szacunku znany tylko dla dób pokrytych surowym eksportem; flagi nadanej
        # z arkusza nie porównujemy z arkuszem
        if d in ze_statusem and a.godzin_szacowanych is not None and a.godzin_szacowanych != n["szacunek"]:
            roznice.append(f"{d}: godzin szacunku import {n['szacunek']} ≠ arkusz {a.godzin_szacowanych}")
        if pompa and d in pompa:
            for p, y in (("ogrzewanie", a.ogrzewanie), ("cwu", a.cwu)):
                sprawdz(d, f"pompa {p}", getattr(pompa[d], p), y)
    roznice = _puste_kolumny(puste, porownane, "dni") + roznice
    bez_statusu = sum(1 for d in nasze if d in arkusz and d not in ze_statusem)
    linie = ["", "══ Porównanie z zakładką „eLicznik dziennie” (tolerancja 0,1 kWh/dzień) ══",
             f"Dni w arkuszu: {len(arkusz)}, w imporcie: {len(nasze)}; rozbieżności: {len(roznice)}"]
    linie += _wiersze(roznice, MAX_LISTA * 3)
    linie += _linie_wiecej(wiecej_puste, wiecej_jesien)
    linie.append(f"Oczekiwane (NULL z reguł #166 w imporcie, 0 w arkuszu — nie liczone do rozbieżności): {len(oczekiwane)}")
    linie += _wiersze(oczekiwane)
    if bez_statusu:
        linie.append(f"Dni bez surowego eksportu (godzin szacunku nie porównano): {bez_statusu}")
    return linie, len(roznice)


def porownaj_aquarea(wynik: WynikAquarea, arkusz: dict[date, MiesiacAquarea]) -> tuple[list[str], int]:
    """Miesięczne sumy pompy vs zakładka „Aquarea” (liczby całkowite → tolerancja 1 kWh)."""
    mies: dict[date, list] = defaultdict(list)
    for d in wynik.dni:
        mies[d.data.replace(day=1)].append(d)
    roznice: list[str] = []
    wiecej: list[str] = []
    puste: Counter = Counter()
    porownane: Counter = Counter()
    for m in sorted(set(mies) | set(arkusz)):
        a = arkusz.get(m)
        if a is None or m not in mies:
            roznice.append(f"{m:%Y-%m}: miesiąc tylko w {'imporcie' if a is None else 'arkuszu'}")
            continue
        for p in ("ogrzewanie", "cwu"):
            x, y = _suma(getattr(d, p) for d in mies[m]), getattr(a, p)
            porownane[p] += bool(x)
            if (x is None) != (y is None) or (x is not None and abs(x - y) > TOLERANCJA_MIESIAC_AQUAREA):
                tylko_import = y is None and x != 0
                puste[p] += tylko_import
                (wiecej if tylko_import else roznice).append(f"{m:%Y-%m}: {p} import {_s(x)} ≠ arkusz {_s(y)}")
    roznice = _puste_kolumny(puste, porownane, "miesięcy") + roznice
    linie = ["", "══ Porównanie z zakładką „Aquarea” (tolerancja 1 kWh/miesiąc) ══",
             f"Miesięcy w arkuszu: {len(arkusz)}, w imporcie: {len(mies)}; rozbieżności: {len(roznice)}"]
    linie += _wiersze(roznice, MAX_LISTA * 3)
    linie += _linie_wiecej(wiecej)
    return linie, len(roznice)
