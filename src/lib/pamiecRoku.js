// Transakcje lat w sessionStorage (widok „Rok") i powiadomienie, że przestały
// być aktualne (#220). Osobno od api.js, bo unieważnia je też aplikacja: po
// zmianie z innego urządzenia i po powrocie sieci.

const PREFIKS = 'yearly_transakcje_';
const WAZNOSC_MS = 30 * 60 * 1000; // 30 minut

let wersja = 0;
const sluchacze = new Set();

/** Wersja danych; zapytanie zapamiętuje ją przed wysłaniem i podaje do `zapisz`. */
export const wersjaDanych = () => wersja;

export function wczytaj(rok) {
  const dane = sessionStorage.getItem(PREFIKS + rok);
  const zapisano = sessionStorage.getItem(`${PREFIKS}${rok}_ts`);
  if (!dane || !zapisano || Date.now() - parseInt(zapisano, 10) >= WAZNOSC_MS) return null;
  return JSON.parse(dane);
}

/** Pomija odpowiedź na zapytanie sprzed ostatniej zmiany danych. */
export function zapisz(rok, dane, wersjaZapytania) {
  if (wersjaZapytania !== wersja) return;
  try {
    sessionStorage.setItem(PREFIKS + rok, JSON.stringify(dane));
    sessionStorage.setItem(`${PREFIKS}${rok}_ts`, String(Date.now()));
  } catch {
    // sessionStorage pełny — ignoruj
  }
}

/**
 * Usuwa wszystkie lata i powiadamia otwarty widok. Wszystkie, bo pojedyncza
 * operacja może dotyczyć dowolnego roku (przy usuwaniu znamy tylko id).
 */
export function uniewaznij() {
  wersja++;
  try {
    Object.keys(sessionStorage)
      .filter(k => k.startsWith(PREFIKS))
      .forEach(k => sessionStorage.removeItem(k));
  } catch {
    // sessionStorage niedostępny — ignoruj
  }
  sluchacze.forEach(fn => fn());
}

/** Zwraca funkcję wypisującą. */
export function poUniewaznieniu(fn) {
  sluchacze.add(fn);
  return () => { sluchacze.delete(fn); };
}
