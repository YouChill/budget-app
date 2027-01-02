import { db } from '../lib/supabase';
import { jakoZapis } from '../lib/niezapisane';
import { fetchAll } from '../lib/fetchAll';
import { getAliasyKontrahentow, getHouseholdId, getOsoby, getUserProfile, handleAuthError } from './api';

// Gaz, woda i ścieki (#287, #298). Kwoty żyją w budzet.transakcje; fakturę razem z wydatkiem
// zapisuje jedna funkcja bazy, więc nie ma stanu „w połowie”. Błąd zawsze wychodzi na zewnątrz.

const wynik = ({ data, error }) => {
  if (error) handleAuthError(error);
  return data ?? [];
};
const blad = (kod, tekst) => Object.assign(new Error(tekst), { code: kod });

const FAKTURA = 'id, rodzaj, numer, okres_od, okres_do, typ, zuzycie_m3, zuzycie_kwh, wspolczynnik, uwagi, transakcja_id, created_at, '
  + 'wydatek_data, wydatek_kwota, udzial, osoba, kwota_pelna, kontrahent, termin, data_wystawienia, czeka_na_bank, potwierdzony, '
  + 'nachodzi_rozliczenie, koszt_okresu, cena_m3, cena_kwh';

// Cały rachunek wpisany potem w Miesiącu: podziału już nie ma, choć baza pamięta ułamek.
const bezCofnietego = (f) => (f.udzial && f.wydatek_kwota === f.kwota_pelna ? { ...f, udzial: null } : f);

/** Faktury i odczyty od najnowszych, zużycie i koszty po miesiącach oraz podpowiedzi do formularza. */
export async function getMedia(rodzaje) {
  const { household_id: id } = await getUserProfile();
  const [faktury, odczyty, zuzycie, koszty, osoby, aliasy] = await Promise.all([
    fetchAll(() => db.media.from('v_faktury').select(FAKTURA, { count: 'exact' }).eq('household_id', id).in('rodzaj', rodzaje)
      .order('okres_do', { ascending: false }).order('created_at', { ascending: false }).order('id')).then(wynik),
    fetchAll(() => db.media.from('odczyty').select('id, licznik, data, stan_m3, uwagi', { count: 'exact' }).eq('household_id', id).in('licznik', rodzaje)
      .order('data', { ascending: false }).order('id')).then(wynik),
    fetchAll(() => db.media.from('v_zuzycie_miesieczne').select('rodzaj, miesiac, zuzycie_m3, zuzycie_kwh, pelny, szacowany', { count: 'exact' })
      .eq('household_id', id).in('rodzaj', rodzaje).order('miesiac').order('rodzaj')).then(wynik),
    fetchAll(() => db.media.from('v_koszty_miesieczne').select('rodzaj, miesiac, koszt, czekaja_na_bank', { count: 'exact' })
      .eq('household_id', id).in('rodzaj', rodzaje).order('miesiac').order('rodzaj')).then(wynik),
    getOsoby(),
    getAliasyKontrahentow(),
  ]);
  return { faktury: faktury.map(bezCofnietego), odczyty, zuzycie, koszty, osoby, sprzedawcy: [...new Set([...faktury.map(f => f.kontrahent).filter(Boolean), ...aliasy.map(a => a.kontrahent)])] };
}

// `autor` to zalogowany w chwili kliknięcia: po zmianie konta zapis rzuca ZmianaKonta (#200).
// Każdy zapis można bezpiecznie powtórzyć, gdy nie wiadomo, czy poprzedni dotarł.

const KANDYDAT = 'id, data, kwota, kwota_pelna, kategoria, podkategoria, komentarz';

/** Wydatki, które mogą być już tym rachunkiem. Samo nic się nie łączy, wybiera użytkownik. */
export async function kandydaciWydatku({ rodzaj, kwota_pelna, udzial, data_wystawienia, termin, numer }) {
  return wynik(await db.media.rpc('kandydaci_wydatku', {
    p_rodzaj: rodzaj, p_kwota_pelna: kwota_pelna, p_udzial: udzial, p_data_wystawienia: data_wystawienia, p_termin: termin, p_numer: numer,
  }));
}
/** Wydatek wskazany przez bazę w błędzie MD002 jako należący już do tego dokumentu. */
export async function getWydatek(id) {
  const household_id = await getHouseholdId();
  return wynik(await db.budzet.from('transakcje').select(KANDYDAT).eq('id', id).eq('household_id', household_id).eq('typ', 'Wydatek'));
}

const zapisz = async (id, pola, wydatek) => wynik(await db.media.rpc('zapisz_fakture', { p: { ...pola, id, wydatek } }));

