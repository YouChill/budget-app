import { kluczTransakcji } from '../services/offlineQueue';
import { poZapisie, tresc } from './zmianyTransakcji';

// Lista z serwera z naniesionymi zmianami z kolejki (#243). Sama lista zostaje taka,
// jaką oddał serwer: gdy zmiana się wyśle albo ktoś ją usunie, nie ma czego cofać.

const wOkresie = (t, { month, year }) => Boolean(t?.data)
  && String(t.data).startsWith(month ? `${year}-${String(month).padStart(2, '0')}-` : `${year}-`);

/**
 * `okres`: { month, year } albo sam { year }. Z `oznacz` zmienione wiersze dostają
 * `niewyslana`: 'dodanie', 'edycja' albo 'usuniecie' (wiersz zostaje na liście,
 * ale nie liczy się do sum, patrz `liczone`). Bez niego usunięte po prostu znikają.
 */
export function nanies(lista, operacje, okres, { oznacz }) {
  if (operacje.length === 0) return lista;
  const wiersze = new Map(lista.map(t => [t.id, t]));
  const ruszone = new Set(operacje.map(kluczTransakcji));
  const wstaw = (id, t, niewyslana) => wiersze.set(id, { ...t, id, ...(oznacz ? { niewyslana } : {}) });
  for (const op of operacje) {
    const id = kluczTransakcji(op);
    const { transakcja } = op.payload;
    const wiersz = wiersze.get(id);
    if (op.action === 'addTransakcja') {
      if (transakcja) wstaw(id, tresc(transakcja), 'dodanie');
    } else if (!wiersz && wOkresie(op.przed, okres)) {
      // Była w tym okresie, a serwer jej już nie ma: usunięto ją na innym urządzeniu.
    } else if (op.action === 'deleteTransakcja') {
      if (wiersz && oznacz && wiersz.niewyslana !== 'dodanie') wstaw(id, wiersz, 'usuniecie');
      else wiersze.delete(id);
    } else if (transakcja) {
      // Edycja mogła ją tu przenieść z innego okresu.
      wstaw(id, poZapisie(wiersz ?? op.przed ?? tresc(transakcja), transakcja), wiersz?.niewyslana ?? 'edycja');
    }
  }
  return [...wiersze.values()].filter(t => !ruszone.has(t.id) || wOkresie(t, okres));
}

// Kiedy wysłano pytanie o listę. Zmiana, która dotarła później, może w niej być albo nie;
// naniesiona drugi raz niczego nie psuje, a pominięta zaniżyłaby sumę.
const poczatki = new WeakMap();
/** Zapamiętuje, że `lista` to odpowiedź na pytanie z chwili `od` (performance.now()). */
export function pobranaOd(lista, od) {
  if (lista) poczatki.set(lista, od);
  return lista;
}
/** Zmiany z `wyslane` ([{ op, czas }]), których lista może jeszcze nie mieć. */
export const mozeBrakowac = (lista, wyslane) =>
  wyslane.filter(({ czas }) => czas >= (poczatki.get(lista) ?? Infinity)).map(({ op }) => op);

/** Wiersze, które wchodzą do sum: bez tych, które czekają na usunięcie. */
export const liczone = (lista) => lista.filter(t => t.niewyslana !== 'usuniecie');
