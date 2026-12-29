import { beforeEach, describe, expect, it, vi } from 'vitest';

// Atrapa bazy z prawdziwymi wierszami: filtry, upsert po kluczu i usuwanie działają,
// więc zły klucz albo brak warunku psuje dane tak jak na produkcji.
const baza = vi.hoisted(() => ({ tabele: {}, blad: null, zapisy: [] }));
vi.mock('../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../test/mocks/supabase');
  const wykonaj = (tabela, zapis, filtry) => {
    const [rodzaj, dane, opcje] = zapis ?? ['select'];
    const blad = baza.blad?.(tabela, rodzaj);
    if (blad) return { data: null, error: blad };
    const pasuje = (w) => filtry.every(f => f(w));
    const wiersze = baza.tabele[tabela];
    if (zapis) baza.zapisy.push(`${rodzaj} ${tabela}`);
    if (rodzaj === 'upsert') {
      for (const nowy of [dane].flat()) {
        const klucz = opcje.onConflict.split(',');
        const stary = wiersze.find(w => klucz.every(k => w[k] === nowy[k]));
        if (stary) Object.assign(stary, nowy); else wiersze.push({ ...nowy });
      }
      return { data: [dane].flat(), error: null };
    }
    const trafione = wiersze.filter(pasuje);
    if (rodzaj === 'update') trafione.forEach(w => Object.assign(w, dane));
    if (rodzaj === 'delete') baza.tabele[tabela] = wiersze.filter(w => !pasuje(w));
    return { data: trafione, error: null, count: trafione.length };
  };
  return mockSupabase({ from: (tabela) => {
    let zapis = null;
    const filtry = [];
    const q = { then: (ok, zle) => Promise.resolve().then(() => wykonaj(tabela, zapis, filtry)).then(ok, zle) };
    for (const m of ['upsert', 'update', 'delete']) q[m] = (...a) => { zapis = [m, ...a]; return q; };
    for (const m of ['select', 'order', 'range']) q[m] = () => q;
    q.eq = (pole, w) => { filtry.push(x => x[pole] === w); return q; };
    q.in = (pole, lista) => { filtry.push(x => lista.includes(x[pole])); return q; };
    return q;
  } });
});
const autorzy = vi.hoisted(() => []);
vi.mock('../api', async (oryginal) => ({ ...(await oryginal()), getUserProfile: async () => ({ household_id: 'h1' }), getHouseholdId: async (a) => { autorzy.push(a); return 'h1'; } }));

import * as api from '../oszczednosci';

const saldo = (konto_id, miesiac, kwota, household_id = 'h1') => ({ household_id, konto_id, miesiac: `2026-${miesiac}-01`, saldo: kwota });
const salda = () => baza.tabele.salda_oszczednosci.map(s => `${s.household_id} ${s.konto_id} ${s.miesiac.slice(5, 7)} ${s.saldo}`);
const zmiana = (konto_id, miesiac, kwota, mozliwe) => ({ konto_id, miesiac: `2026-${miesiac}-01`, saldo: kwota, mozliwe });

beforeEach(() => {
  baza.blad = null;
  baza.zapisy = [];
  autorzy.length = 0;
  baza.tabele = {
    konta_oszczednosci: [{ id: 'a', household_id: 'h1', nazwa: 'A', zamkniete_od: null }, { id: 'b', household_id: 'h1', nazwa: 'B', zamkniete_od: '2026-11-01' }, { id: 'z', household_id: 'h2', nazwa: 'Z', zamkniete_od: null }],
    salda_oszczednosci: [saldo('a', '10', 100), saldo('a', '11', 200), saldo('b', '10', 50), saldo('z', '11', 9, 'h2')],
    v_oszczednosci_miesieczne: [{ household_id: 'h1', stan: 1 }, { household_id: 'h2', stan: 2 }],
  };
});

describe('oszczędności: odczyt', () => {
  it('tylko własne gospodarstwo; błąd wychodzi na zewnątrz', async () => {
    const dane = await api.getOszczednosci();
    expect([dane.konta.length, dane.salda.length, dane.miesiace.length]).toEqual([2, 3, 1]);
    for (const tabela of Object.keys(baza.tabele)) {
      baza.blad = (t) => t === tabela && { message: 'awaria' };
      await expect(api.getOszczednosci()).rejects.toMatchObject({ message: 'awaria' });
    }
  });
});

