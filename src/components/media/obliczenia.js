import { formatCurrency } from '../../utils/calculations';
import { przesun } from '../oszczednosci/obliczenia';
import { dataPl, kwh, liczba, okresPl } from '../prad/format';
import { ileDni } from '../prad/obliczenia';

export const TYPY = { rozliczenie: 'Rozliczenie', prognoza: 'Prognoza' };
export const m3 = (n) => (n == null ? '—' : `${liczba(n, Number.isInteger(n) ? 0 : 1)} m³`);
/** Zużycie gazu pokazujemy w kWh, a gdy nie ma z czego ich policzyć, w m³. */
export const jednostka = (zuzycie) => (zuzycie.some(z => z.zuzycie_kwh != null)
  ? { pole: 'zuzycie_kwh', nazwa: 'kWh', format: kwh } : { pole: 'zuzycie_m3', nazwa: 'm³', format: m3 });
export const nazwaFaktury = (f) => `${TYPY[f.typ]} ${f.numer ?? 'bez numeru'}`;
export const kluczMiesiaca = (rok, nr) => `${rok}-${String(nr).padStart(2, '0')}-01`;

/**
 * Miesiące jednego rodzaju: Map miesiąc → { zuzycie_m3, zuzycie_kwh, pelny, szacowany, koszt }.
 * Miesiąc bez wydatku ma koszt 0 od pierwszego wydatku do bieżącego, a poza tym zakresem null.
 */
export function polaczMiesiace(zuzycie, koszty, biezacy) {
  const mapa = new Map();
  const wpis = (miesiac) => {
    if (!mapa.has(miesiac)) mapa.set(miesiac, { miesiac, zuzycie_m3: null, zuzycie_kwh: null, pelny: false, szacowany: false, koszt: null, czekaja_na_bank: 0 });
    return mapa.get(miesiac);
  };
  if (koszty.length) for (let m = koszty[0].miesiac; m <= biezacy; m = przesun(m, 1)) wpis(m).koszt = 0;
  for (const k of koszty) Object.assign(wpis(k.miesiac), { koszt: k.koszt, czekaja_na_bank: k.czekaja_na_bank });
  for (const z of zuzycie) Object.assign(wpis(z.miesiac), { zuzycie_m3: z.zuzycie_m3, zuzycie_kwh: z.zuzycie_kwh, pelny: z.pelny, szacowany: z.szacowany });
  return mapa;
}

/** Lata z danymi, od najstarszego. */
export const lata = (miesiace) => [...new Set([...miesiace.keys()].map(m => m.slice(0, 4)))].sort();

/** 12 miesięcy roku obok tych samych miesięcy poprzedniego; `pole` to zuzycie_kwh albo zuzycie_m3. */
export const rokObokRoku = (miesiace, rok, pole) => Array.from({ length: 12 }, (_, i) => {
  const teraz = miesiace.get(kluczMiesiaca(rok, i + 1));
  const przed = miesiace.get(kluczMiesiaca(Number(rok) - 1, i + 1));
  return {
    miesiac: kluczMiesiaca(rok, i + 1),
    zuzycie: teraz?.[pole] ?? null, pelny: teraz?.pelny ?? false, szacowany: teraz?.szacowany ?? false, koszt: teraz?.koszt ?? null,
    zuzyciePrzed: przed?.[pole] ?? null, pelnyPrzed: przed?.pelny ?? false, szacowanyPrzed: przed?.szacowany ?? false, kosztPrzed: przed?.koszt ?? null,
  };
});

const suma = (lista, pole) => Math.round(lista.reduce((s, x) => s + x[pole], 0) * 1000) / 1000;
/**
 * Suma roku i porównanie z poprzednim; null, gdy nie ma czego sumować. Porównujemy tylko miesiące
 * znane w obu latach: `wspolne` to ich suma w tym roku, `przed` w poprzednim. `niepelny(w)`: w którymś z lat
 * czegoś w tym miesiącu brakuje; procent porównywałby wtedy różne rzeczy, więc go nie ma.
 */
function porownanie(wiersze, pole, znany, znanyPrzed, niepelny = () => false) {
  const obecne = wiersze.filter(znany);
  if (!obecne.length) return null;
  const wspolne = obecne.filter(znanyPrzed);
  const [razem, teraz, przed] = [suma(obecne, pole), suma(wspolne, pole), suma(wspolne, `${pole}Przed`)];
  return {
    razem, miesiecy: obecne.length, szacowane: obecne.some(w => w.szacowany), wszystkie: wspolne.length === obecne.length, wspolne: teraz,
    przed: wspolne.length ? przed : null, zmiana: przed > 0 && !wspolne.some(niepelny) ? (teraz / przed - 1) * 100 : null,
  };
}
export const porownanieZuzycia = (wiersze) =>
  porownanie(wiersze, 'zuzycie', w => w.pelny && w.zuzycie !== null, w => w.pelnyPrzed && w.zuzyciePrzed !== null);
/** Koszt bieżącego miesiąca może jeszcze urosnąć, więc porównujemy tylko zakończone. */
export const porownanieKosztu = (wiersze, biezacy, niepelny) =>
  porownanie(wiersze, 'koszt', w => w.koszt !== null && w.miesiac < biezacy, w => w.kosztPrzed !== null, niepelny);

/** Co jest nie tak ze zużyciem miesiąca z rokObokRoku; pusty tekst, gdy jest pewne albo go nie ma. */
export const opisStanu = (w) => (w.zuzycie === null ? '' : !w.pelny ? 'niepełny' : w.szacowany ? 'szacowany' : '');

/** To samo dla tego miesiąca rok wcześniej. */
export const opisStanuPrzed = (w) => opisStanu({ zuzycie: w.zuzyciePrzed, pelny: w.pelnyPrzed, szacowany: w.szacowanyPrzed });

