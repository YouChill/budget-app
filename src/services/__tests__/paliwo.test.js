import { beforeEach, describe, expect, it, vi } from 'vitest';

// Atrapa bazy z prawdziwymi wierszami w dwóch schematach: zły klucz, schemat albo brak
// warunku psuje dane tak jak na produkcji.
const baza = vi.hoisted(() => ({ tabele: {}, blad: null, zapisy: [] }));
vi.mock('../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../test/mocks/supabase');
  const wykonaj = (tabela, zapis, filtry) => {
    const [rodzaj, dane] = zapis ?? ['select'];
    const blad = baza.blad?.(tabela, rodzaj);
    if (blad) return { data: null, error: blad };
    const wiersze = baza.tabele[tabela];
    if (zapis) baza.zapisy.push(`${rodzaj} ${tabela}`);
    if (rodzaj === 'insert' || rodzaj === 'upsert') {
      const stary = wiersze.find(w => w.id === dane.id);
      if (stary && rodzaj === 'insert') return { data: null, error: { code: '23505', message: 'x' } };
      if (stary) Object.assign(stary, dane); else wiersze.push({ ...dane });
      return { data: [dane], error: null };
    }
    const pasuje = (w) => filtry.every(f => f(w));
    const trafione = wiersze.filter(pasuje);
    if (rodzaj === 'update' && trafione.length && dane.transakcja_id && wiersze.some(w => w.transakcja_id === dane.transakcja_id && !pasuje(w))) {
      return { data: null, error: { code: '23505', message: 'x' } };
    }
    if (rodzaj === 'update') trafione.forEach(w => Object.assign(w, dane));
    if (rodzaj === 'delete') baza.tabele[tabela] = wiersze.filter(w => !pasuje(w));
    return { data: trafione, error: null, count: trafione.length };
  };
  return mockSupabase({ from: (tabela, schemat) => {
    let zapis = null;
    let jeden = false;
    const filtry = [];
    const q = { then: (ok, zle) => Promise.resolve().then(() => wykonaj(`${schemat}.${tabela}`, zapis, filtry))
      .then(o => (jeden && o.data ? { ...o, data: o.data[0] } : o)).then(ok, zle) };
    for (const m of ['insert', 'upsert', 'update', 'delete']) q[m] = (...a) => { zapis = [m, ...a]; return q; };
    for (const m of ['select', 'order', 'range']) q[m] = () => q;
    q.single = () => { jeden = true; return q; };
    q.is = (pole, w) => { filtry.push(x => (x[pole] ?? null) === w); return q; };
    q.gte = (pole, w) => { filtry.push(x => x[pole] >= w); return q; };
    q.lte = (pole, w) => { filtry.push(x => x[pole] <= w); return q; };
    // Jak w SQL: `= null` nie pasuje do niczego, do tego jest `is`.
    q.eq = (pole, w) => { if (w === null) filtry.push(() => false); filtry.push(x => x[pole] === w); return q; };
    return q;
  }, getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }) });
});

import * as api from '../paliwo';
import { ustawBiezacego } from '../../lib/wlasciciel';

const T = 'pojazdy.tankowania';
const W = 'budzet.transakcje';
const pola = { auto_id: 'a', data: '2026-12-01', litry: 40, kwota_paragonu: 250 };
const wydatek = (kwota = 250) => ({ id: 'w', data: '2026-12-01', typ: 'Wydatek', kwota, kategoria: 'Transport', podkategoria: 'Paliwo', osoba: 'A', komentarz: null });

beforeEach(() => {
  ustawBiezacego(undefined);
  baza.blad = null;
  baza.zapisy = [];
  baza.tabele = {
    'public.profiles': [{ id: 'u1', household_id: 'h1' }],
    'pojazdy.auta': [{ id: 'a', household_id: 'h1', nazwa: 'A' }, { id: 'z', household_id: 'h2', nazwa: 'Z' }],
    [T]: [{ id: 't', household_id: 'h1', auto_id: 'a', litry: 30, transakcja_id: 'w0' }, { id: 'tz', household_id: 'h2', litry: 1 }],
    'pojazdy.v_tankowania': [{ id: 't', household_id: 'h1' }, { id: 'tz', household_id: 'h2' }],
    'pojazdy.v_miesieczne': [{ miesiac: '2026-12-01', household_id: 'h1' }, { miesiac: '2026-12-01', household_id: 'h2' }],
    'budzet.osoby': [{ nazwa: 'A', household_id: 'h1' }, { nazwa: 'Z', household_id: 'h2' }],
    [W]: [{ id: 'w0', household_id: 'h1', kwota: 5 }],
  };
});

