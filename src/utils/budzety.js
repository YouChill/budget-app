import { aggregateByCategory, roundTo2 } from './calculations';

// Które limity liczą się w miesiącu: jedna reguła dla wykresów w Miesiącu i dla Pulpitu.

/** Limit na kategorię w `okres` ({ month, year }); roczne (miesiac = null) pasują zawsze. */
export function budzetyKategorii(budgets, okres = null) {
  const mapa = new Map();
  (budgets || []).forEach((b) => {
    if (okres && b.zakres !== 'yearly' && b.miesiac != null
      && (Number(b.miesiac) !== Number(okres.month) || Number(b.rok) !== Number(okres.year))) return;
    if (!mapa.has(b.kategoria)) mapa.set(b.kategoria, b);
  });
  return mapa;
}

/** Tylko dodatni limit pozwala policzyć sensowny procent; inaczej null. */
export function limitBudzetu(budzet) {
  const limit = budzet ? Number(budzet.limit) : NaN;
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

/**
 * Suma limitów miesiąca i wydatków w kategoriach, które mają limit. `przekroczone`:
 * kategorie na limicie albo ponad nim, bo suma może to ukryć. null = brak limitów.
 */
export function wykorzystanieBudzetow(transakcje, budgets, okres) {
  const wydatki = new Map(aggregateByCategory(transakcje).map(k => [k.name, k.value]));
  const limity = [...budzetyKategorii(budgets, okres)]
    .map(([kategoria, b]) => ({ kategoria, limit: limitBudzetu(b), wydano: wydatki.get(kategoria) ?? 0 }))
    .filter(k => k.limit !== null);
  if (limity.length === 0) return null;
  const suma = (pole) => roundTo2(limity.reduce((s, k) => s + k[pole], 0));
  return {
    wydano: suma('wydano'),
    limit: suma('limit'),
    przekroczone: limity.filter(k => k.wydano >= k.limit).map(k => k.kategoria),
  };
}
