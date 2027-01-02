// Co przepadłoby przy przeładowaniu strony (#196): otwarte okna, wpisane pola,
// trwające zapisy. Każde miejsce zgłasza się samo i odwołuje, gdy po wszystkim.
// Filtry wstrzymują tylko samoczynne przeładowanie: nie ma czego zapisywać, więc
// „Odśwież" o nie nie pyta (#263).
// Kolejka offline leży w localStorage i przeżywa przeładowanie, więc jej tu nie ma.
const zgloszenia = new Set();
const sluchacze = new Set();
const powiadom = () => sluchacze.forEach(fn => fn());

/**
 * Zgłasza coś niezapisanego (albo filtr); zwraca funkcję, która to odwołuje.
 * `zapis`: żądanie w drodze, o którym uprzedza „Wyloguj” (#280).
 */
export function zglosNiezapisane({ filtr = false, zapis = false } = {}) {
  const zgloszenie = { filtr, zapis };
  zgloszenia.add(zgloszenie);
  powiadom();
  return () => { if (zgloszenia.delete(zgloszenie)) powiadom(); };
}

/** Zgłoszenia tego, co przepadnie, bez filtrów. */
export const niezapisane = () => [...zgloszenia].filter(z => !z.filtr);
export const saNiezapisane = () => niezapisane().length > 0;
/** Czy trwa zapis czegoś innego niż transakcje; te liczy useTransactionActions i kolejka. */
export const trwaInnyZapis = () => [...zgloszenia].some(z => z.zapis);

/** Czy strona może się przeładować sama. */
export const wolnoPrzeladowac = () => zgloszenia.size === 0;

/** Zgłoszenie na czas trwania `zapis` (funkcja zwracająca obietnicę). */
export async function naCzasZapisu(zapis, opcje) {
  const odwolaj = zglosNiezapisane(opcje);
  try {
    return await zapis();
  } finally {
    odwolaj();
  }
}

/**
 * Funkcja zapisująca coś innego niż transakcje: zgłoszona od wywołania do końca, a nie
 * dopiero od wysłania żądania. Obejmuje czekanie na token, odczyty przed zapisem
 * i przerwy między partiami (#321).
 */
export const jakoZapis = (fn) => (...argumenty) => naCzasZapisu(() => fn(...argumenty), { zapis: true });

export function poZmianieNiezapisanych(fn) {
  sluchacze.add(fn);
  return () => sluchacze.delete(fn);
}
