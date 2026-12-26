import { db } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import { LIMIT_CZASU } from '../lib/limitCzasu';
import { getHouseholdId, getUserProfile, handleAuthError } from './api';

// Dane modułu Prąd: widoki z #168, funkcje modelu z #169 i tabele schematu
// `energia`. Błąd zawsze wychodzi na zewnątrz — widok pokazuje komunikat, nie zera.

const wynik = ({ data, error }) => {
  if (error) handleAuthError(error);
  return data ?? [];
};
const gospodarstwo = async () => (await getUserProfile()).household_id;
const dataWarszawska = (chwila) => new Date(chwila).toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });

/** Dzisiejsza data (RRRR-MM-DD) w strefie, w której baza liczy doby. */
export const dzis = () => dataWarszawska(Date.now());

/** Model zwrotu rok po roku; pusta lista = brak danych inwestycji. */
export const getModelZwrotu = async () => wynik(await db.energia.rpc('model_zwrotu'));

export const getPodsumowanieZwrotu = async () => wynik(await db.energia.rpc('model_zwrotu_podsumowanie'))[0] ?? null;

export async function getMiesieczne() {
  const id = await gospodarstwo();
  return wynik(await fetchAll(() => db.energia
    .from('v_miesieczne')
    .select(
      'miesiac, pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh, saldo_rozliczenia_kwh, zrodlo, '
      + 'kompletnosc_bil_proc, godziny_szacowane, ogrzewanie_kwh, cwu_kwh, dni_miesiaca, dni_ogrzewanie, dni_cwu, '
      + 'produkcja_kwh, uzysk_kwh_kwp, produkcja_na_naslonecznienie, naslonecznienie_kwh_m2, autokonsumpcja_kwh',
      { count: 'exact' },
    )
    .eq('household_id', id)
    .order('miesiac')));
}

/** Doby od `od` włącznie. Widok ma ponad 1000 wierszy, stąd stronicowanie. */
export async function getDzienne(od) {
  const id = await gospodarstwo();
  return wynik(await fetchAll(() => db.energia
    .from('v_dzienne')
    .select('data, sezon_od, sezon, oddanie_kwh, godziny_brak_odczytu, godziny_szacowane, naslonecznienie_kwh_m2, '
      + 'ogrzewanie_kwh, cwu_kwh, temp_pompy_c', { count: 'exact' })
    .eq('household_id', id)
    .gte('data', od)
    .order('data')));
}

/** Uruchomienie inwestycji i kolejne moce instalacji PV (łączna moc od daty `od`). */
export async function getInstalacjaPv() {
  const id = await gospodarstwo();
  const [inwestycja, moce] = await Promise.all([
    db.energia.from('inwestycja').select('data_uruchomienia').eq('household_id', id).then(wynik),
    db.energia.from('instalacja').select('od, typ, moc_kw').eq('household_id', id).order('od').then(wynik),
  ]);
  return {
    uruchomienie: inwestycja[0]?.data_uruchomienia ?? null,
    moce: moce.filter(m => m.typ === 'pv' && m.moc_kw != null).map(({ od, moc_kw }) => ({ od, moc_kw })),
  };
}

export async function getWydajnosc() {
  const id = await gospodarstwo();
  return wynik(await db.energia.from('v_wydajnosc').select('*').eq('household_id', id).order('sezon_od'));
}

export async function getFaktury() {
  const id = await gospodarstwo();
  return wynik(await fetchAll(() => db.energia
    .from('faktury')
    .select('id, numer, typ, okres_od, okres_do, data_wystawienia, kwota_brutto, zuzycie_kwh, uwagi', { count: 'exact' })
    .eq('household_id', id)
    .order('okres_od')
    .order('id')));
}

/** Ostatni dzień z danymi w każdym źródle (null = brak danych). */
export async function getStanDanych() {
  const id = await gospodarstwo();
  const ostatni = (zapytanie, pole) =>
    zapytanie.eq('household_id', id).order(pole, { ascending: false }).limit(1).then(o => wynik(o)[0]?.[pole] ?? null);
  const [licznik, pompa, pogoda] = await Promise.all([
    ostatni(db.energia.from('licznik_godzinowy').select('od'), 'od'),
    ostatni(db.energia.from('pompa_dzienna').select('data'), 'data'),
    ostatni(db.energia.from('pogoda_dzienna').select('data'), 'data'),
  ]);
  return [
    { zrodlo: 'eLicznik', do: licznik && dataWarszawska(licznik) },
    { zrodlo: 'Aquarea', do: pompa },
    { zrodlo: 'Pogoda', do: pogoda },
  ];
}

export async function getSezony() {
  const id = await gospodarstwo();
  return wynik(await db.energia.from('v_sezony').select('*').eq('household_id', id).order('sezon_od'));
}

export async function getProfilDoby() {
  const id = await gospodarstwo();
  return wynik(await db.energia.from('v_profil_godzinowy')
    .select('sezon_od, sezon, godzina, pobor_bil_sr_grzewcze_kwh').eq('household_id', id).order('sezon_od').order('godzina'));
}