describe('zapiszSalda', () => {
  it('zmienia, dodaje i usuwa dokładnie wskazane miesiące; powtórzenie nic nie psuje', async () => {
    const zmiany = [zmiana('a', '11', null, [200, null]), zmiana('a', '10', 0, [100, 0]), zmiana('a', '12', 300.25, [null, 300.25])];
    for (let i = 0; i < 2; i++) {
      await api.zapiszSalda(zmiany, 'u1');
      expect(salda()).toEqual(['h1 a 10 0', 'h1 b 10 50', 'h2 z 11 9', 'h1 a 12 300.25']);
    }
    expect(baza.tabele.salda_oszczednosci.at(-1)).not.toHaveProperty('mozliwe');
    expect(new Set(autorzy)).toEqual(new Set(['u1']));
  });

  it.each([
    ['ktoś zmienił saldo', [zmiana('a', '11', 5, [100])], 'ZMIENIONY_OBOK'],
    ['ktoś wpisał saldo', [zmiana('a', '11', 5, [null])], 'ZMIENIONY_OBOK'],
    ['ktoś usunął saldo', [zmiana('a', '12', 5, [100])], 'ZMIENIONY_OBOK'],
    ['konto zamknięte', [zmiana('b', '11', 5, [null])], 'KONTO_NIEDOSTEPNE'],
    ['konta nie ma', [zmiana('a', '12', 5, [null]), zmiana('x', '11', 5, [null])], 'KONTO_NIEDOSTEPNE'],
    ['cudze konto', [zmiana('z', '12', 5, [null])], 'KONTO_NIEDOSTEPNE'],
  ])('%s: odmowa i nic się nie zapisuje', async (_, zmiany, code) => {
    const przed = salda();
    await expect(api.zapiszSalda(zmiany)).rejects.toMatchObject({ code });
    expect(salda()).toEqual(przed);
    expect(baza.zapisy).toEqual([]);
  });

  it('ta sama kwota wpisana obok to nie konflikt', async () => {
    await api.zapiszSalda([zmiana('a', '11', 200, [null])]);
    expect(salda()).toContain('h1 a 11 200');
  });

  it('przed zamknięciem konta saldo można poprawić', async () => {
    await api.zapiszSalda([zmiana('b', '10', 60, [50])]);
    expect(salda()).toContain('h1 b 10 60');
  });

  it('błąd usuwania po udanym zapisie mówi, że część jest zapisana', async () => {
    baza.blad = (_, rodzaj) => rodzaj === 'delete' && { code: '42501', message: 'x' };
    await expect(api.zapiszSalda([zmiana('a', '12', 1, [null]), zmiana('a', '11', null, [200])])).rejects.toMatchObject({ code: '42501', czesciowo: true });
    const samo = await api.zapiszSalda([zmiana('a', '11', null, [200])]).catch(e => e);
    expect(samo.czesciowo).toBeUndefined();
  });
});

describe('konta', () => {
  it('nowe konto z saldem; ponowienie ze zmienionym miesiącem zostawia jedno saldo', async () => {
    await api.dodajKonto('n', { nazwa: 'N' }, [{ miesiac: '2026-11-01', saldo: 500 }], 'u1');
    await api.dodajKonto('n', { nazwa: 'N2' }, [{ miesiac: '2026-11-01', saldo: null }, { miesiac: '2026-10-01', saldo: 300 }], 'u1');
    expect(baza.tabele.konta_oszczednosci.filter(k => k.id === 'n')).toEqual([{ id: 'n', nazwa: 'N2', household_id: 'h1' }]);
    expect(salda().filter(s => s.includes(' n '))).toEqual(['h1 n 10 300']);
    expect(new Set(autorzy)).toEqual(new Set(['u1']));
  });

  it('konto zapisane, saldo nie: błąd mówi, że część jest zapisana', async () => {
    baza.blad = (tabela) => tabela === 'salda_oszczednosci' && { code: '23514', message: 'x' };
    await expect(api.dodajKonto('n', { nazwa: 'N' }, [{ miesiac: '2026-11-01', saldo: 1 }])).rejects.toMatchObject({ czesciowo: true });
  });

  it('zmiana i usunięcie tylko we własnym gospodarstwie; zmiana nieistniejącego to błąd', async () => {
    await api.zmienKonto('a', { nazwa: 'A2' }, 'u1');
    expect(baza.tabele.konta_oszczednosci.map(k => k.nazwa)).toEqual(['A2', 'B', 'Z']);
    await expect(api.zmienKonto('z', { nazwa: 'x' })).rejects.toMatchObject({ code: 'BRAK_WPISU' });
    await api.usunKonto('z', 'u1');
    await api.usunKonto('b', 'u1');
    expect(baza.tabele.konta_oszczednosci.map(k => k.id)).toEqual(['a', 'z']);
  });
});
