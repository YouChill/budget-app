import { it, expect, vi } from 'vitest';

// Rok pobierany w chwili wylogowania (#200): odpowiedź nie może trafić do
// sessionStorage, z którego przeczytałby ją następny użytkownik tej karty.
const stan = vi.hoisted(() => ({ zwolnij: null }));
vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase({
    getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }),
    from: (tabela) => {
      const q = {};
      for (const m of ['select', 'eq', 'gte', 'lt', 'order']) q[m] = () => q;
      q.single = async () => ({ data: { id: 'u1', household_id: 'h1' }, error: null });
      q.range = () => new Promise(ok => { stan.zwolnij = () => ok({ data: [{ id: tabela }], count: 1, error: null }); });
      return q;
    },
  }));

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
