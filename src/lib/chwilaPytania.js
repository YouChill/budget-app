// Kiedy zapytano serwer o daną listę (Date.now()). Zmiana, która dotarła później,
// może w niej być albo nie: naniesiona drugi raz niczego nie psuje, a pominięta
// zaniżyłaby sumę (#243). Liczy się chwila pytania, a nie odpowiedzi.
const chwile = new WeakMap();

/** Zapamiętuje, że `lista` to odpowiedź na pytanie z chwili `od`; zwraca tę listę. */
export function pobranaOd(lista, od) {
  if (lista) chwile.set(lista, od);
  return lista;
}
export const kiedyPytano = (lista) => chwile.get(lista);
