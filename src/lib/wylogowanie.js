import { supabase } from './supabase';
import { sprawdzOdswiezanie } from './odswiezanieTokenu';
import { logger } from '../utils/logger';

/**
 * Usuwa sesję z urządzenia, bez sieci. Klucz znika synchronicznie: zamknięcie
 * karty zaraz po kliknięciu nie zostawia sesji, a signOut({ scope: 'local' })
 * nie próbuje najpierw odświeżyć wygasłego tokenu. Bez sesji tylko sprząta
 * i powiadamia inne karty (SIGNED_OUT); trwające odświeżenie tokenu odrzuca
 * swój wynik, a czekające na sieć przerywamy (#258): signOut() czekałby na nie
 * i mógłby trafić dopiero w sesję następnej osoby.
 */
export function usunSesjeZUrzadzenia() {
  localStorage.removeItem(supabase.auth.storageKey);
  sprawdzOdswiezanie();
  return supabase.auth.signOut({ scope: 'local' });
}

/**
 * Unieważnia na serwerze sesje użytkownika tego tokenu. Działa w tle, po
 * wyczyszczeniu urządzenia, i nigdy nie rzuca.
 *
 * Token podaje wywołujący, a nie getSession(): w międzyczasie mógł się
 * zalogować ktoś inny i to jego by wylogowało (#200).
 */
export async function uniewaznijNaSerwerze(token) {
  if (!token || !navigator.onLine) return;
  try {
    const { error } = await supabase.auth.admin.signOut(token, 'global');
    if (error) throw error;
  } catch (err) {
    logger.warn('wylogowanie', 'serwer nie potwierdził wylogowania', err);
  }
}
