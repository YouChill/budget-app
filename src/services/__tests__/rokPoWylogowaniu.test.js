import { it, expect, vi } from 'vitest';

// Rok pobierany w chwili wylogowania (#200): odpowiedź nie może trafić do
// sessionStorage, z którego przeczytałby ją następny użytkownik tej karty.
const stan = vi.hoisted(() => ({ zwolnij: null, uzytkownik: 'u1', odRazu: false, zapytan: 0 }));
vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase({
    getSession: async () => ({ data: { session: { user: { id: stan.uzytkownik } } }, error: null }),
    from: (tabela) => {
      const q = {};
      for (const m of ['select', 'eq', 'gte', 'lt', 'order']) q[m] = () => q;
      q.single = async () => ({ data: { id: stan.uzytkownik, household_id: 'h1' }, error: null });
      q.range = () => new Promise(ok => {
        stan.zapytan++;
        stan.zwolnij = () => ok({ data: [{ id: tabela }], count: 1, error: null });
        if (stan.odRazu) stan.zwolnij();
      });
      return q;
    },
  }));

import { ustawBiezacego } from '../../lib/wlasciciel';
import { clearProfileCache, getTransakcjeForYear } from '../api';

it.each([[false, 2], [true, 0]])('wylogowanie w trakcie: %s → wpisów w sessionStorage: %i', async (wylogowanie, ile) => {
  sessionStorage.clear();
  stan.zwolnij = null;
  const rok = getTransakcjeForYear(2026);
  await vi.waitFor(() => expect(stan.zwolnij).not.toBeNull());
  if (wylogowanie) clearProfileCache();
  stan.zwolnij();
  await rok;
  expect(sessionStorage.length).toBe(ile);
});

// Link do hasła B otwarty w karcie A (#222): strona ładuje się od nowa jako B,
// ale sessionStorage karty zostaje.
it('zapamiętany rok widzi tylko osoba, która go pobrała', async () => {
  sessionStorage.clear();
  clearProfileCache();
  stan.odRazu = true;
  const zapytanDla = async (id) => {
    ustawBiezacego(id);
    stan.uzytkownik = id;
    stan.zapytan = 0;
    await getTransakcjeForYear(2026);
    return stan.zapytan;
  };
  expect(await zapytanDla('u1')).toBe(1);
  expect(await zapytanDla('u1')).toBe(0); // z pamięci
  expect(await zapytanDla('u2')).toBe(1);
  ustawBiezacego(undefined);
});
