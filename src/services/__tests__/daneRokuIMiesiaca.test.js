import { it, expect, vi, beforeEach, describe } from 'vitest';

// Prawdziwe api.js na atrapie bazy z odpowiedziami rozstrzyganymi ręcznie.
const stan = vi.hoisted(() => ({ czytanie: null, bledy: [], bladZapisu: null }));
vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase({
    getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }),
    from: (tabela) => {
      const q = {};
      let zapis = false;
      for (const m of ['select', 'eq', 'gte', 'lt', 'order']) q[m] = () => q;
      q.delete = () => { zapis = true; return q; };
      q.single = async () => ({ data: { id: 'u1', household_id: 'h1' }, error: null });
      q.range = () => (stan.czytanie
        ? new Promise(ok => { stan.czytanie = () => ok({ data: [{ id: 't' }], count: 1, error: null }); })
        : Promise.resolve({ data: [{ id: 't' }], count: 1, error: null }));
      q.then = (ok, zle) => Promise.resolve(
        zapis ? { error: stan.bladZapisu }
          : stan.bledy.includes(tabela) ? { data: null, error: new Error('500') } : { data: [], error: null }
      ).then(ok, zle);
      return q;
    },
  }));

import { deleteTransakcja, getAllData, getTransakcjeForYear } from '../api';
import { poUniewaznieniu } from '../../lib/pamiecRoku';

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(stan, { czytanie: null, bledy: [], bladZapisu: null });
});

describe('getTransakcjeForYear (#220)', () => {
  it.each([[null], [new Error('zgubiona odpowiedź')]])('zapis w trakcie pobierania: dane sprzed zapisu nie trafiają do pamięci (błąd zapisu: %s)', async (blad) => {
    stan.bladZapisu = blad;
    const pierwsza = () => {};
    stan.czytanie = pierwsza;
    const rok = getTransakcjeForYear(2026);
    await vi.waitFor(() => expect(stan.czytanie).not.toBe(pierwsza));
    const powiadom = vi.fn();
    const wypisz = poUniewaznieniu(powiadom);
    await deleteTransakcja('t').catch(() => {});
    wypisz();
    expect(powiadom).toHaveBeenCalledTimes(1);
    stan.czytanie();
    expect(await rok).toEqual([{ id: 't' }]);
    expect(sessionStorage.length).toBe(0);
  });

  it('bez zapisu w trakcie rok jest zapamiętany', async () => {
    await getTransakcjeForYear(2026);
    expect(JSON.parse(sessionStorage.getItem('yearly_transakcje_2026'))).toEqual([{ id: 't' }]);
  });
});

describe('getAllData (#221)', () => {
  it('błąd słownika to null, a nie pusta lista', async () => {
    stan.bledy = ['kategorie', 'osoby'];
    expect(await getAllData(1, 2026)).toEqual({ transakcje: [{ id: 't' }], kategorie: null, osoby: null });
    stan.bledy = [];
    expect(await getAllData(1, 2026)).toMatchObject({ kategorie: { Wydatek: {}, Przychód: {} }, osoby: [] });
  });
});
