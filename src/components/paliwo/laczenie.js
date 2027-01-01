import { naGrosze } from '../../lib/odciski';
import { formatCurrency } from '../../utils/calculations';

// Łączenie tankowań z wydatkami (#290). Kaskada z lib/parowanie.js dotyczy wierszy wyciągu
// i faktur, więc stąd bierzemy tylko jej zasadę: pewna jest para, w której obie strony mają
// dokładnie jednego kandydata. Nic nie łączy się samo.

// Bank księguje płatność kartą do kilku dni później; dzień wcześniej to pomyłka we wpisie.
const OKNO = { przed: 1, po: 5 };
// Ręcznie można wybrać z szerszego okresu.
export const OKNO_RECZNE = { przed: 7, po: 14 };

const DZIEN = 86_400_000;
const nrDnia = (data) => Date.parse(`${data}T00:00:00Z`) / DZIEN;
export const przesunDni = (data, ile) => new Date((nrDnia(data) + ile) * DZIEN).toISOString().slice(0, 10);

/** Ta sama kwota co do grosza; przy rachunku podzielonym pasuje też kwota sprzed podziału. */
const kwoty = (w) => [w.kwota, w.kwota_pelna].filter(k => k != null);
const taSamaKwota = (t, w) => kwoty(w).some(k => naGrosze(k) === naGrosze(t.kwota_paragonu));
const pasuje = (t, w) => {
  const dni = nrDnia(w.data) - nrDnia(t.data);
  return dni >= -OKNO.przed && dni <= OKNO.po && taSamaKwota(t, w);
};

/**
 * `tankowania` od najnowszych, `wydatki` na paliwo. Zwraca:
 *   pary        – [{ tankowanie, wydatek }] jednoznaczne, do połączenia jednym kliknięciem
 *   tankowania  – pozostałe bez wydatku: [{ tankowanie, kandydaci }]
 *   wydatki     – pozostałe bez tankowania, od pierwszego wpisanego tankowania; wcześniejsze
 *                 pochodzą sprzed prowadzenia listy i nie ma z czym ich połączyć
 */
export function doPolaczenia(tankowania, wydatki) {
  if (!tankowania.length) return { pary: [], tankowania: [], wydatki: [] };
  const polaczone = new Set(tankowania.map(t => t.transakcja_id).filter(Boolean));
  const wolneWydatki = wydatki.filter(w => !polaczone.has(w.id));
  const wolne = tankowania.filter(t => !t.transakcja_id)
    .map(t => ({ tankowanie: t, kandydaci: t.kwota_paragonu ? wolneWydatki.filter(w => pasuje(t, w)) : [] }));
  const ileTankowan = (w) => wolne.filter(x => x.kandydaci.includes(w)).length;
  const pewne = wolne.filter(({ kandydaci }) => kandydaci.length === 1 && ileTankowan(kandydaci[0]) === 1);
  const wParze = new Set(pewne.map(({ kandydaci }) => kandydaci[0].id));
  const odKiedy = przesunDni(tankowania.at(-1).data, -OKNO.przed);
  return {
    pary: pewne.map(({ tankowanie, kandydaci }) => ({ tankowanie, wydatek: kandydaci[0] })),
    tankowania: wolne.filter(x => !pewne.includes(x)),
    wydatki: wolneWydatki.filter(w => !wParze.has(w.id) && w.data >= odKiedy),
  };
}

/** Kwota wydatku, a przy rachunku podzielonym także ta sprzed podziału. */
export const kwotaWydatku = (w) => `${formatCurrency(w.kwota)}${w.kwota_pelna != null && w.kwota_pelna !== w.kwota ? ` (przed podziałem ${formatCurrency(w.kwota_pelna)})` : ''}`;

export const naPaliwo = (w) => w.kategoria === 'Transport' && w.podkategoria === 'Paliwo';

/** Wydatki do ręcznego wyboru: najpierw na paliwo, potem o najbliższej kwocie i dacie. */
export function wedlugTrafnosci(wydatki, t) {
  const roznicaKwot = (w) => (t.kwota_paragonu ? Math.min(...kwoty(w).map(k => Math.abs(naGrosze(k) - naGrosze(t.kwota_paragonu)))) : 0);
  const roznicaDni = (w) => Math.abs(nrDnia(w.data) - nrDnia(t.data));
  return [...wydatki].sort((a, b) => naPaliwo(b) - naPaliwo(a) || roznicaKwot(a) - roznicaKwot(b) || roznicaDni(a) - roznicaDni(b));
}

/** Kod błędu zapisu połączenia → komunikat. */
export const BLEDY_LACZENIA = {
  23505: 'Ten wydatek jest już połączony z innym tankowaniem.',
  23503: 'Tego wydatku już nie ma. Mógł zostać usunięty na innym urządzeniu.',
  BRAK_WPISU: 'Tego tankowania już nie ma. Mogło zostać usunięte na innym urządzeniu.',
  ZMIENIONY_OBOK: 'To tankowanie ma już inny wydatek, połączony na innym urządzeniu. Sprawdź listę tankowań.',
};
