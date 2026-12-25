// Czyste obliczenia modułu Prąd (bez Reacta i sieci).

const PELNY_MIESIAC_PROC = 99;
export const pelnyMiesiac = (m) => m.kompletnosc_bil_proc >= PELNY_MIESIAC_PROC;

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

/** Ciągła oś dat: v_dzienne nie ma wierszy dla dób bez danych. */
export function uzupelnijDni(wiersze, od, doDnia) {
  const mapa = new Map(wiersze.map(w => [w.data, w]));
  return Array.from({ length: ileDni(od, doDnia) + 1 }, (_, i) => {
    const data = dodajDni(od, i);
    return mapa.get(data) ?? { data };
  });
}

/** Wartość regresji przy `temp` leży poza zakresem temperatur, z których powstała. */
export const ekstrapolacja = (sezon, temp) => sezon.regresja_temp_min_c > temp;
