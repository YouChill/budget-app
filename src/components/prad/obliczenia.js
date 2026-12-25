// Czyste obliczenia modułu Prąd (bez Reacta i sieci).

const PELNY_MIESIAC_PROC = 99;
/** Suma znanych wartości; null, gdy nie ma ani jednej (brak danych to nie 0). */
export const sumaZnanych = (wartosci) => {
  const znane = wartosci.filter(w => w != null);
  return znane.length ? znane.reduce((s, w) => s + Number(w), 0) : null;
};

// Podstawą rozliczenia są wartości po bilansowaniu; miesiące z odczytów
// miesięcznych (do 2022-03) mają tylko surowe i nie mają kompletności.
const zLicznika = (m) => m.zrodlo === 'licznik_godzinowy';
export const poborMiesiaca = (m) => (zLicznika(m) ? m.pobor_bil_kwh : m.pobor_kwh) ?? null;
export const oddanieMiesiaca = (m) => (zLicznika(m) ? m.oddanie_bil_kwh : m.oddanie_kwh) ?? null;
export const jestOdczyt = (m) => poborMiesiaca(m) !== null || oddanieMiesiaca(m) !== null;
export const pelnyMiesiac = (m) => jestOdczyt(m) && (!zLicznika(m) || m.kompletnosc_bil_proc >= PELNY_MIESIAC_PROC);

/**
 * Miesiące od pierwszego do ostatniego z odczytem, bez dziur. v_miesieczne ma też
 * wiersze z samą pogodą, a nie ma wierszy dla miesięcy bez żadnych danych.
 */
export function ciagMiesiecy(miesieczne) {
  const zOdczytem = miesieczne.filter(jestOdczyt);
  if (!zOdczytem.length) return [];
  const mapa = new Map(zOdczytem.map(m => [m.miesiac, m]));
  const ciag = [];
  for (let m = zOdczytem[0].miesiac; m <= zOdczytem.at(-1).miesiac; m = dodajDni(koniecMiesiaca(m), 1)) {
    ciag.push(mapa.get(m) ?? { miesiac: m });
  }
  return ciag;
}

const DZIEN = 864e5;
const naCzas = (data) => Date.parse(`${data}T00:00:00Z`);
const naDate = (czas) => new Date(czas).toISOString().slice(0, 10);
export const dodajDni = (data, ile) => naDate(naCzas(data) + ile * DZIEN);
export const ileDni = (od, doDnia) => Math.round((naCzas(doDnia) - naCzas(od)) / DZIEN);
export const koniecMiesiaca = (miesiac) =>
  naDate(Date.UTC(Number(miesiac.slice(0, 4)), Number(miesiac.slice(5, 7)), 0));

/** IRR (ułamek, 0.08 = 8%) z przepływów rocznych; null, gdy nie istnieje. */
export function irr(przeplywy) {
  if (!Array.isArray(przeplywy) || przeplywy.some(p => p == null || !Number.isFinite(Number(p)))) return null;
  const kwoty = przeplywy.map(Number);
  if (!kwoty.some(p => p < 0) || !kwoty.some(p => p > 0)) return null;
  const npv = (r) => kwoty.reduce((s, p, i) => s + p / (1 + r) ** i, 0);
  let [dol, gora] = [-0.99, 10];
  if (npv(dol) * npv(gora) > 0) return null;
  for (let i = 0; i < 100; i += 1) {
    const srodek = (dol + gora) / 2;
    if (npv(dol) * npv(srodek) <= 0) gora = srodek; else dol = srodek;
  }
  return (dol + gora) / 2;
}

/**
 * Koszt okresu = suma kwot wszystkich dokumentów o tym samym okresie, razem
 * z korektami i notami (decyzja z 2026-12-25). Bez dzielenia na miesiące.
 * Brak którejkolwiek kwoty → koszt null, żeby suma nie wyszła zaniżona.
 */
export function okresyFaktur(faktury) {
  const mapa = new Map();
  for (const f of faktury) {
    if (!f.okres_od || !f.okres_do) continue;
    const klucz = `${f.okres_od}/${f.okres_do}`;
    if (!mapa.has(klucz)) mapa.set(klucz, { klucz, od: f.okres_od, do: f.okres_do, dokumenty: [] });
    mapa.get(klucz).dokumenty.push(f);
  }
  return [...mapa.values()]
    .map(o => ({
      ...o,
      koszt: o.dokumenty.some(f => f.kwota_brutto == null)
        ? null
        : Math.round(o.dokumenty.reduce((s, f) => s + Number(f.kwota_brutto) * 100, 0)) / 100,
    }))
    .sort((a, b) => b.od.localeCompare(a.od));
}

/** Miesiące roku zakończone przed `dzis`, których żaden okres faktur nie dotyka. */
export function miesiaceBezFaktury(okresy, rok, dzis) {
  return Array.from({ length: 12 }, (_, i) => `${rok}-${String(i + 1).padStart(2, '0')}-01`)
    .filter(m => koniecMiesiaca(m) < dzis && !okresy.some(o => o.od <= koniecMiesiaca(m) && o.do >= m));
}

/**
 * Stan inwestycji do nagłówka pulpitu:
 *   'zwrocona' – rok zwrotu ma pełne dane albo wyliczona data już minęła,
 *   'przed'    – data zwrotu dopiero nadejdzie,
 *   'poza'     – zwrotu nie ma do końca horyzontu,
 *   'brak'     – brakuje ceny, parametru albo pełnego roku, więc nie da się policzyć.
 * Po zwrocie `zysk` to nadwyżka na koniec bieżącego roku (nie wcześniejszego niż
 * rok zwrotu) — także prognozowana, jeśli ten rok nie ma pełnych danych.
 */
export function stanZwrotu(podsumowanie, model, dzis) {
  if (!podsumowanie.data_zwrotu) {
    return { stan: model.at(-1)?.skumulowana == null ? 'brak' : 'poza' };
  }
  const rokZwrotu = Number(podsumowanie.data_zwrotu.slice(0, 4));
  const prognoza = model.find(w => w.rok === rokZwrotu)?.czy_prognoza ?? true;
  if (prognoza && podsumowanie.data_zwrotu > dzis) return { stan: 'przed', prognoza };
  const rok = Math.max(rokZwrotu, Number(dzis.slice(0, 4)));
  const wiersz = model.filter(w => w.rok <= rok && w.pozostalo != null).at(-1);
  return { stan: 'zwrocona', prognoza, zysk: { kwota: -wiersz.pozostalo, rok: wiersz.rok, prognoza: wiersz.czy_prognoza } };
}
