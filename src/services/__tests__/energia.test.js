import { describe, it, expect, vi, beforeEach } from 'vitest';

const baza = vi.hoisted(() => ({ odpowiedz: null, wywolania: [] }));
vi.mock('../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../test/mocks/supabase');
  const zapytanie = (nazwa) => {
    const kroki = [];
    const q = { then: (ok, zle) => Promise.resolve(baza.odpowiedz(nazwa, kroki)).then(ok, zle) };
    for (const m of ['select', 'eq', 'gte', 'order', 'limit', 'range', 'insert', 'update', 'delete', 'is']) q[m] = (...a) => { kroki.push([m, ...a]); return q; };
    baza.wywolania.push([nazwa, kroki]);
    return q;
  };
  return mockSupabase({ from: zapytanie, rpc: async (nazwa) => baza.odpowiedz(nazwa) });
});
vi.mock('../api', async (oryginal) => ({ ...(await oryginal()), getUserProfile: vi.fn(async () => ({ household_id: 'h1' })), getHouseholdId: async () => 'h1' }));

import * as energia from '../energia';

const ZAPYTANIA = ['getModelZwrotu', 'getPodsumowanieZwrotu', 'getMiesieczne', 'getWydajnosc', 'getFaktury', 'getStanDanych', 'getDzienne', 'getInstalacjaPv',
  'getSezony', 'getProfilDoby', 'getTaryfy', 'getZmiany'];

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
    expect(baza.wywolania).toHaveLength(14);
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

  it('dziennik łączy wpisy z efektem po identyfikatorze', async () => {
    baza.odpowiedz = (nazwa) => ({ data: nazwa === 'zmiany_ustawien' ? [{ id: 'a' }, { id: 'b' }] : [{ zmiana_id: 'b', cwu_zmiana_proc: 1 }], error: null });
    expect((await energia.getZmiany()).map(z => z.efekt?.cwu_zmiana_proc ?? null)).toEqual([null, 1]);
  });

  it('zapis: nowy wpis dostaje gospodarstwo, zmiana i usunięcie są do niego ograniczone', async () => {
    baza.odpowiedz = () => ({ data: [{ id: 'x' }], error: null });
    await energia.dodajWpis('taryfy', 'n1', { taryfa: 'A' });
    await energia.zmienWpis('faktury', 'f1', { numer: '1' });
    await energia.usunWpis('zmiany', 'z1');
    const [dodanie, zmiana, usuniecie] = baza.wywolania;
    expect(dodanie).toEqual(['taryfy', [['insert', { taryfa: 'A', id: 'n1', household_id: 'h1' }], ['select', 'id']]]);
    expect(zmiana).toEqual(['faktury', [['update', { numer: '1' }], ['eq', 'id', 'f1'], ['eq', 'household_id', 'h1'], ['select', 'id']]]);
    expect(usuniecie).toEqual(['zmiany_ustawien', [['delete'], ['eq', 'id', 'z1'], ['eq', 'household_id', 'h1'], ['select', 'id']]]);
  });

  it('zmiana wpisu, którego już nie ma, to błąd', async () => {
    baza.odpowiedz = () => ({ data: [], error: null });
    await expect(energia.zmienWpis('taryfy', 't1', { taryfa: 'A' })).rejects.toMatchObject({ code: 'BRAK_WPISU' });
  });

  it('zmiana z warunkiem: puste pole przez `is`, brak wiersza to zmiana obok', async () => {
    baza.odpowiedz = () => ({ data: [], error: null });
    await expect(energia.zmienWpis('faktury', 'f1', { okres_do: '2026-01-31' }, { warunki: { okres_od: null } })).rejects.toMatchObject({ code: 'ZMIENIONY_OBOK' });
    await expect(energia.zmienWpis('faktury', 'f1', { okres_do: '2026-01-31' }, { warunki: { okres_od: '2026-01-01' } })).rejects.toMatchObject({ code: 'ZMIENIONY_OBOK' });
    expect(baza.wywolania[0][1]).toContainEqual(['is', 'okres_od', null]);
    expect(baza.wywolania[1][1]).toContainEqual(['eq', 'okres_od', '2026-01-01']);
  });
});

describe('ponowione dodanie wpisu (#251, #235)', () => {
  const odmowa = (code) => ({ data: null, error: { code, message: 'x' } });
  // `zapisany`: czy w bazie jest wiersz z tym id; `zmiana`: odpowiedź na UPDATE.
  const ustaw = ({ dodanie, zapisany, zmiana = { data: [{ id: 'n1' }], error: null } }) => {
    baza.odpowiedz = (_, [[krok]]) => (krok === 'insert' ? dodanie : krok === 'update' ? zmiana : { data: zapisany ? [{ id: 'n1' }] : [], error: null });
  };
  const dodaj = (poprawki) => energia.dodajWpis('faktury', 'n1', { numer: '1', uwagi: 'b' }, { poprawki });
  const kroki = () => baza.wywolania.map(([, [[krok]]]) => krok);

  it('pierwsza próba: duplikat numeru to błąd, bez dodatkowych zapytań', async () => {
    ustaw({ dodanie: odmowa('23505'), zapisany: true });
    await expect(dodaj(null)).rejects.toMatchObject({ code: '23505' });
    expect(kroki()).toEqual(['insert']);
  });

  it.each(['23505', '23P01'])('wpis już zapisany (%s), te same dane: sukces bez zmiany', async (kod) => {
    ustaw({ dodanie: odmowa(kod), zapisany: true });
    await dodaj({});
    expect(kroki()).toEqual(['insert', 'select']);
    expect(baza.wywolania[1][1]).toEqual([['select', 'id'], ['eq', 'id', 'n1'], ['eq', 'household_id', 'h1']]);
  });

  it('wpis już zapisany, dane poprawione: zmieniają się tylko poprawki', async () => {
    ustaw({ dodanie: odmowa('23505'), zapisany: true });
    await dodaj({ uwagi: 'b' });
    expect(baza.wywolania[2][1]).toEqual([['update', { uwagi: 'b' }], ['eq', 'id', 'n1'], ['eq', 'household_id', 'h1'], ['select', 'id']]);
  });

  it('tamta próba nie dotarła, a numer ma inny dokument: nadal duplikat', async () => {
    ustaw({ dodanie: odmowa('23505'), zapisany: false });
    const err = await dodaj({}).catch(e => e);
    expect(err.code).toBe('23505');
    expect(err.zapisanaWczesniejsza).toBeUndefined();
  });

  it.each(['', 'LIMIT_CZASU'])('poprawka z nieznanym wynikiem (kod „%s”): błąd nie mówi, która wersja jest zapisana', async (kod) => {
    ustaw({ dodanie: odmowa('23505'), zapisany: true, zmiana: odmowa(kod) });
    const err = await dodaj({ uwagi: 'b' }).catch(e => e);
    expect(err.code).toBe(kod);
    expect(err.zapisanaWczesniejsza).toBeUndefined();
  });

  it.each([
    ['baza odrzuca dodanie', { dodanie: odmowa('23514') }, '23514'],
    ['baza odrzuca poprawkę', { dodanie: odmowa('23505'), zmiana: odmowa('23505') }, '23505'],
  ])('%s, a wcześniejsza wersja jest zapisana: błąd o tym mówi', async (_, odpowiedzi, code) => {
    ustaw({ zapisany: true, ...odpowiedzi });
    await expect(dodaj({ uwagi: 'b' })).rejects.toMatchObject({ code, zapisanaWczesniejsza: true });
  });
});