const transakcja = (id, data, inne = {}) => ({ id, household_id: 'h1', typ: 'Wydatek', kategoria: 'Transport', podkategoria: 'Paliwo', data, kwota: 10, ...inne });

it('odczyt: tylko własne gospodarstwo; błąd każdej części wychodzi na zewnątrz', async () => {
  baza.tabele[W] = [
    transakcja('p1', '2026-12-01'), transakcja('p2', '2026-12-01', { household_id: 'h2' }), transakcja('p3', '2026-12-01', { podkategoria: 'Parking' }),
    transakcja('p4', '2026-12-01', { typ: 'Przychód' }),
  ];
  const d = await api.getPaliwo();
  expect([d.auta.length, d.tankowania.length, d.miesiace.length, d.osoby, d.wydatki.map(w => w.id)]).toEqual([1, 1, 1, ['A'], ['p1']]);
  for (const tabela of ['pojazdy.auta', 'pojazdy.v_tankowania', 'pojazdy.v_miesieczne', 'budzet.osoby', W]) {
    baza.blad = (t) => t === tabela && { message: 'awaria' };
    await expect(api.getPaliwo()).rejects.toMatchObject({ message: 'awaria' });
  }
});

describe('dodajTankowanie', () => {
  const nowe = () => baza.tabele[T].find(t => t.id === 'n');

  it('bez wydatku nie rusza wydatków', async () => {
    await api.dodajTankowanie('n', pola);
    expect(nowe()).toEqual({ ...pola, id: 'n', household_id: 'h1' });
    expect(baza.zapisy).toEqual([`upsert ${T}`]);
  });

  it('z wydatkiem: najpierw wydatek, potem tankowanie, które na niego wskazuje', async () => {
    await api.dodajTankowanie('n', pola, { wydatek: wydatek() });
    expect(baza.zapisy).toEqual([`insert ${W}`, `upsert ${T}`]);
    expect(baza.tabele[W][1]).toMatchObject({ id: 'w', household_id: 'h1', kwota: 250, kategoria: 'Transport', podkategoria: 'Paliwo', osoba: 'A' });
    expect(nowe().transakcja_id).toBe('w');
  });

  it('ponowienie z poprawioną kwotą: nadal jeden wydatek i jedno tankowanie, z nową kwotą', async () => {
    baza.blad = (t) => t === T && { code: '23514', message: 'x' };
    await expect(api.dodajTankowanie('n', pola, { wydatek: wydatek() })).rejects.toMatchObject({ code: '23514', czesciowo: true });
    expect(nowe()).toBeUndefined();
    baza.blad = null;
    for (let i = 0; i < 2; i++) await api.dodajTankowanie('n', { ...pola, kwota_paragonu: 260 }, { wydatek: wydatek(260) });
    expect(baza.tabele[W].filter(w => w.id === 'w').map(w => w.kwota)).toEqual([260]);
    expect(baza.tabele[T].filter(t => t.id === 'n').map(t => [t.kwota_paragonu, t.transakcja_id])).toEqual([[260, 'w']]);
  });

  it('błąd samego wydatku: nic nie zapisano', async () => {
    baza.blad = (t) => t === W && { code: '42501', message: 'x' };
    const err = await api.dodajTankowanie('n', pola, { wydatek: wydatek() }).catch(e => e);
    expect([err.code, err.czesciowo, nowe()]).toEqual(['42501', undefined, undefined]);
  });

  it('rezygnacja z wydatku po wcześniejszej próbie usuwa tylko tamten wydatek', async () => {
    await api.dodajTankowanie('n', pola, { wydatek: wydatek() });
    await api.dodajTankowanie('n', pola, { cofnijWydatek: 'w' });
    expect(baza.tabele[W].map(w => w.id)).toEqual(['w0']);
    expect(nowe().transakcja_id).toBeNull();
  });

  it('ponowienie bez wydatku nie rozłącza tego, co w międzyczasie połączyło inne urządzenie', async () => {
    await api.dodajTankowanie('n', pola);
    await api.polaczZWydatkiem('n', 'w1');
    await api.dodajTankowanie('n', { ...pola, litry: 41 });
    expect(nowe()).toMatchObject({ litry: 41, transakcja_id: 'w1' });
  });

  it('rezygnacja: wydatek znika dopiero po odpięciu od tankowania', async () => {
    await api.dodajTankowanie('n', pola, { wydatek: wydatek() });
    baza.blad = (t) => t === T && { code: '42501', message: 'x' };
    await expect(api.dodajTankowanie('n', pola, { cofnijWydatek: 'w' })).rejects.toMatchObject({ code: '42501' });
    expect(baza.tabele[W].map(w => w.id)).toEqual(['w0', 'w']);
  });
});

