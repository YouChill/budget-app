import { db } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import { addTransakcja, deleteTransakcja, getHouseholdId, getOsoby, getUserProfile, handleAuthError, updateTransakcja } from './api';

// Auta i tankowania (#288, #289). Koszty pochodzą z budzet.transakcje, więc nic stąd
// nie dolicza się do sum Miesiąca i Roku. Błąd zawsze wychodzi na zewnątrz.

const wynik = ({ data, error }) => {
  if (error) handleAuthError(error);
  return data ?? [];
};

/** Auta (także nieużywane), tankowania od najnowszych, sumy miesięczne z bazy i osoby do wydatku. */
export async function getPaliwo() {
  const { household_id: id } = await getUserProfile();
  const [auta, tankowania, miesiace, osoby] = await Promise.all([
    db.pojazdy.from('auta').select('id, nazwa, paliwo, aktywne_do, kolejnosc')
      .eq('household_id', id).order('kolejnosc').order('created_at').then(wynik),
    fetchAll(() => db.pojazdy.from('v_tankowania')
      .select('id, auto_id, data, litry, przebieg_km, do_pelna, pominieto_poprzednie, kwota_paragonu, transakcja_id, uwagi, created_at, '
        + 'wydatek_kwota, dystans_odcinka_km, litry_odcinka, spalanie_l_100km, koszt_odcinka', { count: 'exact' })
      .eq('household_id', id).order('data', { ascending: false }).order('created_at', { ascending: false }).order('id')).then(wynik),
    db.pojazdy.from('v_miesieczne')
      .select('miesiac, koszt_wydatkow, liczba_wydatkow, wydatki_bez_tankowania, litry, liczba_tankowan, tankowania_bez_wydatku, spalanie_l_100km, koszt_km')
      .eq('household_id', id).order('miesiac').then(wynik),
    getOsoby(),
  ]);
  return { auta, tankowania, miesiace, osoby };
}

// `autor` to zalogowany w chwili kliknięcia: po zmianie konta zapis rzuca ZmianaKonta (#200).
// Każdy zapis można bezpiecznie powtórzyć, gdy nie wiadomo, czy poprzedni dotarł.

async function zmien(tabela, id, zmiany, autor) {
  const household_id = await getHouseholdId(autor);
  const zmienione = wynik(await tabela().update(zmiany).eq('id', id).eq('household_id', household_id).select('id'));
  // Wpis usunięty na innym urządzeniu nie jest w bazie błędem, więc sprawdzamy sami.
  if (!zmienione.length) throw Object.assign(new Error('Wpis już nie istnieje'), { code: 'BRAK_WPISU' });
}
async function usun(tabela, id, autor) {
  const household_id = await getHouseholdId(autor);
  wynik(await tabela().delete().eq('id', id).eq('household_id', household_id).select('id'));
}
const auta = () => db.pojazdy.from('auta');
const tankowania = () => db.pojazdy.from('tankowania');

/** Nowe auto pod `id` nadanym przez formularz. */
export async function dodajAuto(id, auto, autor) {
  const household_id = await getHouseholdId(autor);
  wynik(await auta().upsert({ ...auto, id, household_id }, { onConflict: 'id' }).select('id'));
}
export const zmienAuto = (id, zmiany, autor) => zmien(auta, id, zmiany, autor);
/** Tylko auto bez tankowań; przy tankowaniach baza odmawia (23503). */
export const usunAuto = (id, autor) => usun(auta, id, autor);

/** Ponowiony zapis mógł zastać wydatek z poprzedniej próby, z inną kwotą lub datą. */
async function zapiszWydatek(wydatek, autor) {
  const { duplicate } = await addTransakcja(wydatek, autor);
  if (duplicate) await updateTransakcja(wydatek.id, wydatek, autor);
}

/**
 * Nowe tankowanie pod `id` nadanym przez formularz. `wydatek` (transakcja z własnym `id`)
 * zapisuje się pierwszy, bo tankowanie na niego wskazuje; `czesciowo` w błędzie znaczy, że
 * wydatek już jest. `cofnijWydatek`: id wydatku z poprzedniej próby, z którego zrezygnowano.
 */
export async function dodajTankowanie(id, pola, { wydatek = null, cofnijWydatek = null } = {}, autor = undefined) {
  if (wydatek) await zapiszWydatek(wydatek, autor);
  try {
    const household_id = await getHouseholdId(autor);
    wynik(await tankowania().upsert({ ...pola, id, household_id, transakcja_id: wydatek?.id ?? null }, { onConflict: 'id' }).select('id'));
  } catch (err) {
    throw wydatek ? Object.assign(err, { czesciowo: true }) : err;
  }
  if (!wydatek && cofnijWydatek) await deleteTransakcja(cofnijWydatek, autor);
}
export const zmienTankowanie = (id, zmiany, autor) => zmien(tankowania, id, zmiany, autor);
/** Połączony wydatek zostaje. */
export const usunTankowanie = (id, autor) => usun(tankowania, id, autor);