export async function getTaryfy() {
  const id = await gospodarstwo();
  return wynik(await db.energia.from('taryfy')
    .select('id, od, do, taryfa, cena_kwh_brutto, cena_ponad_limit_brutto, limit_kwh, uwagi')
    .eq('household_id', id).order('od', { ascending: false }));
}

/** Dziennik ustawień razem z policzonym efektem, od najnowszej zmiany. */
export async function getZmiany() {
  const id = await gospodarstwo();
  const [wpisy, efekty] = await Promise.all([
    db.energia.from('zmiany_ustawien').select('id, od, do, kategoria, opis, parametry, wynik')
      .eq('household_id', id).order('od', { ascending: false }).then(wynik),
    db.energia.from('v_zmiany_efekt').select('*').eq('household_id', id).then(wynik),
  ]);
  const wgId = new Map(efekty.map(e => [e.zmiana_id, e]));
  return wpisy.map(w => ({ ...w, efekt: wgId.get(w.id) ?? null }));
}

// ── Zapis: dziennik, taryfy, faktury ─────────────────────────────────────────

const TABELE = {
  zmiany: () => db.energia.from('zmiany_ustawien'),
  taryfy: () => db.energia.from('taryfy'),
  faktury: () => db.energia.from('faktury'),
};

/** Zapis mógł dotrzeć albo nie: limit czasu, a zerwane połączenie i odpowiedź bramki nie mają kodu. */
export const wynikNieznany = (err) =>
  err?.code === LIMIT_CZASU || (!err?.code && !err?.brakSesji && !(err instanceof RangeError));

// `autor` to zalogowany w chwili kliknięcia: po zmianie konta zapis rzuca ZmianaKonta (#200).

async function zmien(tabela, id, zmiany, warunki, household_id) {
  let zapytanie = TABELE[tabela]().update(zmiany).eq('id', id).eq('household_id', household_id);
  for (const [pole, wartosc] of Object.entries(warunki)) {
    zapytanie = wartosc === null ? zapytanie.is(pole, null) : zapytanie.eq(pole, wartosc);
  }
  // Zmiana wpisu usuniętego na innym urządzeniu nie jest w bazie błędem.
  if (wynik(await zapytanie.select('id')).length) return;
  throw Object.keys(warunki).length
    ? Object.assign(new Error('Wpis zmieniono albo usunięto'), { code: 'ZMIENIONY_OBOK' })
    : Object.assign(new Error('Wpis już nie istnieje'), { code: 'BRAK_WPISU' });
}

/**
 * Zmienia podane pola wpisu (#233). `warunki`: pola, których nie zmieniamy, ale od
 * których zależy poprawność zmiany; gdy mają w bazie inną wartość, nic się nie
 * zapisuje i leci ZMIENIONY_OBOK.
 */
export async function zmienWpis(tabela, id, zmiany, { warunki = {}, autor } = {}) {
  await zmien(tabela, id, zmiany, warunki, await getHouseholdId(autor));
}

/**
 * Dodaje wpis pod `id` nadanym przez formularz. `poprawki` podaje się, gdy wynik
 * którejś wcześniejszej próby z tym samym `id` jest nieznany (#251, #235): to pola
 * zmienione od tamtych prób, `{}` = żadne. Jeśli tamta próba się zapisała,
 * zmieniamy tylko je. Sam kod 23505 nie wystarcza: daje go też cudzy numer
 * faktury, a przy złej wartości baza w ogóle nie dochodzi do sprawdzenia `id`.
 * `zapisanaWczesniejsza` w błędzie: w bazie na pewno jest wpis bez tych poprawek.
 */
export async function dodajWpis(tabela, id, pola, { poprawki = null, warunki = {}, autor } = {}) {
  const household_id = await getHouseholdId(autor);
  const { error } = await TABELE[tabela]().insert({ ...pola, id, household_id }).select('id');
  if (!error) return;
  if (!poprawki || !/^2[23]/.test(error.code ?? '')) handleAuthError(error);

  const zapisany = wynik(await TABELE[tabela]().select('id').eq('id', id).eq('household_id', household_id));
  if (!zapisany.length) throw error;
  if (!/^23(505|P01)$/.test(error.code)) throw Object.assign(error, { zapisanaWczesniejsza: true });
  if (!Object.keys(poprawki).length) return;
  try {
    await zmien(tabela, id, poprawki, warunki, household_id);
  } catch (err) {
    throw err.code === 'BRAK_WPISU' || wynikNieznany(err) ? err : Object.assign(err, { zapisanaWczesniejsza: true });
  }
}

export async function usunWpis(tabela, id, autor = undefined) {
  const household_id = await getHouseholdId(autor);
  wynik(await TABELE[tabela]().delete().eq('id', id).eq('household_id', household_id).select('id'));
}
