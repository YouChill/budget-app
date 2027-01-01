import { beforeEach, describe, expect, it, vi } from 'vitest';

// Atrapa z wierszami i zapisem wywołań funkcji bazy: sprawdza, co naprawdę wysyłamy.
const baza = vi.hoisted(() => ({ tabele: {}, rpc: [], blad: null }));
vi.mock('../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../test/mocks/supabase');
  return mockSupabase({
    from: (tabela, schemat) => {
      const nazwa = `${schemat}.${tabela}`;
      const filtry = [];
      let zapis = null;
      let jeden = false;
      const wykonaj = () => {
        const blad = baza.blad?.(nazwa);
        if (blad) return { data: null, error: blad };
        const pasuje = (w) => filtry.every(f => f(w));
        const wiersze = baza.tabele[nazwa] ?? [];
        const trafione = wiersze.filter(pasuje);
        const [rodzaj, dane] = zapis ?? [];
        if (rodzaj === 'upsert') {
          const stary = wiersze.find(w => w.id === dane.id);
          if (stary) Object.assign(stary, dane); else wiersze.push({ ...dane });
          return { data: [dane], error: null };
        }
        if (rodzaj === 'update') trafione.forEach(w => Object.assign(w, dane));
        if (rodzaj === 'delete') baza.tabele[nazwa] = wiersze.filter(w => !pasuje(w));
        return { data: jeden ? trafione[0] : trafione, error: null, count: trafione.length };
      };
      const q = { then: (ok, zle) => Promise.resolve().then(wykonaj).then(ok, zle) };
      for (const m of ['upsert', 'update', 'delete']) q[m] = (...a) => { zapis = [m, ...a]; return q; };
      for (const m of ['select', 'order', 'range']) q[m] = () => q;
      q.single = () => { jeden = true; return q; };
      q.eq = (pole, w) => { filtry.push(x => x[pole] === w); return q; };
      q.in = (pole, lista) => { filtry.push(x => lista.includes(x[pole])); return q; };
      return q;
    },
    rpc: async (nazwa, argumenty) => {
      baza.rpc.push([nazwa, argumenty]);
      const blad = baza.blad?.(nazwa);
      return blad ? { data: null, error: blad } : { data: [], error: null };
    },
    getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }),
  });
});

import * as api from '../media';
import { ustawBiezacego } from '../../lib/wlasciciel';

const F = 'media.v_faktury';
const faktura = (inne = {}) => ({
  id: 'f', household_id: 'h1', rodzaj: 'gaz', numer: 'FV/1', okres_od: '2026-01-01', okres_do: '2026-01-31', typ: 'rozliczenie', zuzycie_m3: 31, zuzycie_kwh: 341,
  wspolczynnik: 11, uwagi: 'u', transakcja_id: 't', kwota_pelna: 200, udzial: '1/2', osoba: 'A', termin: '2026-02-10', data_wystawienia: null, kontrahent: 'gazownia',
  czeka_na_bank: true, potwierdzony: false, ...inne,
});
const wyslane = () => baza.rpc.at(-1)[1].p;

beforeEach(() => {
  ustawBiezacego(undefined);
  baza.blad = null;
  baza.rpc = [];
  baza.tabele = {
    'public.profiles': [{ id: 'u1', household_id: 'h1' }],
    [F]: [faktura(), faktura({ id: 'w', rodzaj: 'woda' }), faktura({ id: 'z', household_id: 'h2' })],
    'media.odczyty': [{ id: 'o', household_id: 'h1', licznik: 'gaz', data: '2026-01-01', stan_m3: 5 }, { id: 'oz', household_id: 'h2', licznik: 'gaz' }, { id: 'ow', household_id: 'h1', licznik: 'woda' }],
    'media.v_zuzycie_miesieczne': [{ household_id: 'h1', rodzaj: 'gaz', miesiac: '2026-01-01' }, { household_id: 'h2', rodzaj: 'gaz' }],
    'media.v_koszty_miesieczne': [{ household_id: 'h1', rodzaj: 'gaz', miesiac: '2026-02-01' }, { household_id: 'h1', rodzaj: 'scieki' }],
    'budzet.osoby': [{ household_id: 'h1', nazwa: 'A' }],
    'budzet.kontrahenci_aliasy': [{ household_id: 'h1', kontrahent: 'gazownia' }, { household_id: 'h1', kontrahent: 'gazownia' }, { household_id: 'h2', kontrahent: 'obcy' }],
    'budzet.transakcje': [{ id: 't', household_id: 'h1', typ: 'Wydatek' }, { id: 'tz', household_id: 'h2', typ: 'Wydatek' }],
  };
});

