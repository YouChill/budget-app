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

/**
 * Ostatni miesiąc z kompletem odczytów licznika albo null. `rokTemu`: pobór tego
 * samego miesiąca rok wcześniej, tylko gdy też był pełny. Pompa ma własne źródło,
 * więc w pełnym miesiącu może jej brakować dni (`pompaNiepelna`).
 */
export function ostatniPelnyMiesiac(miesieczne) {
  const pelne = miesieczne.filter(pelnyMiesiac);
  const m = pelne.at(-1);
  if (!m) return null;
  const rokWczesniej = `${Number(m.miesiac.slice(0, 4)) - 1}${m.miesiac.slice(4)}`;
  const przed = pelne.find(p => p.miesiac === rokWczesniej);
  const pompa = sumaZnanych([m.ogrzewanie_kwh, m.cwu_kwh]);
  const dniPompy = Math.min(m.dni_ogrzewanie ?? 0, m.dni_cwu ?? 0);
  return {
    miesiac: m.miesiac, pobor: poborMiesiaca(m), oddanie: oddanieMiesiaca(m), pompa,
    dniPompy, dniMiesiaca: m.dni_miesiaca, pompaNiepelna: pompa !== null && dniPompy < m.dni_miesiaca,
    rokTemu: przed ? poborMiesiaca(przed) : null,
  };
}

const DZIEN = 864e5;
const naCzas = (data) => Date.parse(`${data}T00:00:00Z`);
const naDate = (czas) => new Date(czas).toISOString().slice(0, 10);
export const dodajDni = (data, ile) => naDate(naCzas(data) + ile * DZIEN);
export const ileDni = (od, doDnia) => Math.round((naCzas(doDnia) - naCzas(od)) / DZIEN);
export const koniecMiesiaca = (miesiac) =>
  naDate(Date.UTC(Number(miesiac.slice(0, 4)), Number(miesiac.slice(5, 7)), 0));

export const NIESWIEZE_DNI = 14;
/** Źródło z getStanDanych bez danych albo z ostatnimi sprzed ponad NIESWIEZE_DNI. */
export const nieswieze = (zrodlo, dzis) => !zrodlo.do || ileDni(zrodlo.do, dzis) > NIESWIEZE_DNI;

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

// Dokument „prognoza" to zapowiedź, nie rachunek: nie wchodzi do kosztów.
const jestRachunkiem = (f) => f.typ !== 'prognoza';
export const rachunkiBezOkresu = (faktury) => faktury.filter(f => jestRachunkiem(f) && (!f.okres_od || !f.okres_do));

/**
 * Koszt okresu = suma kwot wszystkich dokumentów o tym samym okresie, razem
 * z korektami i notami (decyzja z 2026-12-25). Bez dzielenia na miesiące.
 * Brak którejkolwiek kwoty → koszt null, żeby suma nie wyszła zaniżona.
 */
