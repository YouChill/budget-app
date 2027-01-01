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
//   zPodsumowania – true: na telefonie wchodzi się z podsumowania modułu, a nie z „Więcej"
export const PULPIT = { id: 'pulpit', etykieta: 'Pulpit', sciezka: '/pulpit' };

// Nowy moduł wystarczy dopisać tutaj: sam pojawi się w lewym pasku i w „Więcej".
export const MODULY = [
  {
    id: 'wydatki',
    etykieta: 'Finanse',
    pozycje: [
      { id: 'miesiac', etykieta: 'Miesiąc', sciezka: '/wydatki/miesiac', okres: 'miesiac' },
      { id: 'rok', etykieta: 'Rok', sciezka: '/wydatki/rok', okres: 'rok' },
      { id: 'kolejka', etykieta: 'Do rozliczenia', sciezka: '/wydatki/do-rozliczenia', offline: false, licznik: true },
      { id: 'budzety', etykieta: 'Budżety', sciezka: '/wydatki/budzety', offline: false },
      { id: 'oszczednosci', etykieta: 'Oszczędności', sciezka: '/wydatki/oszczednosci', offline: false },
      { id: 'import', etykieta: 'Import CSV', sciezka: '/wydatki/import', offline: false },
    ],
  },
  {
    id: 'prad',
    etykieta: 'Prąd',
    pozycje: [
      { id: 'prad-podsumowanie', etykieta: 'Podsumowanie', sciezka: '/prad/podsumowanie', offline: false },
      { id: 'prad-wydajnosc', etykieta: 'Wydajność', sciezka: '/prad/wydajnosc', offline: false },
      { id: 'prad-zuzycie', etykieta: 'Zużycie', sciezka: '/prad/zuzycie', offline: false, zPodsumowania: true },
      { id: 'prad-pompa', etykieta: 'Pompa ciepła', sciezka: '/prad/pompa', offline: false, zPodsumowania: true },
      { id: 'prad-dziennik', etykieta: 'Dziennik ustawień', sciezka: '/prad/dziennik', offline: false, zPodsumowania: true },
      { id: 'prad-taryfy', etykieta: 'Taryfy i faktury', sciezka: '/prad/taryfy', offline: false, zPodsumowania: true },
    ],
  },
  {
    id: 'media',
    etykieta: 'Media',
    pozycje: [
      { id: 'gaz', etykieta: 'Gaz', sciezka: '/media/gaz', offline: false },
      { id: 'woda', etykieta: 'Woda i ścieki', sciezka: '/media/woda', offline: false },
    ],
  },
  {
    id: 'auto',
    etykieta: 'Auto',
    pozycje: [
      { id: 'paliwo', etykieta: 'Paliwo', sciezka: '/auto/paliwo', offline: false },
    ],
  },
];

export const USTAWIENIA = { id: 'ustawienia', etykieta: 'Ustawienia', sciezka: '/ustawienia', offline: false };

// Dolny pasek na telefonie (decyzja z 2026-12-26 w #283). `krotka` zastępuje
// etykietę tam, gdzie brakuje kontekstu modułu.
const DOLNY = [{ id: 'pulpit' }, { id: 'miesiac' }, { id: 'rok' }, { id: 'prad-podsumowanie', krotka: 'Energia' }];

export const POZYCJE = [PULPIT, ...MODULY.flatMap(m => m.pozycje), USTAWIENIA];
const dolny = DOLNY.map(wpis => ({ ...POZYCJE.find(p => p.id === wpis.id), ...wpis }));
// „Więcej": reszta widoków, pogrupowana modułami jak w lewym pasku.
const wiecej = MODULY
  .map(m => ({ ...m, pozycje: m.pozycje.filter(p => !p.zPodsumowania && !DOLNY.some(d => d.id === p.id)) }))
  .filter(m => m.pozycje.length > 0);
export const NAWIGACJA = { moduly: MODULY, dolny, wiecej };

/** Stary adres widoku → nowy (zakładki, historia przeglądarki). */
export const PRZENIESIONE = { '/prad/pulpit': '/prad/podsumowanie' };

// ── Okres w adresie ──────────────────────────────────────────────────────────

export const ROK_OD = 2000;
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
