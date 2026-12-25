import { describe, it, expect, vi, beforeEach } from 'vitest';

const baza = vi.hoisted(() => ({ odpowiedz: null, wywolania: [] }));
vi.mock('../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../test/mocks/supabase');
  const zapytanie = (nazwa) => {
    const kroki = [];
    const q = { then: (ok, zle) => Promise.resolve(baza.odpowiedz(nazwa)).then(ok, zle) };
    for (const m of ['select', 'eq', 'gte', 'order', 'limit', 'range']) q[m] = (...a) => { kroki.push([m, ...a]); return q; };
    baza.wywolania.push([nazwa, kroki]);
    return q;
  };
  return mockSupabase({ from: zapytanie, rpc: async (nazwa) => baza.odpowiedz(nazwa) });
});
vi.mock('../api', async (oryginal) => ({ ...(await oryginal()), getUserProfile: vi.fn(async () => ({ household_id: 'h1' })) }));

import * as energia from '../energia';

const ZAPYTANIA = ['getModelZwrotu', 'getPodsumowanieZwrotu', 'getMiesieczne', 'getWydajnosc', 'getFaktury', 'getStanDanych', 'getDzienne', 'getInstalacjaPv'];

beforeEach(() => { baza.wywolania.length = 0; });

describe('dane modułu Prąd', () => {
  it.each(ZAPYTANIA)('%s: błąd bazy wychodzi na zewnątrz, nie zamienia się w pusty wynik', async (nazwa) => {
    baza.odpowiedz = () => ({ data: null, error: { message: 'awaria' } });
    await expect(energia[nazwa]()).rejects.toMatchObject({ message: 'awaria' });
  });

  it('wygasła sesja zgłasza wylogowanie', async () => {
    const wylogowanie = vi.fn();
    window.addEventListener('auth:session-expired', wylogowanie, { once: true });
    baza.odpowiedz = () => ({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } });
    await expect(energia.getModelZwrotu()).rejects.toBeTruthy();
    expect(wylogowanie).toHaveBeenCalled();
  });

  it('każde zapytanie do tabel i widoków filtruje gospodarstwo', async () => {
    baza.odpowiedz = () => ({ data: [], error: null, count: 0 });
    for (const nazwa of ZAPYTANIA) await energia[nazwa]();
    expect(baza.wywolania).toHaveLength(9);
    for (const [, kroki] of baza.wywolania) expect(kroki).toContainEqual(['eq', 'household_id', 'h1']);
  });

  it('nowe gospodarstwo: brak podsumowania i dat, bez błędu', async () => {
    baza.odpowiedz = () => ({ data: [], error: null, count: 0 });
    expect(await energia.getPodsumowanieZwrotu()).toBeNull();
    expect((await energia.getStanDanych()).map(z => z.do)).toEqual([null, null, null]);
  });

  it('ostatnia godzina licznika to doba w Warszawie, nie w UTC', async () => {
    baza.odpowiedz = (nazwa) => ({ data: nazwa === 'licznik_godzinowy' ? [{ od: '2026-07-01T22:00:00+00:00' }] : [{ data: '2026-07-01' }], error: null });
    expect((await energia.getStanDanych()).map(z => z.do)).toEqual(['2026-07-02', '2026-07-01', '2026-07-01']);
  });
});
