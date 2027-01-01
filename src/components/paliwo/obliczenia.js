import { dataPl, liczba } from '../prad/format';
import { przesun } from '../oszczednosci/obliczenia';

export const PALIWA = { benzyna: 'Benzyna', diesel: 'Diesel', lpg: 'LPG', inne: 'Inne' };

export const aktywne = (auta, dzis) => auta.filter(a => !a.aktywne_do || a.aktywne_do >= dzis);

export const spalanie = (n) => (n == null ? '—' : `${liczba(n, 1)} l/100 km`);
export const zlZaKm = (n) => (n == null ? '—' : `${liczba(n, 2)} zł/km`);
export const km = (n) => `${liczba(n)} km`;

const suma = (lista, pole) => lista.reduce((s, x) => s + x[pole], 0);

const porownaj = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Kolejność z pojazdy.v_tankowania, odwrócona. W jednym dniu decyduje licznik, a gdy któryś
 * wpis tego dnia go nie ma, kolejność zapisu.
 */
export function odNajnowszych(tankowania) {
  const dzien = (t) => `${t.auto_id} ${t.data}`;
  const bezLicznika = new Set(tankowania.filter(t => t.przebieg_km == null).map(dzien));
  return [...tankowania].sort((b, a) => porownaj(a.data, b.data) || porownaj(a.auto_id, b.auto_id)
    || (bezLicznika.has(dzien(a)) ? 0 : a.przebieg_km - b.przebieg_km)
    || porownaj(a.created_at, b.created_at) || porownaj(a.przebieg_km ?? 0, b.przebieg_km ?? 0) || porownaj(a.id, b.id));
}

/** Średnie spalanie z odcinków od pełna do pełna, ważone dystansem; null, gdy nie ma żadnego. */
export function srednieSpalanie(tankowania) {
  const odcinki = tankowania.filter(t => t.spalanie_l_100km != null);
  return odcinki.length ? (suma(odcinki, 'litry_odcinka') * 100) / suma(odcinki, 'dystans_odcinka_km') : null;
}

/** Koszt kilometra z odcinków, w których każde tankowanie ma wydatek. */
export function kosztKm(tankowania) {
  const odcinki = tankowania.filter(t => t.koszt_odcinka != null);
  return odcinki.length ? suma(odcinki, 'koszt_odcinka') / suma(odcinki, 'dystans_odcinka_km') : null;
}

/** Najnowsze tankowanie, przy którym da się policzyć spalanie. `tankowania` są od najnowszych. */
export const ostatnieSpalanie = (tankowania) => tankowania.find(t => t.spalanie_l_100km != null) ?? null;

/** Kolejne miesiące od pierwszego z danymi do bieżącego; miesiąc bez wydatków ma koszt 0. */
export function ciagMiesiecy(miesiace, biezacy) {
  if (!miesiace.length) return [];
  const wgMiesiaca = new Map(miesiace.map(m => [m.miesiac, m]));
  const koniec = [miesiace.at(-1).miesiac, biezacy].sort()[1];
  const lista = [];
  for (let m = miesiace[0].miesiac; m <= koniec; m = przesun(m, 1)) {
    lista.push(wgMiesiaca.get(m) ?? {
      miesiac: m, koszt_wydatkow: 0, liczba_wydatkow: 0, wydatki_bez_tankowania: 0, litry: null, liczba_tankowan: 0,
      tankowania_bez_wydatku: 0, spalanie_l_100km: null, koszt_km: null,
    });
  }
  return lista;
}

/**
 * Tankowań bez połączonego wydatku jest więcej niż wydatków bez tankowania, więc części
 * paliwa na pewno nie ma jeszcze w wydatkach.
 */
export const kosztNiepelny = (m) => Boolean(m) && m.tankowania_bez_wydatku > m.wydatki_bez_tankowania;

// ── Ostrzeżenia w formularzu: nietypowe wartości da się zapisać ──────────────

const CENA = [4, 10]; // zł/l, dopóki nie ma z czym porównać
const SPALANIE = [3, 20]; // l/100 km, jak wyżej
const ODCINKOW_DO_SREDNIEJ = 3;
const NOWY = '~'; // za każdą datą i każdym id
const poza = (n, [od, doTylu]) => n < od || n > doTylu;

