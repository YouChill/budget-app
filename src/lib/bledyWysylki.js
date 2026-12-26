import { czyLimitCzasu } from './limitCzasu';

// Dlaczego zmiana z kolejki offline nie przeszła (#240). Kolejka zapisuje samą
// przyczynę; zdanie dla użytkownika powstaje dopiero przy wyświetlaniu.

const PRZEJSCIOWE = new Set(['siec', 'czas', 'serwer', 'limit', 'sesja']);

/**
 * Przyczyna błędu wysyłki. `httpStatus` nadaje api.js (0 = brak odpowiedzi).
 * Błąd bez statusu powstał u nas (np. uszkodzony wpis), więc ponawianie nic nie da.
 */
export function przyczynaBledu(err) {
  if (err?.brakSesji || err?.httpStatus === 401) return 'sesja';
  if (err?.brakTransakcji) return 'usunieta';
  if (czyLimitCzasu(err)) return 'czas';
  const status = err?.httpStatus;
  if (status === 0) return 'siec';
  if (status === 429) return 'limit';
  if (status === 408 || status >= 500) return 'serwer';
  if (status === 403) return 'uprawnienia';
  if (status === 404) return 'brak';
  if (status === 409) return 'konflikt';
  if (status === 400 || status === 422) return 'dane';
  return 'nieznany';
}

/** Czy zmiana mogła się zapisać mimo błędu. */
export const czyWynikNieznany = (err) => ['siec', 'czas', 'serwer'].includes(przyczynaBledu(err));

/** Serwer odmówił: aplikacja nie ponawia sama, decyduje użytkownik. */
export const czyOdrzucona = (op) => Boolean(op.blad) && !PRZEJSCIOWE.has(op.blad);

export const POWODY = {
  siec: 'Nie udało się połączyć z serwerem. Aplikacja spróbuje ponownie.',
  serwer: 'Serwer chwilowo nie działa. Aplikacja spróbuje ponownie.',
  czas: 'Serwer nie odpowiedział na czas i nie wiadomo, czy zmiana dotarła. Aplikacja spróbuje ponownie, bez zapisywania jej drugi raz.',
  limit: 'Serwer dostał za dużo żądań naraz. Aplikacja spróbuje ponownie za jakiś czas.',
  sesja: 'Serwer nie rozpoznał logowania. Aplikacja spróbuje ponownie. Jeśli to się powtarza, odśwież stronę.',
  uprawnienia: 'Serwer odmówił: to konto nie ma uprawnień do tej zmiany.',
  brak: 'Serwer nie znalazł miejsca, w którym ma zapisać tę zmianę.',
  konflikt: 'Serwer odmówił: zmiana nie zgadza się z tym, co jest już zapisane.',
  dane: 'Serwer odmówił: dane tej transakcji są nieprawidłowe.',
  usunieta: 'Tej transakcji nie ma już w budżecie. Prawdopodobnie usunięto ją na innym urządzeniu.',
  nieznany: 'Zmiany nie udało się wysłać z nieznanego powodu.',
};

/** Powód dla użytkownika; `wczesniejsza` to zmiana tej samej transakcji, na którą ta czeka. */
export function opisPowodu(op, { isOffline = false, wczesniejsza = null } = {}) {
  if (wczesniejsza) {
    return wczesniejsza.action === 'addTransakcja'
      ? 'Czeka, aż wyśle się dodanie tej transakcji.'
      : 'Czeka, aż wyśle się wcześniejsza zmiana tej transakcji.';
  }
  if (czyOdrzucona(op)) return POWODY[op.blad] ?? POWODY.nieznany;
  if (isOffline) return 'Wyśle się, gdy wróci połączenie.';
  return POWODY[op.blad] ?? 'Czeka na wysłanie.';
}
