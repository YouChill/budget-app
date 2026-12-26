// Kategorie i osoby z ostatniego połączenia, dla formularza transakcji po
// starcie bez sieci (#237). Jeden wpis na urządzenie, podpisany id osoby:
// następna go nie odczyta, a jej pierwszy zapis albo logowanie usuwa go.
// Kasuje go też koniec sesji (AuthContext). Brak sieci nie kończy sesji.

const KLUCZ = 'budzet_slowniki';

const odczytaj = () => {
  try {
    return JSON.parse(localStorage.getItem(KLUCZ));
  } catch {
    return null;
  }
};

/** { kategorie, osoby } zapisane dla `osoba` albo null. */
export function wczytajSlowniki(osoba) {
  const wpis = odczytaj();
  if (!osoba || wpis?.osoba !== osoba || !wpis.kategorie || !Array.isArray(wpis.osoby)) return null;
  return { kategorie: wpis.kategorie, osoby: wpis.osoby };
}

/** Bez zalogowanej osoby nic nie zapisuje (spóźniona odpowiedź po wylogowaniu). */
export function zapiszSlowniki(osoba, { kategorie, osoby }) {
  if (!osoba) return;
  try {
    localStorage.setItem(KLUCZ, JSON.stringify({ osoba, kategorie, osoby }));
  } catch {
    // Brak miejsca: starszy wpis zostaje, formularz i tak uprzedza, że może być nieaktualny.
  }
}

export function usunSlowniki() {
  try { localStorage.removeItem(KLUCZ); } catch { /* localStorage niedostępny */ }
}

/** Po zalogowaniu `osoba`: usuwa to, co zostało po kimś innym. */
export function usunCudzeSlowniki(osoba) {
  const wpis = odczytaj();
  if (wpis && wpis.osoba !== osoba) usunSlowniki();
}