/**
 * Tankowania tego auta przed wpisem i po nim, od najstarszych, bez niego samego. Nowy wpis
 * dostanie najpóźniejszy `created_at`.
 */
function sasiedzi(wpis, tankowania) {
  const biezacy = { ...wpis, id: wpis.id ?? NOWY, created_at: wpis.created_at ?? NOWY };
  const jego = odNajnowszych([...tankowania.filter(t => t.auto_id === wpis.auto_id && t.id !== wpis.id), biezacy]).toReversed();
  const gdzie = jego.indexOf(biezacy);
  return { przed: jego.slice(0, gdzie), po: jego.slice(gdzie + 1) };
}

/** Spalanie, które wyjdzie po zapisaniu wpisu; null, gdy nie zamyka odcinka od pełna do pełna. */
export function szacowaneSpalanie(wpis, tankowania) {
  if (!wpis.do_pelna || !wpis.przebieg_km || !wpis.litry || wpis.pominieto_poprzednie) return null;
  const { przed } = sasiedzi(wpis, tankowania);
  const poczatek = przed.findLastIndex(t => t.do_pelna && t.przebieg_km);
  if (poczatek < 0) return null;
  const wOdcinku = przed.slice(poczatek + 1);
  const dystans = wpis.przebieg_km - przed[poczatek].przebieg_km;
  if (dystans <= 0 || wOdcinku.some(t => t.pominieto_poprzednie)) return null;
  return ((suma(wOdcinku, 'litry') + wpis.litry) * 100) / dystans;
}

/** Komunikaty o nietypowych wartościach. Pola niewypełnione albo błędne są tu `null`. */
export function ostrzezenia(wpis, tankowania) {
  if (!wpis.data) return [];
  const { przed, po } = sasiedzi(wpis, tankowania);
  const lista = [];

  if (wpis.przebieg_km) {
    const poprzedni = przed.findLast(t => t.przebieg_km);
    const nastepny = po.find(t => t.przebieg_km);
    if (poprzedni && wpis.przebieg_km < poprzedni.przebieg_km) {
      lista.push(`Przebieg jest niższy niż przy tankowaniu z ${dataPl(poprzedni.data)} (${km(poprzedni.przebieg_km)}).`);
    } else if (nastepny && wpis.przebieg_km > nastepny.przebieg_km) {
      lista.push(`Przebieg jest wyższy niż przy późniejszym tankowaniu z ${dataPl(nastepny.data)} (${km(nastepny.przebieg_km)}).`);
    }
  }

  if (wpis.kwota_paragonu && wpis.litry) {
    const cena = wpis.kwota_paragonu / wpis.litry;
    const wzor = przed.findLast(t => t.kwota_paragonu) ?? po.find(t => t.kwota_paragonu);
    const wzorcowa = wzor && wzor.kwota_paragonu / wzor.litry;
    if (poza(cena, wzorcowa ? [wzorcowa * 0.75, wzorcowa * 1.25] : CENA)) {
      lista.push(`Nietypowa cena: ${liczba(cena, 2)} zł/l${wzorcowa ? `, a ${dataPl(wzor.data)} było ${liczba(wzorcowa, 2)} zł/l` : ''}. Sprawdź litry i kwotę.`);
    }
  }

  const wychodzi = szacowaneSpalanie(wpis, tankowania);
  if (wychodzi !== null) {
    const odcinki = [...przed, ...po].filter(t => t.spalanie_l_100km != null);
    const srednia = odcinki.length >= ODCINKOW_DO_SREDNIEJ ? srednieSpalanie(odcinki) : null;
    const zakres = srednia ? [srednia * 0.6, srednia * 1.6] : SPALANIE;
    if (poza(wychodzi, zakres)) {
      lista.push(`Nietypowe spalanie: ${spalanie(wychodzi)}${srednia ? `, a średnie to ${spalanie(srednia)}` : ''}. `
        + (wychodzi < zakres[0] ? 'Jeśli po drodze było tankowanie, którego tu nie ma, zaznacz „Brakuje poprzedniego tankowania”.' : 'Sprawdź litry i przebieg.'));
    }
  }
  return lista;
}
