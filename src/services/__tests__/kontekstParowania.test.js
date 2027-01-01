import { beforeEach, expect, it, vi } from 'vitest';

// Zobowiązania do parowania (#300): wydatek czekający na bank i baza sprzed migracji.
const baza = vi.hoisted(() => ({ kolumna: true, zapytania: [] }));
vi.mock('../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../test/mocks/supabase');
  const ZOBOWIAZANIA = [
    { id: 'z1', status: 'otwarte', transakcja_id: 't1', czeka_na_bank: true },
    { id: 'z2', status: 'otwarte', transakcja_id: null, czeka_na_bank: false },
    { id: 'z3', status: 'otwarte', transakcja_id: null, czeka_na_bank: true }, // wydatek usunięto
  ];
  return mockSupabase({
    getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }),
    from: (tabela) => {
      const z = { tabela };
      const wynik = () => {
        baza.zapytania.push(z);
        if (tabela === 'profiles') return { data: { id: 'u1', household_id: 'h1' } };
        if (tabela === 'zobowiazania') return z.kolumny.includes('czeka_na_bank') && !baza.kolumna ? { data: null, error: { code: '42703' } } : { data: ZOBOWIAZANIA };
        if (tabela === 'transakcje') return { data: z.ids ? [{ id: 't1', data: '2027-03-01' }] : [], count: z.ids ? 1 : 0 };
        return { data: [], count: 0 };
      };
      const q = { then: (ok, zle) => Promise.resolve({ error: null, ...wynik() }).then(ok, zle) };
      for (const m of ['eq', 'gte', 'lte', 'not', 'order', 'range', 'single', 'maybeSingle']) q[m] = () => q;
      q.select = (kolumny) => { z.kolumny = kolumny; return q; };
      q.or = (warunek) => { z.warunek = warunek; return q; };
      q.in = (_, ids) => { z.ids = ids; return q; };
      return q;
    },
  });
});
import { clearProfileCache, getKontekstParowania } from '../api';

beforeEach(() => { baza.kolumna = true; baza.zapytania = []; clearProfileCache(); });
const zobowiazania = () => baza.zapytania.filter(z => z.tabela === 'zobowiazania');

it('czekające zobowiązanie dostaje swój wydatek, spoza okna wyciągu', async () => {
  const k = await getKontekstParowania('2027-01-01', '2027-01-31');
  expect(k.zobowiazania.map(z => z.wydatek?.data ?? null)).toEqual(['2027-03-01', null, null]);
  expect(zobowiazania()).toHaveLength(1);
  expect(zobowiazania()[0].warunek).toContain('czeka_na_bank.is.true');
});

it('baza bez migracji #300: kolejka działa jak dotąd', async () => {
  baza.kolumna = false;
  const k = await getKontekstParowania('2027-01-01', '2027-01-31');
  expect(k.zobowiazania).toHaveLength(3);
  expect(zobowiazania().map(z => z.warunek.includes('czeka_na_bank'))).toEqual([true, false]);
});