/** Nowa faktura pod `id` z formularza. `wydatek`: opis i wybór { tryb, id } albo null (samo zużycie). */
export const dodajFakture = jakoZapis(async (id, pola, wydatek, autor) => {
  await getHouseholdId(autor);
  return zapisz(id, pola, wydatek);
});

const POLA = ['rodzaj', 'numer', 'okres_od', 'okres_do', 'typ', 'zuzycie_m3', 'zuzycie_kwh', 'wspolczynnik', 'uwagi'];
const OPIS_WYDATKU = ['kwota_pelna', 'udzial', 'osoba', 'termin', 'data_wystawienia', 'kontrahent'];
const KWOTOWE = ['kwota_pelna', 'udzial', 'osoba', 'termin'];
const wybierz = (rekord, pola) => Object.fromEntries(pola.map(p => [p, rekord[p] ?? null]));

/**
 * Zmiana faktury. Baza zapisuje jej cały stan, więc pola niezmienione w formularzu bierzemy
 * ze świeżego odczytu: poprawka innego pola z drugiego urządzenia zostaje.
 * `zmianyWydatku`: pola OPIS_WYDATKU i `bez_banku`; `wybor`: { tryb, id }, gdy faktura dostaje wydatek.
 */
export const zmienFakture = jakoZapis(async (id, zmiany, { zmianyWydatku = {}, wybor = null } = {}, autor = undefined) => {
  const household_id = await getHouseholdId(autor);
  const [teraz] = wynik(await db.media.from('v_faktury').select(FAKTURA).eq('id', id).eq('household_id', household_id)).map(bezCofnietego);
  if (!teraz) throw blad('BRAK_WPISU', 'Faktura już nie istnieje'); // zapis utworzyłby ją od nowa
  const pola = { ...wybierz(teraz, POLA), ...zmiany };
  if (wybor) return zapisz(id, pola, { ...zmianyWydatku, ...wybor });

  const rozne = (nazwy) => nazwy.some(n => zmianyWydatku[n] !== undefined && zmianyWydatku[n] !== (teraz[n] ?? null));
  const bezBanku = !teraz.czeka_na_bank && !teraz.potwierdzony;
  const ruszaWydatek = rozne(OPIS_WYDATKU) || (zmianyWydatku.bez_banku ?? bezBanku) !== bezBanku || pola.numer !== (teraz.numer ?? null);
  if (!ruszaWydatek) return zapisz(id, pola, null);
  if (!teraz.transakcja_id) {
    // Wydatek rozłączono albo usunięto w międzyczasie; sam numer można poprawić i bez niego.
    if (Object.keys(zmianyWydatku).length) throw blad('ZMIENIONY_OBOK', 'Faktura nie ma już wydatku');
    return zapisz(id, pola, null);
  }
  const kwotowe = rozne(KWOTOWE);
  if (kwotowe && !teraz.czeka_na_bank) throw blad('MD003', 'Wydatek nie czeka już na bank');
  return zapisz(id, pola, {
    bez_banku: bezBanku, ...wybierz(teraz, OPIS_WYDATKU), ...zmianyWydatku,
    // „istniejacy” poprawia dokument i sprzedawcę, a kwotę i datę wydatku zostawia.
    tryb: kwotowe ? 'nowy' : 'istniejacy', id: teraz.transakcja_id,
  });
});

/** Wydatek zostaje i nadal czeka na bank, jeśli czekał. */
export const rozlaczFakture = jakoZapis(async (id, autor) => {
  await getHouseholdId(autor);
  wynik(await db.media.rpc('rozlacz_fakture', { p_faktura_id: id }));
});
/** Wydatku potwierdzonego przez bank nie usuwa (MD003). */
export const usunFakture = jakoZapis(async (id, zWydatkiem, autor) => {
  await getHouseholdId(autor);
  wynik(await db.media.rpc('usun_fakture', { p_faktura_id: id, p_usun_wydatek: zWydatkiem }));
});

/** Nowy odczyt pod `id` nadanym przez formularz. Druga data tego samego licznika daje 23505. */
export const dodajOdczyt = jakoZapis(async (id, odczyt, autor) => {
  const household_id = await getHouseholdId(autor);
  wynik(await db.media.from('odczyty').upsert({ ...odczyt, id, household_id }, { onConflict: 'id' }).select('id'));
});
export const zmienOdczyt = jakoZapis(async (id, zmiany, autor) => {
  const household_id = await getHouseholdId(autor);
  const zmienione = wynik(await db.media.from('odczyty').update(zmiany).eq('id', id).eq('household_id', household_id).select('id'));
  if (!zmienione.length) throw blad('BRAK_WPISU', 'Odczyt już nie istnieje');
});
export const usunOdczyt = jakoZapis(async (id, autor) => {
  const household_id = await getHouseholdId(autor);
  wynik(await db.media.from('odczyty').delete().eq('id', id).eq('household_id', household_id).select('id'));
});
