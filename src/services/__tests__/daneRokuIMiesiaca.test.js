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
      for (const m of ['insert', 'update', 'delete']) q[m] = () => { zapis = true; return q; };
      q.single = async () => (zapis
        ? { data: { id: 'n' }, error: stan.bladZapisu }
        : { data: { id: 'u1', household_id: 'h1' }, error: null });
      q.range = () => (stan.bledy.includes(tabela) ? Promise.resolve({ data: null, error: new Error('500') }) : stan.czytanie
        ? new Promise(ok => { stan.czytanie = () => ok({ data: [{ id: 't' }], count: 1, error: null }); })
        : Promise.resolve({ data: [{ id: 't' }], count: 1, error: null }));
      q.then = (ok, zle) => Promise.resolve(
        zapis ? { data: [{ id: 't' }], error: stan.bladZapisu }
          : stan.bledy.includes(tabela) ? { data: null, error: new Error('500') } : { data: [], error: null }
      ).then(ok, zle);
      return q;
    },
    rpc: async () => ({ data: {}, error: stan.bladZapisu }),
  }));

import {
  addTransakcja, addTransakcjeBatch, deleteTransakcja, getAllData, getTransakcjeForYear,
  importujTransakcje, updateTransakcja, zatwierdzKolejke,
} from '../api';
import { kiedyPytano } from '../../lib/chwilaPytania';
import { poUniewaznieniu, wczytaj } from '../../lib/pamiecRoku';
import { ustawBiezacego } from '../../lib/wlasciciel';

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

  it('rok pamięta, kiedy o niego zapytano, a nie kiedy przyszedł (#243)', async () => {
    const czas = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const pierwsza = () => {};
    stan.czytanie = pierwsza;
    const rok = getTransakcjeForYear(2026);
    await vi.waitFor(() => expect(stan.czytanie).not.toBe(pierwsza));
    czas.mockReturnValue(5000);
    stan.czytanie();
    expect(kiedyPytano(await rok)).toBe(1000);
    czas.mockRestore();
  });

  const tx = { data: '2026-01-02', typ: 'Wydatek', kwota: 1, kategoria: 'Jedzenie', osoba: 'Osoba A' };
  describe.each([
    ['dodanie', () => addTransakcja(tx)],
    ['edycja', () => updateTransakcja('t', tx)],
    ['usunięcie', () => deleteTransakcja('t')],
    ['zapis zbiorczy', () => addTransakcjeBatch([tx])],
    ['import', () => importujTransakcje([tx])],
    ['zatwierdzenie w kolejce', () => zatwierdzKolejke([{}])],
  ])('%s', (_nazwa, zapisz) => {
    it.each([[null], [new Error('zgubiona odpowiedź')]])('czyści zapamiętane lata i powiadamia widok (błąd zapisu: %s)', async (blad) => {
      await getTransakcjeForYear(2026);
      await getTransakcjeForYear(2025);
      expect(sessionStorage.length).toBe(4);
      stan.bladZapisu = blad;
      const powiadom = vi.fn();
      const wypisz = poUniewaznieniu(powiadom);
      const wynik = await zapisz().then(() => null, err => err);
      wypisz();
      expect(wynik).toBe(blad);
      expect(sessionStorage.length).toBe(0);
      expect(powiadom).toHaveBeenCalledTimes(1);
    });
  });

  it('bez zapisu w trakcie rok jest zapamiętany', async () => {
    await getTransakcjeForYear(2026);
    expect(wczytaj(undefined, 2026)).toEqual([{ id: 't' }]);
  });

  it('zmiana osoby w trakcie: odpowiedź nie trafia pod klucz następnej', async () => {
    ustawBiezacego('u1');
    try {
      const pierwsza = () => {};
      stan.czytanie = pierwsza;
      const rok = getTransakcjeForYear(2026);
      await vi.waitFor(() => expect(stan.czytanie).not.toBe(pierwsza));
      ustawBiezacego('u2');
      stan.czytanie();
      await rok;
      expect(wczytaj('u2', 2026)).toBeNull();
    } finally {
      ustawBiezacego(undefined);
    }
  });
});

describe('getAllData (#221)', () => {
  it('z listą części pobiera tylko je, a reszta jest undefined', async () => {
    stan.bledy = ['transakcje'];
    expect(await getAllData(1, 2026, ['osoby'])).toEqual({ transakcje: undefined, kategorie: undefined, osoby: [] });
  });

  it('błąd transakcji jest rzucany, a nie zamieniany na pustą listę', async () => {
    stan.bledy = ['transakcje'];
    await expect(getAllData(1, 2026)).rejects.toThrow('500');
  });

  it('błąd słownika to null, a nie pusta lista', async () => {
    stan.bledy = ['kategorie', 'osoby'];
    expect(await getAllData(1, 2026)).toEqual({ transakcje: [{ id: 't' }], kategorie: null, osoby: null });
    stan.bledy = [];
    expect(await getAllData(1, 2026)).toMatchObject({ kategorie: { Wydatek: {}, Przychód: {} }, osoby: [] });
  });
});
