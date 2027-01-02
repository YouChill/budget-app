// Transakcje lat w sessionStorage (widok „Rok") i powiadomienie, że przestały
// być aktualne (#220). Osobno od api.js, bo unieważnia je też aplikacja: po
// zmianie z innego urządzenia i po powrocie sieci.

import { kiedyPytano, pobranaOd } from './chwilaPytania';
import { jestPolaczenie } from './odswiezanieTokenu';

const PREFIKS = 'yearly_transakcje_';
// Id osoby: karta może zmienić konto, a sessionStorage przeżywa przeładowanie (#222).
const klucz = (osoba, rok) => `${PREFIKS}${osoba ?? ''}_${rok}`;
const WAZNOSC_MS = 30 * 60 * 1000; // 30 minut

let wersja = 0;
const sluchacze = new Set();

/** Wersja danych; zapytanie zapamiętuje ją przed wysłaniem i podaje do `zapisz`. */
export const wersjaDanych = () => wersja;

/** Bez sieci także starsze: nie ma skąd wziąć nowszych, a widok ostrzega, że mogą być nieaktualne. */
export function wczytaj(osoba, rok) {
  const dane = sessionStorage.getItem(klucz(osoba, rok));
  const zapisano = sessionStorage.getItem(`${klucz(osoba, rok)}_ts`);
  if (!dane || !zapisano) return null;
  if (jestPolaczenie() && Date.now() - parseInt(zapisano, 10) >= WAZNOSC_MS) return null;
  // Chwila pytania zostaje razem z rokiem: inaczej dawno wysłana zmiana przykryłaby nowsze dane (#243).
  return pobranaOd(JSON.parse(dane), parseInt(zapisano.split('|').at(-1), 10));
}

/** `osoba` z chwili wysłania zapytania. Pomija odpowiedź sprzed ostatniej zmiany danych. */
export function zapisz(osoba, rok, dane, wersjaZapytania) {
  if (wersjaZapytania !== wersja) return;
  try {
    sessionStorage.setItem(klucz(osoba, rok), JSON.stringify(dane));
    const teraz = Date.now();
    sessionStorage.setItem(`${klucz(osoba, rok)}_ts`, `${teraz}|${kiedyPytano(dane) ?? teraz}`); // zapis|pytanie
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