/** To samo dla miesiąca z polaczMiesiace. */
export const stanMiesiaca = (m) => (m ? opisStanu({ ...m, zuzycie: m.zuzycie_m3 ?? m.zuzycie_kwh }) : '');

/** Miesiące kilku rodzajów razem: { koszt, czekaja_na_bank, koszty: { rodzaj: kwota } }, po kolei. `wedlugRodzaju`: { rodzaj: Map }. */
export function razem(wedlugRodzaju) {
  const pary = Object.entries(wedlugRodzaju);
  const miesiace = [...new Set(pary.flatMap(([, mapa]) => [...mapa.keys()]))].sort();
  return new Map(miesiace.map(miesiac => {
    const koszty = Object.fromEntries(pary.map(([rodzaj, mapa]) => [rodzaj, mapa.get(miesiac)?.koszt ?? null]));
    const znane = Object.values(koszty).filter(k => k !== null);
    return [miesiac, {
      miesiac, koszty, koszt: znane.length ? suma(znane.map(k => ({ k })), 'k') : null,
      czekaja_na_bank: pary.reduce((s, [, mapa]) => s + (mapa.get(miesiac)?.czekaja_na_bank ?? 0), 0),
    }];
  }));
}
/** Woda i ścieki to osobne rachunki: miesiąc z jednym z nich nie jest kompletny. `m` z razem(). */
export const brakRachunku = (m) => {
  const { woda, scieki } = m?.koszty ?? {};
  return woda && !scieki ? 'bez ścieków' : scieki && !woda ? 'bez wody' : '';
};

/** Ostatni miesiąc z danymi z każdego dnia i jego zużycie rok wcześniej; null, gdy takiego nie ma. */
export function ostatniPelny(miesiace, pole) {
  const pelne = [...miesiace.values()].filter(m => m.pelny && m[pole] !== null);
  const m = pelne.reduce((n, x) => (!n || x.miesiac > n.miesiac ? x : n), null);
  if (!m) return null;
  return { ...m, zuzycie: m[pole], rokTemu: pelne.find(x => x.miesiac === przesun(m.miesiac, -12))?.[pole] ?? null };
}

/** Ostatni miesiąc z wydatkiem, najwyżej bieżący: wydatek z terminem w przyszłości jeszcze się nie liczy. */
export const ostatniKoszt = (koszty, biezacy) => koszty.findLast(k => k.miesiac <= biezacy) ?? null;

/** Rozliczenia z policzoną ceną, od najnowszego. `faktury` są od najnowszych. */
export const zCena = (faktury, pole) => faktury.filter(f => f.typ === 'rozliczenie' && f[pole] != null);

// ── Ostrzeżenia w formularzach: nietypowe wartości da się zapisać ────────────

const PRZELICZNIK = [9, 13]; // kWh z m³ gazu ziemnego
const NAJDLUZSZY_OKRES = 400;

/** Pola niewypełnione albo błędne są tu `null`. */
export function ostrzezeniaFaktury(w, faktury) {
  const lista = [];
  const inne = faktury.filter(f => f.id !== w.id && f.rodzaj === w.rodzaj && f.typ === w.typ);
  if (w.okres_od && w.okres_do && w.okres_od <= w.okres_do) {
    const taka = inne.find(f => f.okres_od === w.okres_od && f.okres_do === w.okres_do);
    const nachodzi = w.typ === 'rozliczenie' && inne.find(f => f.okres_od < w.okres_do && f.okres_do > w.okres_od);
    if (taka) {
      lista.push(`Za ten okres jest już na liście: ${nazwaFaktury(taka)}${taka.kwota_pelna != null ? `, ${formatCurrency(taka.kwota_pelna)}` : ''}. Sprawdź, czy to nie ta sama faktura.`);
    } else if (nachodzi) {
      lista.push(`Ten okres nachodzi na inne rozliczenie: ${okresPl(nachodzi.okres_od, nachodzi.okres_do)}.`);
    }
    if (w.typ === 'rozliczenie' && (taka || nachodzi)) {
      lista.push('Jeśli to korekta, zużycie weźmiemy z faktury wpisanej później, a ceny za ten okres nie policzymy.');
    }
    if (ileDni(w.okres_od, w.okres_do) > NAJDLUZSZY_OKRES) lista.push(`Okres ma ${liczba(ileDni(w.okres_od, w.okres_do) + 1)} dni. Sprawdź daty.`);
  }
  if (w.zuzycie_m3 > 0 && w.zuzycie_kwh > 0) {
    const ile = w.zuzycie_kwh / w.zuzycie_m3;
    if (ile < PRZELICZNIK[0] || ile > PRZELICZNIK[1]) lista.push(`Z 1 m³ wychodzi ${liczba(ile, 1)} kWh, a zwykle jest to około 11. Sprawdź zużycie.`);
  }
  return lista;
}

/** `odczyty` jednego licznika, od najnowszych. */
export function ostrzezeniaOdczytu(w, odczyty) {
  if (!w.data || w.stan_m3 === null || Number.isNaN(w.stan_m3)) return [];
  const inne = odczyty.filter(o => o.id !== w.id);
  const przed = inne.find(o => o.data < w.data);
  const po = inne.findLast(o => o.data > w.data);
  return [
    przed && w.stan_m3 < przed.stan_m3
      && `Stan jest niższy niż ${dataPl(przed.data)} (${m3(przed.stan_m3)}). Po wymianie licznika to w porządku: zużycia między tymi odczytami nie policzymy.`,
    po && w.stan_m3 > po.stan_m3 && `Stan jest wyższy niż w późniejszym odczycie z ${dataPl(po.data)} (${m3(po.stan_m3)}).`,
  ].filter(Boolean);
}
