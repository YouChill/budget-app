// Edycja zapisuje tylko pola zmienione względem stanu z otwarcia formularza
// (#255), żeby nie cofnąć tego, co w innych polach zmienił w tym czasie ktoś inny.
//
// Zapis to nadal pełna treść transakcji z formularza, a w niej `zmienione`: lista
// pól do wysłania. Bez tej listy (wpis kolejki ze starszej wersji aplikacji)
// wysyłają się wszystkie. Format musi pasować także starszej wersji w drugiej
// karcie albo po wycofaniu:
// - wysyła wszystkie pola z `transakcja`, więc niepełna treść wyzerowałaby resztę;
// - edytując czekający wpis, podmienia całą `transakcja`. Lista trzymana obok niej
//   zostałaby ze starej edycji i nowsza zmiana by przepadła, a tak znika razem z nią.

export const POLA = ['data', 'typ', 'kwota', 'kategoria', 'podkategoria', 'osoba', 'komentarz'];
// Razem, żeby z dwóch edycji nie powstała np. podkategoria spoza kategorii.
const GRUPY = [['data'], ['typ', 'kategoria', 'podkategoria'], ['kwota'], ['osoba'], ['komentarz']];

// Formularz, kolejka i baza zapisują to samo trochę inaczej.
const DO_POROWNANIA = {
  data: (v) => String(v ?? '').slice(0, 10),
  kwota: (v) => Math.abs(Number(v)),
  podkategoria: (v) => v || null,
  osoba: (v) => v || null,
  komentarz: (v) => v || null,
};
const wartosc = (t, pole) => (DO_POROWNANIA[pole] ? DO_POROWNANIA[pole](t[pole]) : t[pole]);
const wybierz = (t, pola) => Object.fromEntries(pola.filter(p => p in t).map(p => [p, t[p]]));

/** Pola, które ma zapisać ta edycja. */
export function polaZapisu(transakcja) {
  const { zmienione } = transakcja;
  const znane = Array.isArray(zmienione) ? POLA.filter(p => zmienione.includes(p)) : [];
  return znane.length > 0 ? znane : POLA;
}

/** Czy to edycja samych zmienionych pól (nie wpis ze starszej wersji). */
export const czyTylkoZmienione = (transakcja) => polaZapisu(transakcja) !== POLA;

/** Sama treść, bez listy zmienionych pól. */
export function tresc({ zmienione: _zmienione, ...reszta }) {
  return reszta;
}

/**
 * Pola, którymi `transakcja` różni się od którejkolwiek z `wersji`: stanu
 * z otwarcia formularza i treści, które mogły się już zapisać.
 */
export function zmienionePola(wersje, transakcja) {
  const inne = (pole) => wersje.some(w => wartosc(w, pole) !== wartosc(transakcja, pole));
  return GRUPY.filter(grupa => grupa.some(inne)).flat();
}

/** Stan transakcji po zapisaniu na nim tej edycji. */
export const poZapisie = (stan, transakcja) => ({ ...stan, ...wybierz(transakcja, polaZapisu(transakcja)) });

/** Ta sama edycja na innym stanie: bierze z niego pola, których nie zmienia. */
export const przenies = (transakcja, stan) => ({
  ...transakcja, ...wybierz(stan, POLA.filter(p => !polaZapisu(transakcja).includes(p))),
});

/** Nowsza edycja zamiast czekającej: zapisuje też to, co zmieniała tamta. */
export function polacz(czekajaca, nowa) {
  if (!czyTylkoZmienione(czekajaca) || !czyTylkoZmienione(nowa)) return tresc(nowa);
  const pola = [...polaZapisu(czekajaca), ...polaZapisu(nowa)];
  return { ...nowa, zmienione: POLA.filter(p => pola.includes(p)) };
}

/** Treść do porównania w całości; null = transakcji nie ma. */
export const trescTransakcji = (t) => (t ? JSON.stringify(POLA.map(p => wartosc(t, p))) : 'brak');

/** Treść do porównania po kawałku: { data, typ, kwota… }, dla całej transakcji albo wskazanych pól. */
export function wartosciGrup(transakcja, pola = POLA) {
  return Object.fromEntries(GRUPY.filter(([p]) => pola.includes(p))
    .map(grupa => [grupa[0], JSON.stringify(grupa.map(p => wartosc(transakcja, p)))]));
}
