"""Porównanie parametrów z bazą (#228): taryfy, faktury i dziennik ustawień edytuje się
w aplikacji, więc import dodaje tylko brakujące wiersze. Istniejące zmienia wyłącznie
z --nadpisz-parametry, i tylko w polach podanych w pliku.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal

from .parametry import KLUCZ_FAKTURY_BEZ_NUMERU, TABELE, opis_klucza

EDYTOWANE_W_APLIKACJI = ("taryfy", "zmiany_ustawien", "faktury")
# miejsca po przecinku jak w kolumnach numeric — baza zaokrągla przy zapisie
SKALA = {"cena_kwh_brutto": 4, "cena_ponad_limit_brutto": 4, "limit_kwh": 1, "kwota_brutto": 2, "zuzycie_kwh": 1}
BEZTERMINOWO = "9999-12-31"


@dataclass
class Roznica:
    id: str
    klucz: str
    zmiany: dict             # pola podane w pliku z inną wartością niż w bazie
    brak_w_pliku: list[str]  # pola wypełnione w bazie, pominięte w pliku — nigdy nie są czyszczone

    def pola(self) -> str:
        return ", ".join([*self.zmiany, *(f"{p} (brak w pliku)" for p in self.brak_w_pliku)])


@dataclass
class Plan:
    tabela: str
    w_bazie: int
    nadpisz: bool
    dodac: list[dict] = field(default_factory=list)
    nadpisac: list[Roznica] = field(default_factory=list)
    pominiete: list[Roznica] = field(default_factory=list)
    nachodzace: list[tuple[str, str]] = field(default_factory=list)  # (taryfa z pliku, okres, na który nachodzi)
    bez_zmian: int = 0


def _norm(tabela: str, kolumna: str, v):
    """Wartość z pliku albo z bazy w postaci do porównania."""
    if v is None:
        return None
    try:
        if kolumna == "parametry":
            return json.loads(json.dumps(v, default=float), parse_float=Decimal)  # z bazy: Decimal, z pliku: float
        if kolumna in SKALA:
            return Decimal(str(v)).quantize(Decimal(1).scaleb(-SKALA[kolumna]), ROUND_HALF_UP)
        if tabela == "zmiany_ustawien" and kolumna in ("od", "do"):
            t = datetime.fromisoformat(v)
            return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError, ArithmeticError):
        return str(v)  # zła wartość w pliku: odrzuci ją baza
    return str(v)


def _klucz(tabela: str, w: dict) -> tuple:
    if tabela == "faktury":
        pola = ("numer",) if w.get("numer") else KLUCZ_FAKTURY_BEZ_NUMERU
    else:
        pola = TABELE[tabela].on_conflict.split(",")[1:]
    return tuple((k, _norm(tabela, k, w.get(k))) for k in pola)


def _okres(w: dict) -> tuple[str, str]:
    return w["od"], w.get("do") or BEZTERMINOWO


def _opis_okresu(w: dict) -> str:
    return f"{w['od']} – {w.get('do') or 'nadal'}"


def _nachodzi(w: dict, inne: list[dict]) -> dict | None:
    od, do = _okres(w)
    kolizje = [x for x in inne if od <= _okres(x)[1] and _okres(x)[0] <= do]
    return min(kolizje, key=_okres, default=None)


def zaplanuj(tabela: str, wiersze: list[dict], w_bazie: list[dict], nadpisz: bool = False) -> Plan:
    plan = Plan(tabela, len(w_bazie), nadpisz)
    baza = {_klucz(tabela, w): w for w in w_bazie}
    stan = {w["id"]: w for w in w_bazie}  # taryfy po nadpisaniu — do sprawdzenia okresów
    nowe = []
    for w in wiersze:
        jest = baza.get(_klucz(tabela, w))
        if jest is None:
            nowe.append(w)
            continue
        rozne = [k for k in sorted(TABELE[tabela].kolumny)
                 if _norm(tabela, k, w.get(k)) != _norm(tabela, k, jest.get(k))]
        if not rozne:
            plan.bez_zmian += 1
            continue
        r = Roznica(jest["id"], opis_klucza(tabela, w), {k: w[k] for k in rozne if k in w},
                    [k for k in rozne if k not in w])
        if not (nadpisz and r.zmiany):
            plan.pominiete.append(r)
            continue
        if tabela == "taryfy":
            po = {**jest, **r.zmiany}
            kolizja = _nachodzi(po, [x for i, x in stan.items() if i != jest["id"]])
            if kolizja:
                plan.nachodzace.append((r.klucz, _opis_okresu(kolizja)))
                continue
            stan[jest["id"]] = po
        plan.nadpisac.append(r)
    zajete = list(stan.values())
    for w in nowe:
        if tabela == "taryfy":
            kolizja = _nachodzi(w, zajete)
            if kolizja:
                plan.nachodzace.append((opis_klucza(tabela, w), _opis_okresu(kolizja)))
                continue
            zajete.append(w)
        plan.dodac.append(w)
    return plan


def raport_planu(plany: list[Plan]) -> list[str]:
    linie = ["", "══ Parametry: porównanie z bazą ══"]
    for p in plany:
        linie.append(f"{p.tabela}: w bazie {p.w_bazie}, do dodania {len(p.dodac)}, do nadpisania {len(p.nadpisac)}, "
                     f"pominięte {len(p.pominiete) + len(p.nachodzace)}, bez zmian {p.bez_zmian}")
        if p.dodac and p.w_bazie:
            linie.append("  UWAGA: w tabeli są już wpisy. Sprawdź, czy dodawane niżej nie zostały w aplikacji usunięte "
                         "albo nie mają tam zmienionej daty lub numeru — import tego nie rozpozna.")
        linie += [f"  DODANIE: {opis_klucza(p.tabela, w)}" for w in p.dodac]
        linie += [f"  NADPISANIE: {r.klucz} — pola: {', '.join(r.zmiany)}"
                  + (f"; bez zmian zostaje: {', '.join(r.brak_w_pliku)} (brak w pliku)" if r.brak_w_pliku else "")
                  for r in p.nadpisac]
        linie += [f"  POMINIĘTO, w bazie jest inaczej: {r.klucz} — pola: {r.pola()}" for r in p.pominiete]
        linie += [f"  POMINIĘTO, okres nachodzi na taryfę {okres}: {klucz}" for klucz, okres in p.nachodzace]
    if any(r.zmiany for p in plany if not p.nadpisz for r in p.pominiete):
        linie.append("Różnice zostają jak w aplikacji. Nadpisanie wartościami z pliku: --nadpisz-parametry "
                     "(najpierw z --dry-run).")
    return linie
