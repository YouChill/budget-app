// Kto jest teraz zalogowany — synchronicznie (#200). `getSession()` tego nie da:
// czeka na odświeżenie tokenu i po zmianie konta oddaje już sesję następnej
// osoby. Zapis zapamiętuje autora przy starcie i sprawdza go tuż przed wysłaniem.
//
// W obsłudze kliknięcia autora trzeba wziąć przed pierwszym `await` i podać dalej:
// funkcja api wywołana później ustaliłaby już następną osobę.
//
// undefined — nikt nie ustawił (testy bez AuthProvider), null — wylogowany.
let biezacy;
let tokenBiezacego;

export const ustawBiezacego = (id, token = id === undefined ? undefined : null) => {
  biezacy = id;
  tokenBiezacego = token;
};
export const biezacyUzytkownik = () => biezacy;
export const biezacyToken = () => tokenBiezacego;

export const ZMIANA_KONTA = 'ZmianaKonta';

export class ZmianaKonta extends Error {
  constructor() {
    super('Zapis przerwany: w międzyczasie zmieniło się zalogowane konto');
    this.name = ZMIANA_KONTA;
    this.brakSesji = true; // autor nie jest już zalogowany
  }
}

/** Rzuca ZmianaKonta, gdy sesja (`idSesji`) albo zalogowany nie są już autorem. */
export function sprawdzAutora(autor, idSesji) {
  if (autor === undefined) return;
  if (autor !== idSesji || (biezacy !== undefined && biezacy !== autor)) throw new ZmianaKonta();
}

// Ile razy na tym urządzeniu kliknięto „Wyloguj”, także w innej karcie. Kto to robi,
// chce zostawić urządzenie bez swoich danych, więc zapis, który czekał wtedy na
// token, nie może już trafić do niewysłanych; po odmowie serwera musi (#278).
// Klucz w localStorage tylko powiadamia inne karty i od razu znika.
const KLUCZ = 'budzet_wylogowanie';
let wylogowania = 0;
export function zapiszWylogowanie() {
  wylogowania++;
  try {
    localStorage.setItem(KLUCZ, '1');
    localStorage.removeItem(KLUCZ);
  } catch {
    // inne karty się nie dowiedzą
  }
}
window.addEventListener('storage', (e) => {
  if (e.key === KLUCZ && e.newValue) wylogowania++;
});
export const ileWylogowan = () => wylogowania;
