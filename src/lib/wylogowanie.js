import { supabase } from './supabase';
import { logger } from '../utils/logger';

// Ile czekamy na serwer, zanim wylogujemy samo urządzenie (#200).
export const LIMIT_WYLOGOWANIA_MS = 3000;

const zLimitem = (obietnica, ms) => {
  let zegar;
  const limit = new Promise((_, odrzuc) => {
    zegar = setTimeout(() => odrzuc(new Error(`Brak odpowiedzi w ${ms} ms`)), ms);
  });
  return Promise.race([obietnica, limit]).finally(() => clearTimeout(zegar));
};

async function uniewaznijNaSerwerze() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  const { error } = await supabase.auth.admin.signOut(data.session.access_token, 'global');
  if (error) throw error;
}

/**
 * Unieważnia sesję na serwerze, o ile ten odpowie w limicie. Nigdy nie rzuca.
 *
 * Bez `supabase.auth.signOut()`: ono po błędzie zostawia sesję, a spóźniona
 * odpowiedź usunęłaby sesję osoby, która zalogowała się w międzyczasie. To
 * żądanie dotyczy tylko podanego tokenu i nie rusza stanu przeglądarki.
 */
export async function wylogujNaSerwerze() {
  if (!navigator.onLine) return;
  try {
    await zLimitem(uniewaznijNaSerwerze(), LIMIT_WYLOGOWANIA_MS);
  } catch (err) {
    logger.warn('wylogowanie', 'serwer nie potwierdził wylogowania — wylogowuję urządzenie', err);
  }
}

/**
 * Usuwa sesję z urządzenia, bez sieci. Najpierw sam klucz: przy wygasłym
 * tokenie signOut({ scope: 'local' }) próbowałby go wcześniej odświeżyć, co bez
 * sieci trwa. Bez sesji tylko sprząta i powiadamia inne karty (SIGNED_OUT),
 * a trwające odświeżenie tokenu odrzuca swój wynik.
 */
export async function usunSesjeZUrzadzenia() {
  localStorage.removeItem(supabase.auth.storageKey);
  await supabase.auth.signOut({ scope: 'local' });
}
