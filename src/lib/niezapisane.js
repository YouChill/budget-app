// Co przepadłoby przy przeładowaniu strony (#196): otwarte okna, wpisane pola,
// trwające zapisy. Każde miejsce zgłasza się samo i odwołuje, gdy po wszystkim.
// Filtry wstrzymują tylko samoczynne przeładowanie: nie ma czego zapisywać, więc
// „Odśwież" o nie nie pyta (#263).
// Kolejka offline leży w localStorage i przeżywa przeładowanie, więc jej tu nie ma.
const zgloszenia = new Set();
const sluchacze = new Set();
const powiadom = () => sluchacze.forEach(fn => fn());

/** Zgłasza coś niezapisanego (albo filtr); zwraca funkcję, która to odwołuje. */
export function zglosNiezapisane({ filtr = false } = {}) {
  const zgloszenie = { filtr };
  zgloszenia.add(zgloszenie);
  powiadom();
  return () => { if (zgloszenia.delete(zgloszenie)) powiadom(); };
}

/** Zgłoszenia tego, co przepadnie, bez filtrów. */
export const niezapisane = () => [...zgloszenia].filter(z => !z.filtr);
export const saNiezapisane = () => niezapisane().length > 0;

/** Czy strona może się przeładować sama. */
export const wolnoPrzeladowac = () => zgloszenia.size === 0;

/** Zgłoszenie na czas trwania `zapis` (funkcja zwracająca obietnicę). */
export async function naCzasZapisu(zapis) {
  const odwolaj = zglosNiezapisane();
  try {
    return await zapis();
  } finally {
    odwolaj();
  }
}

export function poZmianieNiezapisanych(fn) {
  sluchacze.add(fn);
  return () => sluchacze.delete(fn);
}
