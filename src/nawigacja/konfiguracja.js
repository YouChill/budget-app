import { getCurrentMonth } from '../utils/calculations';

// Jedno źródło prawdy o nawigacji: lewy pasek, dolny pasek na telefonie, menu
// „Więcej", trasy i tytuły stron powstają z tej konfiguracji (#173).
//
// Pozycja:
//   id        – klucz widoku (mapa widoków w Aplikacja.jsx)
//   etykieta  – nazwa w pasku i w nagłówku widoku
//   sciezka   – adres; pozycje z `okres` dostają na końcu miesiąc albo rok
//   okres     – 'miesiac' (/2026-12) | 'rok' (/2026)
//   offline   – false: niedostępna bez sieci (wyszarzona z opisem)
//   licznik   – true: pokazuje liczbę operacji „Do rozliczenia"
//   wPasku    – false: jest trasa, ale nie ma pozycji w lewym pasku
const WSZYSTKIE_MODULY = [
  {
    id: 'wydatki',
    etykieta: 'Wydatki',
    pozycje: [
      { id: 'miesiac', etykieta: 'Miesiąc', sciezka: '/wydatki/miesiac', okres: 'miesiac' },
      { id: 'rok', etykieta: 'Rok', sciezka: '/wydatki/rok', okres: 'rok' },
      { id: 'kolejka', etykieta: 'Do rozliczenia', sciezka: '/wydatki/do-rozliczenia', offline: false, licznik: true },
      { id: 'budzety', etykieta: 'Budżety', sciezka: '/wydatki/budzety', offline: false },
      { id: 'import', etykieta: 'Import CSV', sciezka: '/wydatki/import', offline: false },
    ],
  },
  {
    id: 'prad',
    etykieta: 'Prąd',
    pozycje: [
      { id: 'prad-pulpit', etykieta: 'Pulpit', sciezka: '/prad/pulpit' },
      { id: 'prad-zuzycie', etykieta: 'Zużycie', sciezka: '/prad/zuzycie' },
      { id: 'prad-pompa', etykieta: 'Pompa ciepła', sciezka: '/prad/pompa' },
      { id: 'prad-dziennik', etykieta: 'Dziennik ustawień', sciezka: '/prad/dziennik' },
      { id: 'prad-taryfy', etykieta: 'Taryfy i faktury', sciezka: '/prad/taryfy' },
      { id: 'prad-wydajnosc', etykieta: 'Wydajność', sciezka: '/prad/wydajnosc', wPasku: false },
    ],
  },
];

export const USTAWIENIA = { id: 'ustawienia', etykieta: 'Ustawienia', sciezka: '/ustawienia', offline: false };

// Dolny pasek na telefonie i menu „Więcej" (decyzje z 2026-12-09 i 2026-12-25
// w #173). `krotka` zastępuje etykietę tam, gdzie brakuje kontekstu modułu.
const UKLAD_BEZ_PRADU = {
  dolny: [{ id: 'miesiac' }, { id: 'rok' }, { id: 'kolejka' }, { id: 'budzety' }],
  wiecej: [{ id: 'import' }, { id: 'ustawienia' }],
};
const UKLAD_Z_PRADEM = {
  dolny: [{ id: 'miesiac' }, { id: 'rok' }, { id: 'prad-pulpit', krotka: 'Energia' }, { id: 'prad-wydajnosc' }],
  wiecej: [{ id: 'kolejka' }, { id: 'budzety' }, { id: 'import' }, { id: 'ustawienia' }],
};

/** Cała nawigacja dla wariantu bez modułu Prąd albo z nim. */
export function zbudujNawigacje({ prad }) {
  const moduly = WSZYSTKIE_MODULY.filter(m => prad || m.id !== 'prad');
  const pozycje = [...moduly.flatMap(m => m.pozycje), USTAWIENIA];
  const uklad = prad ? UKLAD_Z_PRADEM : UKLAD_BEZ_PRADU;
  const uzupelnij = (wpis) => ({ ...pozycje.find(p => p.id === wpis.id), ...wpis });
  return { moduly, pozycje, dolny: uklad.dolny.map(uzupelnij), wiecej: uklad.wiecej.map(uzupelnij) };
}

// #170 dodaje widoki modułu Prąd i zmienia to na true. Do tego czasu /prad/*
// jest nieznanym adresem (przekierowanie do Miesiąca).
export const NAWIGACJA = zbudujNawigacje({ prad: false });
export const { moduly: MODULY, pozycje: POZYCJE } = NAWIGACJA;

// ── Okres w adresie ──────────────────────────────────────────────────────────

const ROK_OD = 2000;
const ROK_DO = 2100;

const poprawnyRok = (rok) => rok >= ROK_OD && rok <= ROK_DO;

export const zapiszMiesiac = ({ month, year }) => `${year}-${String(month).padStart(2, '0')}`;

/** '2026-12' → { month: 12, year: 2026 }; cokolwiek innego → null. */
export function czytajMiesiac(tekst) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(tekst ?? '');
  if (!m || !poprawnyRok(Number(m[1]))) return null;
  return { month: Number(m[2]), year: Number(m[1]) };
}

/** '2026' → 2026; cokolwiek innego → null. */
export function czytajRok(tekst) {
  if (!/^\d{4}$/.test(tekst ?? '') || !poprawnyRok(Number(tekst))) return null;
  return Number(tekst);
}

/** Pełny adres pozycji — Miesiąc i Rok z ostatnio oglądanym okresem. */
export function adresPozycji({ sciezka, okres }, { miesiac = getCurrentMonth(), rok = new Date().getFullYear() } = {}) {
  if (okres === 'miesiac') return `${sciezka}/${zapiszMiesiac(miesiac)}`;
  if (okres === 'rok') return `${sciezka}/${rok}`;
  return sciezka;
}

/**
 * Pozycja, do której należy adres (aktywna w pasku), albo undefined.
 * Bez rozróżniania wielkości liter — tak samo dopasowuje trasy React Router.
 */
export function pozycjaDlaAdresu(pathname) {
  const adres = pathname.toLowerCase();
  return POZYCJE.find(({ sciezka }) => adres === sciezka || adres.startsWith(`${sciezka}/`));
}
