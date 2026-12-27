import { WSZYSTKO } from './zmianyDanych';

// Import i zatwierdzanie kolejki to setki zdarzeń: czekamy na chwilę ciszy,
// ale przy długiej serii nie dłużej niż 2 s.
export const CISZA_MS = 400;
export const NAJDLUZEJ_MS = 2000;
// Powrót do aplikacji zgłasza się kilkoma zdarzeniami naraz i bywa częsty.
export const ODSTEP_MS = 10_000;
export const ZLACZENIE_MS = 100;

/**
 * Kiedy pobrać dane od nowa (#188). `zmiana` łączy serię zdarzeń z bazy w jedno
 * ogłoszenie zmienionych tabel, `wszystko` ogłasza każdą tabelę, najwyżej raz na
 * ODSTEP_MS (wcześniejsze żądanie czeka, a nie przepada). Gdy `czyWolno()` jest
 * fałszem, nic nie ginie: wystarczy zawołać `wznow`.
 */
export function utworzPlan({ oglos, czyWolno }) {
  const zmienione = new Set();
  let pierwsza = null;
  let terminZmian = Infinity;
  let terminWszystkiego = Infinity;
  let ostatnie = Date.now(); // widoki właśnie się wczytują
  let zegar = null;

  const ustaw = () => {
    clearTimeout(zegar);
    const termin = Math.min(terminZmian, terminWszystkiego);
    if (termin < Infinity) zegar = setTimeout(wykonaj, Math.max(0, termin - Date.now()));
  };
  const wykonaj = () => {
    if (!czyWolno()) return;
    const teraz = Date.now();
    const calosc = terminWszystkiego <= teraz;
    const tabele = calosc ? WSZYSTKO : [...zmienione];
    zmienione.clear();
    pierwsza = null;
    terminZmian = Infinity;
    if (calosc) {
      terminWszystkiego = Infinity;
      ostatnie = teraz;
    }
    ustaw();
    oglos(tabele);
  };

  return {
    zmiana(tabela) {
      const teraz = Date.now();
      zmienione.add(tabela);
      pierwsza ??= teraz;
      terminZmian = Math.min(teraz + CISZA_MS, pierwsza + NAJDLUZEJ_MS);
      ustaw();
    },
    wszystko(za = ZLACZENIE_MS) {
      terminWszystkiego = Math.min(terminWszystkiego, Math.max(Date.now() + za, ostatnie + ODSTEP_MS));
      ustaw();
    },
    wznow: ustaw,
    zamknij() { clearTimeout(zegar); },
  };
}