export function okresyFaktur(faktury) {
  const mapa = new Map();
  for (const f of faktury.filter(jestRachunkiem)) {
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

/** Pierwszy dzień objęty fakturami albo null. */
export const poczatekFaktur = (okresy) => okresy.map(o => o.od).sort()[0] ?? null;

/** Miesiące roku od pierwszej faktury, zakończone przed `dzis`, bez żadnego okresu faktur. */
export function miesiaceBezFaktury(okresy, rok, dzis) {
  const poczatek = poczatekFaktur(okresy);
  if (!poczatek) return [];
  return Array.from({ length: 12 }, (_, i) => `${rok}-${String(i + 1).padStart(2, '0')}-01`)
    .filter(m => koniecMiesiaca(m) < dzis && koniecMiesiaca(m) >= poczatek && !okresy.some(o => o.od <= koniecMiesiaca(m) && o.do >= m));
}

/**
 * Stan inwestycji do nagłówka podsumowania:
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

// ── Fotowoltaika na 1 kWp ────────────────────────────────────────────────────

/** Pierwszy dzień pierwszego pełnego miesiąca pracy instalacji; null = nieznany. */
export function poczatekPv({ uruchomienie, moce }) {
  const start = [uruchomienie, moce[0]?.od].filter(Boolean).sort().at(-1);
  if (!start || !moce.length) return null;
  return start.endsWith('-01') ? start : dodajDni(koniecMiesiaca(start), 1);
}

const sezonDaty = (data) => `${Number(data.slice(0, 4)) - (data.slice(5, 7) < '07' ? 1 : 0)}-07-01`;
const nazwaSezonu = (od) => `${od.slice(0, 4)}/${String(Number(od.slice(2, 4)) + 1).padStart(2, '0')}`;
const wgSezonu = (wiersze, pole) => {
  const sezony = new Map();
  for (const w of wiersze) {
    const od = sezonDaty(w[pole]);
    if (!sezony.has(od)) sezony.set(od, []);
    sezony.get(od).push(w);
  }
  return [...sezony].sort(([a], [b]) => a.localeCompare(b));
};
const iloraz = (a, b) => (b > 0 ? a / b : null);
const suma = (wiersze, f) => wiersze.reduce((s, w) => s + Number(f(w)), 0);

const MIN_MIESIECY_PV = 3;

/**
 * Produkcja z 1 kWp na nasłonecznienie, sezon do sezonu. Liczona z miesięcy
 * (każdy podzielony przez swoją moc), więc rozbudowa instalacji nie podnosi
 * wyniku. Tylko pełne miesiące pracy, od `poczatek`.
 * Do wskaźnika i autokonsumpcji nie wchodzą miesiące, w których moc zmieniła się
 * po 1. dniu, ani te z oddaniem większym niż produkcja (odczyt niewiarygodny).
 * Poniżej 3 takich miesięcy wynik jest pusty; kWh zostają zawsze.
 */
export function produkcjaPv(miesieczne, moce, poczatek) {
  if (!poczatek) return [];
  const zmianaMocy = new Set(moce.filter(m => !m.od.endsWith('-01')).map(m => m.od.slice(0, 7)));
  const wiarygodny = (m) => !zmianaMocy.has(m.miesiac.slice(0, 7)) && !(Number(m.oddanie_kwh) > Number(m.produkcja_kwh));
  const zProdukcja = miesieczne.filter(m => m.miesiac >= poczatek && m.produkcja_kwh != null);
  return wgSezonu(zProdukcja, 'miesiac').map(([sezon_od, w]) => {
    const pewne = w.filter(wiarygodny);
    const zeSloncem = pewne.filter(m => m.uzysk_kwh_kwp != null && m.produkcja_na_naslonecznienie != null);
    const zAuto = pewne.filter(m => m.autokonsumpcja_kwh != null);
    const produkcjaAuto = suma(zAuto, m => m.produkcja_kwh);
    return {
      sezon_od, sezon: nazwaSezonu(sezon_od), miesiace: w.length, miesiaceAuto: zAuto.length, miesiaceWskaznika: zeSloncem.length,
      produkcja: suma(w, m => m.produkcja_kwh),
      uzysk: w.some(m => m.uzysk_kwh_kwp == null) ? null : suma(w, m => m.uzysk_kwh_kwp),
      // Miesiące z pełną produkcją, z zapasem na jeden pominięty przy rozbudowie.
      pelny: w.length === 12 && zeSloncem.length >= 11,
      wskaznik: zeSloncem.length < MIN_MIESIECY_PV ? null
        : iloraz(suma(zeSloncem, m => m.uzysk_kwh_kwp), suma(zeSloncem, m => m.naslonecznienie_kwh_m2)),
      autoProc: zAuto.length >= MIN_MIESIECY_PV && produkcjaAuto > 0 ? (100 * suma(zAuto, m => m.autokonsumpcja_kwh)) / produkcjaAuto : null,
    };
  });
}

const MIN_DNI_PV = 30;
const PELNY_SEZON_DNI = 0.95 * 365;

/**
 * Oddanie z 1 kWp na nasłonecznienie: doby z kompletem godzin, każda podzielona
 * przez moc z tego dnia; poniżej 30 dób wynik jest pusty. Zmiana w % porównuje te same dni roku w obu sezonach.
 */
export function oddaniePv(dzienne, moce, poczatek) {
  if (!poczatek) return [];
  const doby = dzienne
    .filter(d => d.data >= poczatek && d.godziny_brak_odczytu === 0 && d.oddanie_kwh != null && d.naslonecznienie_kwh_m2 != null)
    .map(d => ({ ...d, naKwp: d.oddanie_kwh / moce.findLast(m => m.od <= d.data).moc_kw }));
  const wgDaty = new Map(doby.map(d => [d.data, d]));
  const wskaznik = (w) => iloraz(suma(w, d => d.naKwp), suma(w, d => d.naslonecznienie_kwh_m2));
  return wgSezonu(doby, 'data').map(([sezon_od, w]) => {
    const pary = w
      .map(d => [d, wgDaty.get(`${Number(d.data.slice(0, 4)) - 1}${d.data.slice(4)}`)])
      .filter(([, poprzedni]) => poprzedni);
    const [teraz, przed] = [0, 1].map(i => wskaznik(pary.map(p => p[i])));
    return {
      sezon_od, sezon: nazwaSezonu(sezon_od), wskaznik: w.length < MIN_DNI_PV ? null : wskaznik(w), pelny: w.length >= PELNY_SEZON_DNI,
      dniSzacowane: w.filter(d => d.godziny_szacowane > 0).length, dniPorownania: pary.length,
      zmianaProc: pary.length >= MIN_DNI_PV && przed > 0 ? 100 * (teraz / przed - 1) : null,
    };
  });
}

// ── Pompa ────────────────────────────────────────────────────────────────────

/** Ciągła oś dat: v_dzienne nie ma wierszy dla dób bez danych. */
export function uzupelnijDni(wiersze, od, doDnia) {
  const mapa = new Map(wiersze.map(w => [w.data, w]));
  return Array.from({ length: ileDni(od, doDnia) + 1 }, (_, i) => {
    const data = dodajDni(od, i);
    return mapa.get(data) ?? { data };
  });
}

/** `temp` leży poniżej zakresu temperatur, z których powstała krzywa sezonu. */
export const ekstrapolacja = (sezon, temp) => sezon.regresja_temp_min_c != null && sezon.regresja_temp_min_c > temp;

const jestPompa = (d) => d.ogrzewanie_kwh != null || d.cwu_kwh != null;

/**
 * Doby pompy jednego sezonu z ciągłą osią do ostatniej doby z danymi. Lato bez
 * ogrzewania tylko ściska wykres, więc oś zaczyna się we wrześniu, chyba że
 * dane kończą się wcześniej. null = brak danych pompy w sezonie.
 */
export function dniPompy(dzienne, sezonOd) {
  const wSezonie = dzienne.filter(d => d.sezon_od === sezonOd && jestPompa(d));
  if (!wSezonie.length) return null;
  const pierwszy = wSezonie[0].data;
  const koniec = wSezonie.at(-1).data;
  const wrzesien = `${sezonOd.slice(0, 4)}-09-01`;
  const od = pierwszy < wrzesien && koniec >= wrzesien ? wrzesien : pierwszy;
  return { od, koniec, dni: uzupelnijDni(wSezonie, od, koniec) };
}

/**
 * Zmiany ustawień na wykresie dziennym: `lista` z numerami od najstarszej,
 * `znaczniki` po jednym na dzień („2, 3") i `pozniejsze`, które czekają na dane pompy.
 */
export function zmianyNaWykresie(zmiany, od, koniec) {
  const zDniem = zmiany
    .map(z => ({ ...z, dzien: czasWarszawski(z.od).slice(0, 10) }))
    .sort((a, b) => a.od.localeCompare(b.od));
  const lista = zDniem.filter(z => z.dzien >= od && z.dzien <= koniec).map((z, i) => ({ ...z, numer: i + 1 }));
  const wgDnia = new Map();
  for (const { dzien, numer } of lista) wgDnia.set(dzien, [...(wgDnia.get(dzien) ?? []), numer]);
  return {
    lista,
    znaczniki: [...wgDnia].map(([dzien, numery]) => ({ dzien, etykieta: numery.join(', ') })),
    pozniejsze: zDniem.filter(z => z.dzien > koniec),
  };
}

// ── Czas w strefie Europe/Warsaw (dziennik ustawień) ─────────────────────────

/** Chwila → 'RRRR-MM-DDTGG:MM' czasu warszawskiego (wartość pola datetime-local). */
export const czasWarszawski = (chwila) =>
  new Date(chwila).toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' }).slice(0, 16).replace(' ', 'T');

/** Odwrotność `czasWarszawski`, niezależna od strefy urządzenia. */
export function chwilaZWarszawy(lokalny) {
  const cel = Date.parse(`${lokalny}:00Z`);
  const przesuniecie = (czas) => Date.parse(`${czasWarszawski(czas)}:00Z`) - czas;
  // Drugi krok poprawia godziny tuż przy zmianie czasu.
  const przyblizenie = cel - przesuniecie(cel);
  return new Date(cel - przesuniecie(przyblizenie)).toISOString();
}

// ── Formularze ───────────────────────────────────────────────────────────────

/**
 * '1 234,56' → 1234.56; puste → null; nieczytelne → NaN. Kropka z trzema cyframi
 * po niej („1.234") może być separatorem tysięcy, więc też NaN, chyba że
 * `cena` — tam 0.912 to zwykły zapis.
 */
export function liczbaZPola(tekst, { cena = false } = {}) {
  if (!cena && /\.\d{3}$/.test(String(tekst ?? '').trim())) return NaN;
  const czysty = String(tekst ?? '').replace(/\s/g, '').replace(',', '.').replace('−', '-');
  if (czysty === '') return null;
  return /^-?\d+(\.\d+)?$/.test(czysty) ? Number(czysty) : NaN;
}

/** Lista wpisów z naniesioną zapisaną zmianą: `{ id, zmiany }` z FormularzWpisu (#269). */
export const zPoprawka = (wpisy, { id, zmiany }) => wpisy.map(w => (w.id === id ? { ...w, ...zmiany } : w));