it('odczyt: wybrane rodzaje z własnego gospodarstwa; błąd każdej części wychodzi na zewnątrz', async () => {
  const d = await api.getMedia(['gaz']);
  expect([d.faktury.map(f => f.id), d.odczyty.map(o => o.id), d.zuzycie.length, d.koszty.length, d.osoby, d.sprzedawcy]).toEqual([['f'], ['o'], 1, 1, ['A'], ['gazownia']]);
  baza.tabele[F][0].kontrahent = 'z faktury';
  expect((await api.getMedia(['gaz'])).sprzedawcy).toEqual(['z faktury', 'gazownia']);
  for (const tabela of [F, 'media.odczyty', 'media.v_zuzycie_miesieczne', 'media.v_koszty_miesieczne', 'budzet.osoby', 'budzet.kontrahenci_aliasy']) {
    baza.blad = (t) => t === tabela && { message: 'awaria', code: 'X' };
    await expect(api.getMedia(['gaz'])).rejects.toMatchObject({ message: 'awaria' });
  }
});

it('nowa faktura: jedno wywołanie z id z formularza, wydatek opisany w środku', async () => {
  await api.dodajFakture('n', { rodzaj: 'gaz', okres_od: '2026-02-01' }, { tryb: 'nowy', id: 'w1', kwota_pelna: 5 });
  expect(baza.rpc).toEqual([['zapisz_fakture', { p: { id: 'n', rodzaj: 'gaz', okres_od: '2026-02-01', wydatek: { tryb: 'nowy', id: 'w1', kwota_pelna: 5 } } }]]);
  baza.blad = () => null;
  await api.dodajFakture('n', { rodzaj: 'gaz' }, null);
  expect(wyslane().wydatek).toBeNull();
});

it('po zmianie konta nic nie trafia do bazy', async () => {
  ustawBiezacego('u2');
  for (const zapis of [api.dodajFakture('n', {}, null, 'u1'), api.zmienFakture('f', { uwagi: 'x' }, {}, 'u1'), api.usunFakture('f', true, 'u1'), api.rozlaczFakture('f', 'u1'),
    api.dodajOdczyt('n', {}, 'u1'), api.zmienOdczyt('o', { stan_m3: 1 }, 'u1'), api.usunOdczyt('o', 'u1')]) await expect(zapis).rejects.toThrow();
  expect(baza.rpc).toEqual([]);
  expect(baza.tabele['media.odczyty']).toHaveLength(3);
});

