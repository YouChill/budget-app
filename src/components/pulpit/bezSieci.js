import { brakPolaczenia } from '../../lib/bladPobrania';
import { brakTylkoTokenu, sprawdzOdswiezanie } from '../../lib/odswiezanieTokenu';

/** `brak` kafelka, który bez sieci nic nie pokaże. Gdy nie odpowiada samo logowanie, ponowienie ma sens. */
export const bezSieci = (tekst) => (brakTylkoTokenu()
  ? { tekst: brakPolaczenia(), onPonow: sprawdzOdswiezanie }
  : { tekst: `${tekst} ${brakPolaczenia()}` });
