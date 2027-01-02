import { db } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import { jakoZapis } from '../lib/niezapisane';
import { addTransakcja, deleteTransakcja, getHouseholdId, getOsoby, getUserProfile, handleAuthError, updateTransakcja } from './api';

// Auta i tankowania (#288, #289). Koszty pochodzą z budzet.transakcje, więc nic stąd
// nie dolicza się do sum Miesiąca i Roku. Błąd zawsze wychodzi na zewnątrz.

const wynik = ({ data, error }) => {
  if (error) handleAuthError(error);
  return data ?? [];
};

const WYDATEK = 'id, data, kwota, kwota_pelna, kategoria, podkategoria, komentarz';
const wydatki = (household_id) => db.budzet.from('transakcje').select(WYDATEK, { count: 'exact' })
  .eq('household_id', household_id).eq('typ', 'Wydatek');

/** Auta (także nieużywane), tankowania i wydatki na paliwo od najnowszych, sumy miesięczne z bazy i osoby do wydatku. */
export async function getPaliwo() {
  const { household_id: id } = await getUserProfile();
  const [auta, tankowania, miesiace, osoby, naPaliwo] = await Promise.all([
    db.pojazdy.from('auta').select('id, nazwa, paliwo, aktywne_do, kolejnosc')
      .eq('household_id', id).order('kolejnosc').order('created_at').then(wynik),
    fetchAll(() => db.pojazdy.from('v_tankowania')
      .select('id, auto_id, data, litry, przebieg_km, do_pelna, pominieto_poprzednie, kwota_paragonu, transakcja_id, uwagi, created_at, '
        + 'wydatek_kwota, wydatek_data, dystans_odcinka_km, litry_odcinka, spalanie_l_100km, koszt_odcinka', { count: 'exact' })
      .eq('household_id', id).order('data', { ascending: false }).order('created_at', { ascending: false }).order('id')).then(wynik),
    db.pojazdy.from('v_miesieczne')
      .select('miesiac, koszt_wydatkow, liczba_wydatkow, wydatki_bez_tankowania, litry, liczba_tankowan, tankowania_bez_wydatku, spalanie_l_100km, koszt_km')
      .eq('household_id', id).order('miesiac').then(wynik),
    getOsoby(),
    fetchAll(() => wydatki(id).eq('kategoria', 'Transport').eq('podkategoria', 'Paliwo')
      .order('data', { ascending: false }).order('id')).then(wynik),
  ]);
  return { auta, tankowania, miesiace, osoby, wydatki: naPaliwo };
}

/** Wszystkie wydatki z okresu (włącznie z oboma dniami), do ręcznego łączenia. */
export async function getWydatkiOkresu(od, doDnia) {
  const { household_id: id } = await getUserProfile();
  return wynik(await fetchAll(() => wydatki(id).gte('data', od).lte('data', doDnia).order('data').order('id')));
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
export const dodajAuto = jakoZapis(async (id, auto, autor) => {
  const household_id = await getHouseholdId(autor);
  wynik(await auta().upsert({ ...auto, id, household_id }, { onConflict: 'id' }).select('id'));
});
export const zmienAuto = jakoZapis((id, zmiany, autor) => zmien(auta, id, zmiany, autor));
/** Tylko auto bez tankowań; przy tankowaniach baza odmawia (23503). */
export const usunAuto = jakoZapis((id, autor) => usun(auta, id, autor));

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
export const dodajTankowanie = jakoZapis(async (id, pola, { wydatek = null, cofnijWydatek = null } = {}, autor = undefined) => {
  if (wydatek) await zapiszWydatek(wydatek, autor);
  try {
    const household_id = await getHouseholdId(autor);
    // Bez wydatku połączenia nie ruszamy: po poprzedniej próbie mogło je dodać inne urządzenie.
    const polaczenie = wydatek || cofnijWydatek ? { transakcja_id: wydatek?.id ?? null } : {};
    wynik(await tankowania().upsert({ ...pola, id, household_id, ...polaczenie }, { onConflict: 'id' }).select('id'));
  } catch (err) {
    throw wydatek ? Object.assign(err, { czesciowo: true }) : err;
  }
  if (!wydatek && cofnijWydatek) await deleteTransakcja(cofnijWydatek, autor);
});
export const zmienTankowanie = jakoZapis((id, zmiany, autor) => zmien(tankowania, id, zmiany, autor));
/** Połączony wydatek zostaje. */
export const usunTankowanie = jakoZapis((id, autor) => usun(tankowania, id, autor));

/**
 * Zmienia samo połączenie, i tylko gdy tankowanie ma jeszcze wydatek `bylo` (null = żadnego).
 * Gdy ma już `bedzie`, poprzednia próba dotarła. Wydatek zajęty przez inne tankowanie daje 23505.
 */
async function zmienPolaczenie(id, bylo, bedzie, autor) {
  const household_id = await getHouseholdId(autor);
  const wlasne = (q) => q.eq('id', id).eq('household_id', household_id);
  const zmiana = wlasne(tankowania().update({ transakcja_id: bedzie }));
  const zmienione = wynik(await (bylo === null ? zmiana.is('transakcja_id', null) : zmiana.eq('transakcja_id', bylo)).select('id'));
  if (zmienione.length) return;
  const [wpis] = wynik(await wlasne(tankowania().select('id, transakcja_id')));
  if (!wpis) throw Object.assign(new Error('Wpis już nie istnieje'), { code: 'BRAK_WPISU' });
  if (wpis.transakcja_id !== bedzie) throw Object.assign(new Error('Połączenie zmieniono obok'), { code: 'ZMIENIONY_OBOK' });
}
export const polaczZWydatkiem = jakoZapis((id, wydatekId, autor) => zmienPolaczenie(id, null, wydatekId, autor));
export const rozlaczWydatek = jakoZapis((id, wydatekId, autor) => zmienPolaczenie(id, wydatekId, null, autor));
