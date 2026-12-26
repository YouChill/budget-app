import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchSupabase } from '../fetchSupabase';
import { czyLimitCzasu, fetchZLimitem, limitZadania } from '../limitCzasu';

const nigdy = () => new Promise(() => {});
// Jak przeglądarka: odrzuca po przerwaniu, a dopóki to nie nastąpi, milczy.
const zawieszony = (_adres, { signal }) => new Promise((_, odrzuc) => {
  signal.addEventListener('abort', () => odrzuc(new DOMException('aborted', 'AbortError')));
});
// Nagłówki przychodzą, treść nigdy.
const bezTresci = async () => new Response(new ReadableStream({ pull: nigdy }), { status: 200 });
const wynik = (obietnica) => {
  const stan = {};
  obietnica.then(v => { stan.ok = v; }, e => { stan.blad = e; });
  return stan;
};
const BAZA = 'https://atrapa.supabase.co';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('limitZadania', () => {
  it.each([
    ['odczyt', '/rest/v1/transakcje', {}, 15],
    ['licznik', '/rest/v1/transakcje', { method: 'HEAD' }, 15],
    ['zapis', '/rest/v1/transakcje', { method: 'POST', body: '{}' }, 15],
    ['duży zapis', '/rest/v1/category_rules', { method: 'POST', body: 'x'.repeat(600_000) }, 27],
    ['RPC', '/rest/v1/rpc/kolejka_zatwierdz', { method: 'POST', body: '{}' }, 60],
    ['token', '/auth/v1/token', { method: 'POST' }, 30],
  ])('%s', (_, sciezka, opcje, sekundy) => {
    expect(limitZadania(BAZA + sciezka, opcje)).toBe(sekundy * 1000);
  });
});

describe('fetchZLimitem', () => {
  it.each([
    ['serwer milczy', zawieszony],
    ['fetch nie reaguje na przerwanie', nigdy],
    ['przyszły nagłówki, ale nie treść', bezTresci],
  ])('%s: błąd limitu dokładnie po czasie, żądanie przerwane', async (_, siec) => {
    const fetch = vi.fn(siec);
    vi.stubGlobal('fetch', fetch);
    const stan = wynik(fetchZLimitem('/x', {}, 1000));
    await vi.advanceTimersByTimeAsync(999);
    expect(stan).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(czyLimitCzasu(stan.blad)).toBe(true);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('odpowiedź w czasie: ta sama, z treścią do przeczytania; zegar nie zostaje', async () => {
    const odp = new Response('{"a":1}');
    vi.stubGlobal('fetch', vi.fn(async () => odp));
    const wrocila = await fetchZLimitem('/x', {}, 1000);
    expect(wrocila).toBe(odp);
    expect(await wrocila.json()).toEqual({ a: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('przerwanie przez aplikację to nie limit czasu', async () => {
    vi.stubGlobal('fetch', vi.fn(zawieszony));
    const przerwanie = new AbortController();
    const stan = wynik(fetchZLimitem('/x', { signal: przerwanie.signal }, 1000));
    przerwanie.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(stan.blad.name).toBe('AbortError');
    expect(czyLimitCzasu(stan.blad)).toBe(false);
  });
});

it('przerwane przez aplikację, zanim ruszyło: nie czeka na limit', async () => {
  const fetch = vi.fn((_adres, { signal }) => (signal.aborted ? Promise.reject(signal.reason) : nigdy()));
  vi.stubGlobal('fetch', fetch);
  const stan = wynik(fetchZLimitem('/x', { signal: AbortSignal.abort() }, 1000));
  await vi.advanceTimersByTimeAsync(0);
  expect(stan.blad.name).toBe('AbortError');
});

describe('fetchSupabase po limicie', () => {
  const klient = () => createClient(BAZA, 'atrapa', {
    auth: { autoRefreshToken: false, persistSession: false }, global: { fetch: fetchSupabase },
  });

  it.each([
    ['odczyt', k => k.from('t').select('id'), 15_000],
    ['zapis', k => k.from('t').insert({ id: 1 }).select('id').single(), 15_000],
    ['RPC', k => k.rpc('f'), 60_000],
  ])('%s: kod zostaje w błędzie, a postgrest-js nie ponawia', async (_, zapytaj, ms) => {
    const fetch = vi.fn(zawieszony);
    vi.stubGlobal('fetch', fetch);
    const stan = wynik(zapytaj(klient()));
    await vi.advanceTimersByTimeAsync(ms);
    expect(czyLimitCzasu(stan.ok.error)).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  // Odpowiedź 4xx na odświeżenie tokenu auth-js uznaje za koniec sesji.
  it('odświeżenie tokenu: błąd sieci, a nie odpowiedź 408', async () => {
    vi.stubGlobal('fetch', vi.fn(zawieszony));
    const stan = wynik(fetchSupabase(`${BAZA}/auth/v1/token`, { method: 'POST' }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stan.ok).toBeUndefined();
    expect(stan.blad).toBeInstanceOf(Error);
  });
});
