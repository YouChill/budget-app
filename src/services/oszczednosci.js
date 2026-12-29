import { db } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import { getHouseholdId, getUserProfile, handleAuthError } from './api';

// Konta oszczędnościowe i salda na koniec miesiąca (#291, #292). To stan kont, więc
// nic stąd nie wchodzi do sum Miesiąca i Roku. Błąd zawsze wychodzi na zewnątrz.

const wynik = ({ data, error }) => {
  if (error) handleAuthError(error);
  return data ?? [];
};

/** Konta (także zamknięte), wpisane salda i podsumowanie po miesiącach z bazy. */
export async function getOszczednosci() {
  const { household_id: id } = await getUserProfile();
  const [konta, salda, miesiace] = await Promise.all([
    db.budzet.from('konta_oszczednosci').select('id, nazwa, rodzaj, opakowanie, kolejnosc, zamkniete_od')
      .eq('household_id', id).order('kolejnosc').order('created_at').then(wynik),
    fetchAll(() => db.budzet.from('salda_oszczednosci').select('konto_id, miesiac, saldo', { count: 'exact' })
      .eq('household_id', id).order('miesiac').order('konto_id')).then(wynik),
    db.budzet.from('v_oszczednosci_miesieczne')
      .select('miesiac, stan, przyrost, dodane, zamkniete, konta, konta_z_wpisem, komplet, przyrost_pewny')
      .eq('household_id', id).order('miesiac').then(wynik),
  ]);
  return { konta, salda, miesiace };
}

// `autor` to zalogowany w chwili kliknięcia: po zmianie konta zapis rzuca ZmianaKonta (#200).
// Każdy zapis można bezpiecznie powtórzyć, gdy nie wiadomo, czy poprzedni dotarł.

/** `zmiany`: [{ konto_id, miesiac, saldo }]; saldo `null` usuwa wpis (brak to nie zero). */
export async function zapiszSalda(zmiany, autor) {
  const household_id = await getHouseholdId(autor);
  const wpisane = zmiany.filter(z => z.saldo !== null).map(z => ({ ...z, household_id }));
  if (wpisane.length) {
    wynik(await db.budzet.from('salda_oszczednosci').upsert(wpisane, { onConflict: 'konto_id,miesiac' }).select('konto_id'));
  }
  for (const { konto_id, miesiac } of zmiany.filter(z => z.saldo === null)) {
    wynik(await db.budzet.from('salda_oszczednosci').delete()
      .eq('household_id', household_id).eq('konto_id', konto_id).eq('miesiac', miesiac).select('konto_id'));
  }
}

/** Nowe konto pod `id` nadanym przez formularz, razem z pierwszym saldem: bez niego byłoby niewidoczne w sumach. */
export async function dodajKonto(id, konto, pierwszeSaldo, autor) {
  const household_id = await getHouseholdId(autor);
  wynik(await db.budzet.from('konta_oszczednosci').upsert({ ...konto, id, household_id }, { onConflict: 'id' }).select('id'));
  await zapiszSalda([{ ...pierwszeSaldo, konto_id: id }], autor);
}

/** Zmienia podane pola. Konto usunięte na innym urządzeniu nie jest w bazie błędem, więc sprawdzamy sami. */
export async function zmienKonto(id, zmiany, autor) {
  const household_id = await getHouseholdId(autor);
  const zmienione = wynik(await db.budzet.from('konta_oszczednosci').update(zmiany).eq('id', id).eq('household_id', household_id).select('id'));
  if (!zmienione.length) throw Object.assign(new Error('Konto już nie istnieje'), { code: 'BRAK_WPISU' });
}

/** Tylko konto bez sald; przy saldach baza odmawia (23503). */
export async function usunKonto(id, autor) {
  const household_id = await getHouseholdId(autor);
  wynik(await db.budzet.from('konta_oszczednosci').delete().eq('id', id).eq('household_id', household_id).select('id'));
}
