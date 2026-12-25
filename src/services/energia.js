import { db } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import { getUserProfile, handleAuthError } from './api';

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
    .select('data, sezon_od, sezon, oddanie_kwh, godziny_brak_odczytu, godziny_szacowane, naslonecznienie_kwh_m2', { count: 'exact' })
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
    .select('id, numer, typ, okres_od, okres_do, data_wystawienia, kwota_brutto, uwagi', { count: 'exact' })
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
