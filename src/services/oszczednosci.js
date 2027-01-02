import { db } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import { jakoZapis } from '../lib/niezapisane';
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

const odmowa = (code, opis) => Object.assign(new Error(opis), { code });
/** `czesciowo` w błędzie: wcześniejszy krok tego samego zapisu jest już w bazie. */
const poZapisie = async (krok) => {
  try {
    await krok();
  } catch (err) {
    throw Object.assign(err, { czesciowo: true });
  }
};

async function wyslijSalda(zmiany, household_id) {
  const wpisane = zmiany.filter(z => z.saldo !== null).map(({ konto_id, miesiac, saldo }) => ({ konto_id, miesiac, saldo, household_id }));
  if (wpisane.length) {
    wynik(await db.budzet.from('salda_oszczednosci').upsert(wpisane, { onConflict: 'konto_id,miesiac' }).select('konto_id'));
  }
  const usun = async () => {
    for (const { konto_id, miesiac } of zmiany.filter(z => z.saldo === null)) {
      wynik(await db.budzet.from('salda_oszczednosci').delete()
        .eq('household_id', household_id).eq('konto_id', konto_id).eq('miesiac', miesiac).select('konto_id'));
    }
  };
  await (wpisane.length ? poZapisie(usun) : usun());
}

/**
 * `zmiany`: [{ konto_id, miesiac, saldo, mozliwe }]; saldo `null` usuwa wpis (brak to nie zero).
 * `mozliwe` to salda, które formularz zna (z otwarcia okna i z własnych prób, `null` = brak).
 * Inne saldo w bazie wpisał ktoś obok: leci ZMIENIONY_OBOK i nic się nie zapisuje. Konto usunięte
 * albo zamknięte w międzyczasie daje KONTO_NIEDOSTEPNE, bo widoki takiego salda nie liczą.
 */
export const zapiszSalda = jakoZapis(async (zmiany, autor) => {
  const household_id = await getHouseholdId(autor);
  const ids = [...new Set(zmiany.map(z => z.konto_id))];
  const [konta, salda] = await Promise.all([
    db.budzet.from('konta_oszczednosci').select('id, zamkniete_od').eq('household_id', household_id).in('id', ids).then(wynik),
    db.budzet.from('salda_oszczednosci').select('konto_id, miesiac, saldo').eq('household_id', household_id)
      .in('konto_id', ids).in('miesiac', [...new Set(zmiany.map(z => z.miesiac))]).then(wynik),
  ]);
  for (const { konto_id, miesiac, saldo, mozliwe } of zmiany) {
    const konto = konta.find(k => k.id === konto_id);
    if (!konto || (konto.zamkniete_od && konto.zamkniete_od <= miesiac)) throw odmowa('KONTO_NIEDOSTEPNE', 'Konto usunięte albo zamknięte');
    const wBazie = salda.find(s => s.konto_id === konto_id && s.miesiac === miesiac)?.saldo ?? null;
    if (wBazie !== saldo && !mozliwe.includes(wBazie)) throw odmowa('ZMIENIONY_OBOK', 'Saldo zmieniono obok');
  }
  await getHouseholdId(autor); // odczyt trwał, konto mogło się zmienić
  await wyslijSalda(zmiany, household_id);
});

/**
 * Nowe konto pod `id` nadanym przez formularz, razem z pierwszym saldem: bez niego byłoby
 * niewidoczne w sumach. `salda`: [{ miesiac, saldo }]; `null` usuwa saldo z wcześniejszej próby.
 */
export const dodajKonto = jakoZapis(async (id, konto, salda, autor) => {
  const household_id = await getHouseholdId(autor);
  wynik(await db.budzet.from('konta_oszczednosci').upsert({ ...konto, id, household_id }, { onConflict: 'id' }).select('id'));
  await poZapisie(async () => {
    await getHouseholdId(autor);
    await wyslijSalda(salda.map(s => ({ ...s, konto_id: id })), household_id);
  });
});

/** Zmienia podane pola. Konto usunięte na innym urządzeniu nie jest w bazie błędem, więc sprawdzamy sami. */
export const zmienKonto = jakoZapis(async (id, zmiany, autor) => {
  const household_id = await getHouseholdId(autor);
  const zmienione = wynik(await db.budzet.from('konta_oszczednosci').update(zmiany).eq('id', id).eq('household_id', household_id).select('id'));
  if (!zmienione.length) throw odmowa('BRAK_WPISU', 'Konto już nie istnieje');
});

/** Tylko konto bez sald; przy saldach baza odmawia (23503). */
export const usunKonto = jakoZapis(async (id, autor) => {
  const household_id = await getHouseholdId(autor);
  wynik(await db.budzet.from('konta_oszczednosci').delete().eq('id', id).eq('household_id', household_id).select('id'));
});
