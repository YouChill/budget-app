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

export class ZmianaKonta extends Error {
  constructor() {
    super('Zapis przerwany: w międzyczasie zmieniło się zalogowane konto');
    this.name = 'ZmianaKonta';
    this.brakSesji = true; // autor nie jest już zalogowany
  }
}

/** Rzuca ZmianaKonta, gdy sesja (`idSesji`) albo zalogowany nie są już autorem. */
export function sprawdzAutora(autor, idSesji) {
  if (autor === undefined) return;
  if (autor !== idSesji || (biezacy !== undefined && biezacy !== autor)) throw new ZmianaKonta();
}