describe('zmienFakture', () => {
  it('pola niezmienione bierze ze świeżego odczytu, a wydatku nie rusza', async () => {
    baza.tabele[F][0].uwagi = 'zmienione obok';
    await api.zmienFakture('f', { zuzycie_m3: 32 });
    expect(wyslane()).toEqual({
      id: 'f', rodzaj: 'gaz', numer: 'FV/1', okres_od: '2026-01-01', okres_do: '2026-01-31', typ: 'rozliczenie', zuzycie_m3: 32, zuzycie_kwh: 341, wspolczynnik: 11, uwagi: 'zmienione obok', wydatek: null,
    });
  });

  it.each([
    ['kwota: poprawia wydatek', { zmianyWydatku: { kwota_pelna: 210 } }, {}, { tryb: 'nowy', kwota_pelna: 210, bez_banku: false }],
    ['termin', { zmianyWydatku: { termin: '2026-02-20' } }, {}, { tryb: 'nowy', termin: '2026-02-20', bez_banku: false }],
    ['osoba', { zmianyWydatku: { osoba: 'B' } }, {}, { tryb: 'nowy', osoba: 'B', bez_banku: false }],
    ['sprzedawca: kwota i data wydatku zostają', { zmianyWydatku: { kontrahent: 'inna' } }, {}, { tryb: 'istniejacy', kontrahent: 'inna', bez_banku: false }],
    ['numer: poprawia dokument', {}, { numer: 'FV/2' }, { tryb: 'istniejacy', bez_banku: false }],
    ['bez wyciągu', { zmianyWydatku: { bez_banku: true } }, {}, { tryb: 'istniejacy', bez_banku: true }],
  ])('%s', async (_, opcje, zmiany, wydatek) => {
    await api.zmienFakture('f', zmiany, opcje);
    expect(wyslane().wydatek).toEqual({ id: 't', kwota_pelna: 200, udzial: '1/2', osoba: 'A', termin: '2026-02-10', data_wystawienia: null, kontrahent: 'gazownia', ...wydatek });
  });

  it('podział cofnięty w Miesiącu nie wraca przy zmianie terminu', async () => {
    Object.assign(baza.tabele[F][0], { wydatek_kwota: 200 });
    expect((await api.getMedia(['gaz'])).faktury[0].udzial).toBeNull();
    await api.zmienFakture('f', {}, { zmianyWydatku: { termin: '2026-02-20' } });
    expect(wyslane().wydatek).toMatchObject({ tryb: 'nowy', kwota_pelna: 200, udzial: null });
  });

  it('numer przy wydatku bez wyciągu: nadal nie czeka na bank', async () => {
    Object.assign(baza.tabele[F][0], { czeka_na_bank: false });
    await api.zmienFakture('f', { numer: null });
    expect(wyslane()).toMatchObject({ numer: null, wydatek: { tryb: 'istniejacy', bez_banku: true } });
    Object.assign(baza.tabele[F][0], { potwierdzony: true });
    await api.zmienFakture('f', { numer: null });
    expect(wyslane().wydatek.bez_banku).toBe(false);
  });

  it('kwota po potwierdzeniu przez bank: odmowa zamiast cichego pominięcia', async () => {
    Object.assign(baza.tabele[F][0], { czeka_na_bank: false, potwierdzony: true });
    await expect(api.zmienFakture('f', {}, { zmianyWydatku: { kwota_pelna: 210 } })).rejects.toMatchObject({ code: 'MD003' });
    expect(baza.rpc).toEqual([]);
  });

  it('faktura usunięta obok nie powstaje od nowa, a odłączony wydatek nie wraca', async () => {
    for (const id of ['nie ma', 'z']) await expect(api.zmienFakture(id, { uwagi: 'x' })).rejects.toMatchObject({ code: 'BRAK_WPISU' });
    Object.assign(baza.tabele[F][0], { transakcja_id: null, czeka_na_bank: false });
    await expect(api.zmienFakture('f', {}, { zmianyWydatku: { kwota_pelna: 210 } })).rejects.toMatchObject({ code: 'ZMIENIONY_OBOK' });
    expect(baza.rpc).toEqual([]);
    await api.zmienFakture('f', { numer: 'FV/2' });
    expect(wyslane()).toMatchObject({ numer: 'FV/2', wydatek: null });
  });

  it('faktura dostaje wydatek: wysyła wybór, także w ponowieniu', async () => {
    const opcje = { zmianyWydatku: { kwota_pelna: 90, termin: '2026-03-01', bez_banku: false }, wybor: { tryb: 'istniejacy', id: 't' } };
    Object.assign(baza.tabele[F][0], { transakcja_id: null });
    await api.zmienFakture('f', {}, opcje);
    Object.assign(baza.tabele[F][0], { transakcja_id: 't' });
    await api.zmienFakture('f', {}, opcje);
    expect(baza.rpc.map(([, a]) => a.p.wydatek)).toEqual(Array(2).fill({ tryb: 'istniejacy', id: 't', kwota_pelna: 90, termin: '2026-03-01', bez_banku: false }));
  });
});

it('kandydaci, usuwanie i odłączanie: nazwy argumentów jak w bazie, błąd wychodzi z kodem i szczegółem', async () => {
  await api.kandydaciWydatku({ rodzaj: 'gaz', kwota_pelna: 5, udzial: null, data_wystawienia: null, termin: '2026-02-10', numer: 'X', osoba: 'A' });
  await api.usunFakture('f', true);
  await api.rozlaczFakture('f');
  expect(baza.rpc).toEqual([
    ['kandydaci_wydatku', { p_rodzaj: 'gaz', p_kwota_pelna: 5, p_udzial: null, p_data_wystawienia: null, p_termin: '2026-02-10', p_numer: 'X' }],
    ['usun_fakture', { p_faktura_id: 'f', p_usun_wydatek: true }], ['rozlacz_fakture', { p_faktura_id: 'f' }],
  ]);
  expect((await api.getWydatek('t')).map(w => w.id)).toEqual(['t']);
  expect(await api.getWydatek('tz')).toEqual([]);
  baza.blad = (n) => n === 'zapisz_fakture' && { code: 'MD002', details: 't', message: 'x' };
  await expect(api.dodajFakture('n', {}, null)).rejects.toMatchObject({ code: 'MD002', details: 't' });
});

it('odczyty: ponowienie bez duplikatu, zmiana i usunięcie tylko we własnym gospodarstwie', async () => {
  for (const stan_m3 of [7, 8]) await api.dodajOdczyt('n', { licznik: 'gaz', data: '2026-02-01', stan_m3 });
  expect(baza.tabele['media.odczyty'].filter(o => o.id === 'n')).toEqual([{ id: 'n', household_id: 'h1', licznik: 'gaz', data: '2026-02-01', stan_m3: 8 }]);
  await api.zmienOdczyt('o', { stan_m3: 6 });
  await expect(api.zmienOdczyt('oz', { stan_m3: 6 })).rejects.toMatchObject({ code: 'BRAK_WPISU' });
  await api.usunOdczyt('oz');
  await api.usunOdczyt('o');
  expect(baza.tabele['media.odczyty'].map(o => o.id)).toEqual(['oz', 'ow', 'n']);
});
