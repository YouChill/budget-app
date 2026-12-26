import { lazy } from 'react';
import BladWczytania from './BladWczytania';
import { wolnoPrzeladowac } from '../lib/niezapisane';
import { pierwszaProba, przeladujStrone, zapomnijProbe } from '../lib/przeladowanie';
import { jestSiec } from '../lib/siec';
import { logger } from '../utils/logger';

const klucz = (nazwa) => `widok:${nazwa}`;

/**
 * Wczytuje widok, a gdy się nie uda (po wdrożeniu starego pliku już nie ma,
 * #196), raz przeładowuje stronę. Jeśli to nie pomoże, nie ma sieci albo coś by
 * przepadło, w miejscu widoku jest wyjaśnienie. Próba liczy się od nowa dopiero
 * po udanym wczytaniu tego widoku, więc pętla nie powstanie.
 */
export async function wczytajWidok(nazwa, wczytaj) {
  try {
    const modul = await wczytaj();
    zapomnijProbe(klucz(nazwa));
    return modul;
  } catch (err) {
    logger.error('App', `nie udało się wczytać widoku ${nazwa}:`, err);
    const siec = await jestSiec();
    if (siec && wolnoPrzeladowac() && pierwszaProba(klucz(nazwa))) {
      przeladujStrone();
      return new Promise(() => {}); // do przeładowania zostaje „Ładowanie…"
    }
    return { default: () => <BladWczytania siec={siec} /> };
  }
}

/** `lazy` z obsługą błędu wczytania. */
export const leniwy = (nazwa, wczytaj) => lazy(() => wczytajWidok(nazwa, wczytaj));
