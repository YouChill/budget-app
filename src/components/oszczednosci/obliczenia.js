// Miesiąc to zawsze jego pierwszy dzień, 'RRRR-MM-01', więc daty porównuje się jak tekst.

export const RODZAJE = {
  konto: 'Konto', lokata: 'Lokata', obligacje: 'Obligacje', akcje: 'Akcje', etf: 'ETF', fundusz: 'Fundusz',
  zloto: 'Złoto', srebro: 'Srebro', mieszane: 'Mieszane', inne: 'Inne',
};
export const OPAKOWANIA = { ike: 'IKE', ikze: 'IKZE', ppe: 'PPE', ppk: 'PPK' };

export const miesiacDaty = (data) => `${data.slice(0, 7)}-01`;

export function przesun(miesiac, ile) {
  const nr = Number(miesiac.slice(0, 4)) * 12 + Number(miesiac.slice(5, 7)) - 1 + ile;
  return `${Math.floor(nr / 12)}-${String((nr % 12) + 1).padStart(2, '0')}-01`;
}

/** Miesiące od `od` do `doMiesiaca` włącznie, od najnowszego. */
export function miesiaceWstecz(od, doMiesiaca) {
  const lista = [];
  for (let m = doMiesiaca; m >= od; m = przesun(m, -1)) lista.push(m);
  return lista;
}

export const istniejeW = (konto, miesiac) => !konto.zamkniete_od || konto.zamkniete_od > miesiac;

/** Ostatnie saldo konta wpisane do `miesiac` włącznie albo null. `salda` są od najstarszych. */
export const saldoDo = (salda, kontoId, miesiac) =>
  salda.findLast(s => s.konto_id === kontoId && s.miesiac <= miesiac) ?? null;

/**
 * Miesiąc, którego stan pokazujemy: ostatni z jakimkolwiek wpisem. Samo zamknięcie
 * konta też dodaje miesiąc na koniec widoku, ale bez nowych sald byłby to spadek o pieniądze,
 * które pewnie leżą już na innym koncie. Gdy zamknięto wszystkie konta, zostaje zero.
 */
export const ostatniMiesiac = (miesiace) =>
  miesiace.findLast(m => m.konta_z_wpisem > 0 || m.konta === 0) ?? null;

/** Konta w stanie łącznym `miesiac`, ze swoim saldem. Ich suma to `stan` z bazy. */
export const kontaWMiesiacu = (konta, salda, miesiac) => konta
  .filter(k => istniejeW(k, miesiac))
  .map(k => ({ ...k, saldo: saldoDo(salda, k.id, miesiac) }))
  .filter(k => k.saldo);

/** Konta, którym brakuje salda za `miesiac`. Konto z pierwszym saldem później jeszcze wtedy nie istniało. */
export const bezSaldaZa = (konta, salda, miesiac) => konta.filter(k => {
  const jego = salda.filter(s => s.konto_id === k.id);
  return istniejeW(k, miesiac) && (!jego.length || jego[0].miesiac < miesiac) && !jego.some(s => s.miesiac === miesiac);
});

/** Suma w groszach: dodawanie ułamków dziesiętnych gubi ostatni grosz. */
export const sumaSald = (konta) => konta.reduce((s, k) => s + Math.round(k.saldo.saldo * 100), 0) / 100;

/** [{ rodzaj, suma }] od największej. */
export const wedlugRodzaju = (konta) => Object.keys(RODZAJE)
  .map(rodzaj => ({ rodzaj, suma: sumaSald(konta.filter(k => k.rodzaj === rodzaj)), ile: konta.filter(k => k.rodzaj === rodzaj).length }))
  .filter(r => r.ile > 0)
  .sort((a, b) => b.suma - a.suma);
