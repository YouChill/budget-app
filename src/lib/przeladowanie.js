// Osobny moduł, bo jsdom nie pozwala podmienić location.reload w testach.
export const przeladujStrone = () => window.location.reload();

// Chrome wywołuje słuchaczy `beforeunload` w kolejności dodania, bez względu na
// `capture`, więc ten musi być pierwszy: od wczytania modułu.
let bezPytania = false;
window.addEventListener('beforeunload', (e) => { if (bezPytania) e.stopImmediatePropagation(); });

/** Po zgodzie na utratę zmian: bez drugiego pytania, tym razem przeglądarki. */
export function przeladujMimoZmian() {
  bezPytania = true;
  przeladujStrone();
}

/**
 * Najwyżej jedno automatyczne przeładowanie z danego powodu w tej karcie.
 * Bez sessionStorage nie da się tego dopilnować, więc nie ma żadnego.
 */
export function pierwszaProba(klucz, wartosc = '1') {
  try {
    if (sessionStorage.getItem(klucz) === wartosc) return false;
    sessionStorage.setItem(klucz, wartosc);
    return true;
  } catch {
    return false;
  }
}

export function zapomnijProbe(klucz) {
  try {
    sessionStorage.removeItem(klucz);
  } catch {
    // brak dostępu do pamięci: nie było też czego zapamiętać
  }
}
