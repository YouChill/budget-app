import { aggregateByCategory, roundTo2 } from './calculations';

// Które limity liczą się w miesiącu i z czym je porównać: jedna reguła dla
// wykresów w Miesiącu i dla Pulpitu.

const wOkresie = (b, okres) => !okres || b.zakres === 'yearly' || b.miesiac == null
  || (Number(b.miesiac) === Number(okres.month) && Number(b.rok) === Number(okres.year));

/**
 * Limity miesiąca `okres` ({ month, year }) razem z wydatkami, których dotyczą.
 * Kategoria może mieć kilka: dla wszystkich (`osoba` pusta, liczy wszystkie wydatki)
 * i dla osób (każdy liczy tylko wydatki swojej osoby). „Wszyscy" są pierwsi.
 * Limity niedodatnie pomijamy, bo nie dają sensownego procentu.
 */
export function limityMiesiaca(transakcje, budgets, okres = null) {
  const sumy = new Map();
  const wydatki = (osoba) => {
    if (!sumy.has(osoba)) {
      const jej = osoba ? transakcje.filter(t => t.osoba === osoba) : transakcje;
      sumy.set(osoba, new Map(aggregateByCategory(jej).map(k => [k.name, k.value])));
    }
    return sumy.get(osoba);
  };
  return (budgets || [])
    .filter(b => wOkresie(b, okres) && Number(b.limit) > 0 && Number.isFinite(Number(b.limit)))
    .map(b => {
      const osoba = b.osoba || '';
      return {
        kategoria: b.kategoria, osoba, limit: Number(b.limit), wydano: wydatki(osoba).get(b.kategoria) ?? 0,
        zrodlo: b.zrodlo ?? null, rocznyLimit: b.rocznyLimit ?? null,
      };
    })
    .sort((a, b) => a.osoba.localeCompare(b.osoba, 'pl'));
}

/**
 * Suma limitów i wydatków, które obejmują. W kategorii z limitem dla wszystkich
 * liczy się tylko on, żeby wydatki osób nie weszły dwa razy. `przekroczone`: każdy
 * limit wykorzystany w całości, bo suma może to ukryć. null = brak limitów.
 */
export function wykorzystanieBudzetow(transakcje, budgets, okres) {
  const limity = limityMiesiaca(transakcje, budgets, okres);
  if (limity.length === 0) return null;
  const wspolne = new Set(limity.filter(l => !l.osoba).map(l => l.kategoria));
  const doSumy = limity.filter(l => !l.osoba || !wspolne.has(l.kategoria));
  const suma = (pole) => roundTo2(doSumy.reduce((s, l) => s + l[pole], 0));
  return {
    wydano: suma('wydano'),
    limit: suma('limit'),
    przekroczone: limity.filter(l => l.wydano >= l.limit).map(l => (l.osoba ? `${l.kategoria} (${l.osoba})` : l.kategoria)),
  };
}