it('zmiana i usunięcie tylko we własnym gospodarstwie; wydatek zostaje', async () => {
  await api.zmienTankowanie('t', { litry: 31 });
  expect(baza.tabele[T].map(t => t.litry)).toEqual([31, 1]);
  await expect(api.zmienTankowanie('tz', { litry: 9 })).rejects.toMatchObject({ code: 'BRAK_WPISU' });
  await expect(api.zmienAuto('z', { nazwa: 'x' })).rejects.toMatchObject({ code: 'BRAK_WPISU' });
  await api.usunTankowanie('tz');
  await api.usunTankowanie('t');
  await api.usunAuto('z');
  expect([baza.tabele[T].map(t => t.id), baza.tabele['pojazdy.auta'].length, baza.tabele[W].length]).toEqual([['tz'], 2, 1]);
});

it('wydatki z okresu: każda kategoria, oba dni włącznie, bez przychodów i cudzych', async () => {
  baza.tabele[W] = [
    transakcja('a', '2026-12-01'), transakcja('b', '2026-12-05', { kategoria: 'Jedzenie', podkategoria: null }), transakcja('c', '2026-12-06'),
    transakcja('d', '2026-11-30'), transakcja('e', '2026-12-02', { typ: 'Przychód' }), transakcja('f', '2026-12-02', { household_id: 'h2' }),
  ];
  expect((await api.getWydatkiOkresu('2026-12-01', '2026-12-05')).map(w => w.id)).toEqual(['a', 'b']);
});

describe('łączenie z wydatkiem', () => {
  const polaczenia = () => baza.tabele[T].map(t => t.transakcja_id);
  beforeEach(() => { baza.tabele[T] = [{ id: 't', household_id: 'h1', transakcja_id: null, litry: 1 }, { id: 't2', household_id: 'h1', transakcja_id: 'w0' }, { id: 'tz', household_id: 'h2', transakcja_id: null }]; });

  it('zmienia tylko połączenie, wydatków nie rusza; powtórzenie jest bezpieczne', async () => {
    const wydatki = structuredClone(baza.tabele[W]);
    for (let i = 0; i < 2; i++) await api.polaczZWydatkiem('t', 'w1');
    expect(baza.tabele[T][0]).toEqual({ id: 't', household_id: 'h1', transakcja_id: 'w1', litry: 1 });
    for (let i = 0; i < 2; i++) await api.rozlaczWydatek('t', 'w1');
    expect(polaczenia()).toEqual([null, 'w0', null]);
    expect(baza.tabele[W]).toEqual(wydatki);
  });

  it('nie nadpisuje połączenia zrobionego obok, zajętego wydatku ani cudzego wpisu', async () => {
    await expect(api.polaczZWydatkiem('t2', 'w1')).rejects.toMatchObject({ code: 'ZMIENIONY_OBOK' });
    await expect(api.rozlaczWydatek('t2', 'w1')).rejects.toMatchObject({ code: 'ZMIENIONY_OBOK' });
    await expect(api.polaczZWydatkiem('t', 'w0')).rejects.toMatchObject({ code: '23505' });
    await expect(api.polaczZWydatkiem('tz', 'w1')).rejects.toMatchObject({ code: 'BRAK_WPISU' });
    await expect(api.polaczZWydatkiem('brak', 'w1')).rejects.toMatchObject({ code: 'BRAK_WPISU' });
    expect(polaczenia()).toEqual([null, 'w0', null]);
  });
});

it('po zmianie zalogowanej osoby żaden zapis nie wychodzi', async () => {
  ustawBiezacego('u1');
  for (const zapis of [() => api.dodajTankowanie('n', pola, { wydatek: wydatek() }, 'u0'), () => api.dodajTankowanie('n', pola, {}, 'u0'),
    () => api.zmienTankowanie('t', { litry: 1 }, 'u0'), () => api.usunTankowanie('t', 'u0'), () => api.polaczZWydatkiem('t', 'w', 'u0'), () => api.rozlaczWydatek('t', 'w0', 'u0'), () => api.dodajAuto('b', { nazwa: 'B' }, 'u0')]) {
    await expect(zapis()).rejects.toMatchObject({ name: 'ZmianaKonta' });
  }
  expect(baza.zapisy).toEqual([]);
});
