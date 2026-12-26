import { beforeEach, expect, it, vi } from 'vitest';

const stan = vi.hoisted(() => ({ wiersze: [], paczki: [] }));
vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase({
    getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }),
    from: () => {
      let wynik = stan.wiersze;
      const q = {
        select: () => q,
        single: async () => ({ data: { id: 'u1', household_id: 'h1' }, error: null }),
        eq: (kolumna, wartosc) => { wynik = wynik.filter(w => w[kolumna] === wartosc); return q; },
        in: (kolumna, lista) => { stan.paczki.push(lista.length); wynik = wynik.filter(w => lista.includes(w[kolumna])); return q; },
        then: (ok, zle) => Promise.resolve({ data: wynik, error: null }).then(ok, zle),
      };
      return q;
    },
  }));

import { getWykluczoneSposrod } from '../api';

beforeEach(() => { stan.paczki = []; });

it('zwraca tylko wykluczone, z pytanych i ze swojego gospodarstwa', async () => {
  const w = (id, status, household_id = 'h1') => ({ id, status, household_id });
  stan.wiersze = [w('a', 'wykluczony'), w('b', 'zatwierdzony'), w('c', 'wykluczony'), w('d', 'wykluczony', 'h2')];
  expect(await getWykluczoneSposrod(['a', 'b', 'd'])).toEqual(new Set(['a']));
});

it('pyta paczkami po 100', async () => {
  const ids = Array.from({ length: 250 }, (_, i) => `id${i}`);
  stan.wiersze = ids.map(id => ({ id, status: 'wykluczony', household_id: 'h1' }));
  expect((await getWykluczoneSposrod(ids)).size).toBe(250);
  expect(stan.paczki).toEqual([100, 100, 50]);
});
