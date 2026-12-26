import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Zapis należy do tego, kto go zaczął (#200): gdy w trakcie zmieni się konto,
// nie może pójść z tokenem i gospodarstwem następnej osoby. Prawdziwy klient
// supabase-js, bo to jego getSession() oddaje po czasie sesję kogoś innego.
vi.mock('../../lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient('https://atrapa.supabase.co', 'atrapa', {
    auth: { autoRefreshToken: false },
    global: { fetch: (...a) => globalThis.fetch(...a) },
  });
  return { supabase, db: { budzet: supabase.schema('budzet'), energia: supabase.schema('energia') } };
});

import * as api from '../api';
import { usunWpis, zapiszWpis } from '../energia';
import { saveCategoryRule, saveCategoryRulesBatch } from '../categoryAI';
import { addToQueue, getQueuedOperations, processQueue } from '../offlineQueue';
import { fetchZKeepalive } from '../../lib/fetchZKeepalive';
import { ustawBiezacego } from '../../lib/wlasciciel';

const KLUCZ = 'sb-atrapa-auth-token';
const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const sesja = (id, zaIle = 3600) => {
  const exp = Math.floor(Date.now() / 1000) + zaIle;
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, exp })}.eHh4`,
    token_type: 'bearer', expires_in: zaIle, expires_at: exp, refresh_token: `r-${id}`,
    user: { id, email: `${id}@test.invalid`, user_metadata: {}, app_metadata: {}, aud: 'authenticated' },
  };
};
const json = (tresc, status = 200) => new Response(JSON.stringify(tresc), { status, headers: { 'content-type': 'application/json' } });
const zaloguj = (id, zaIle) => {
  localStorage.setItem(KLUCZ, JSON.stringify(sesja(id, zaIle)));
  ustawBiezacego(id);
};
const wyloguj = () => {
  localStorage.removeItem(KLUCZ);
  api.clearProfileCache();
  ustawBiezacego(null);
};

let zapisy, dokonczOdswiezenie, poZapisie;
beforeEach(() => {
  localStorage.clear();
  api.clearProfileCache();
  zapisy = [];
  dokonczOdswiezenie = null;
  poZapisie = null;
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET', body, headers } = {}) => {
    const adres = new URL(url);
    if (adres.pathname.endsWith('/token')) {
      return new Promise(ok => { dokonczOdswiezenie = () => ok(json(sesja('A'))); });
    }
    if (adres.pathname.endsWith('/profiles')) {
      const id = adres.searchParams.get('id').replace('eq.', '');
      return json({ id, household_id: `dom-${id}` });
    }
    if (method !== 'GET') {
      const token = new Headers(headers).get('authorization')?.split(' ')[1];
      zapisy.push({ sciezka: adres.pathname.split('/').pop(), tresc: JSON.parse(body ?? 'null'), kto: JSON.parse(atob(token.split('.')[1])).sub });
      poZapisie?.();
    }
    return json(adres.pathname.includes('/rpc/') ? { dodane: 1, wyniki: [] } : { id: 'x' });
  }));
});
afterEach(() => {
  ustawBiezacego(undefined);
  vi.unstubAllGlobals();
});

const transakcja = { data: '2026-12-01', typ: 'Wydatek', kwota: 5, kategoria: 'Jedzenie', osoba: 'Ala' };

// Token A wygasł i jego odświeżenie wisi; A się wylogowuje, loguje się B,
// dopiero potem odświeżenie się kończy.
const zmianaKontaWTrakcie = async (zacznij) => {
  zaloguj('A', -60);
  const zapis = zacznij().then(v => ({ v }), e => ({ e }));
  await vi.waitFor(() => expect(dokonczOdswiezenie).toBeTypeOf('function'));
  wyloguj();
  zaloguj('B');
  dokonczOdswiezenie();
  return zapis;
};

describe('zmiana konta w trakcie zapisu', () => {
  it.each([
    ['dodanie', () => zapiszWpis('taryfy', { taryfa: 'X' }, null, 'A')],
    ['zmiana', () => zapiszWpis('faktury', { numer: '1' }, 'f1', 'A')],
    ['usunięcie', () => usunWpis('zmiany', 'z1', 'A')],
  ])('moduł Prąd, %s: nic A nie idzie do B', async (_, operacja) => {
    const { e } = await zmianaKontaWTrakcie(operacja);
    expect(e).toMatchObject({ name: 'ZmianaKonta' });
    expect(zapisy).toEqual([]);
    // Autor z chwili kliknięcia, choć wywołanie przyszło już po zmianie konta.
    await expect(operacja()).rejects.toMatchObject({ name: 'ZmianaKonta' });
    expect(zapisy).toEqual([]);
  });

  it('kolejka offline: nic A nie idzie do B, a operacje nie są uznane za wysłane', async () => {
    for (const id of ['a1', 'a2']) addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: { ...transakcja, id } } });
    const { v } = await zmianaKontaWTrakcie(() => processQueue('A'));
    expect(zapisy).toEqual([]);
    expect(v).toMatchObject({ succeeded: 0, failed: 0, dropped: 0 });
    const zostaly = getQueuedOperations('A');
    expect(zostaly.map(op => op.payload.transakcja.id)).toEqual(['a1', 'a2']);
    expect(zostaly.every(op => !op.attempts)).toBe(true);
  });

  it('stary wpis kolejki bez userId należy do tego, kto zaczął wysyłkę', async () => {
    addToQueue({ action: 'deleteTransakcja', payload: { id: 'x' } });
    await zmianaKontaWTrakcie(() => processQueue('A'));
    expect(zapisy).toEqual([]);
  });

  it.each([
    ['nowa transakcja', () => api.addTransakcja(transakcja)],
    ['reguła', () => api.addRegula({ keyword: 'orlen', kategoria: 'Transport' })],
    ['wyciąg do kolejki (RPC)', () => api.dodajDoKolejki([{ opis: 'x' }])],
    ['zatwierdzenie (RPC)', () => api.zatwierdzKolejke([{ dowod_id: 'd' }])],
    ['import (RPC)', () => api.importujTransakcje([{ data: '2026-12-01', kwota: -5, opis: 'x' }])],
  ])('zapis online: %s kończy się błędem i nic nie wysyła', async (_, zacznij) => {
    const { e } = await zmianaKontaWTrakcie(zacznij);
    expect(e).toBeInstanceOf(Error);
    expect(zapisy).toEqual([]);
  });
});

describe('reguły AI: konto zmienia się, gdy liczą się embeddingi', () => {
  it.each([
    ['pojedyncza', () => saveCategoryRule('orlen', 'Transport', '')],
    ['partia', () => saveCategoryRulesBatch([{ opis: 'orlen', kategoria: 'Transport' }])],
  ])('%s nie jest zapisywana', async (_, zacznij) => {
    vi.stubEnv('VITE_AI_ENABLED', 'true');
    zaloguj('A');
    const zwykly = globalThis.fetch;
    let oddaj;
    vi.stubGlobal('fetch', vi.fn((url, opcje) => (url === '/api/embeddings'
      ? new Promise(ok => { oddaj = () => ok(json({ embeddings: [[0]] })); })
      : zwykly(url, opcje))));
    const zapis = zacznij();
    await vi.waitFor(() => expect(oddaj).toBeTypeOf('function'));
    wyloguj();
    zaloguj('B');
    oddaj();
    await zapis;
    expect(zapisy).toEqual([]);
    vi.unstubAllEnvs();
  });
});

it('keepalive tylko dla wylogowania', () => {
  const siec = vi.fn();
  vi.stubGlobal('fetch', siec);
  fetchZKeepalive('https://x.test/auth/v1/logout?scope=global', { method: 'POST' });
  fetchZKeepalive('https://x.test/rest/v1/transakcje', { method: 'POST' });
  expect(siec.mock.calls.map(([, o]) => o)).toEqual([{ method: 'POST', keepalive: true }, { method: 'POST' }]);
});

describe('kolejka offline: zmiana konta i brak sesji między operacjami', () => {
  const dodaj = (id, userId) => addToQueue({ action: 'addTransakcja', userId, payload: { transakcja: { ...transakcja, id } } });
  const kolejka = () => getQueuedOperations().map(op => [op.payload.transakcja.id, op.attempts]);

  it.each([['z autorem', 'A'], ['stare wpisy bez autora', undefined]])('konto zmienia się po pierwszej operacji (%s): druga czeka', async (_, userId) => {
    dodaj('a1', userId);
    dodaj('a2', userId);
    zaloguj('A');
    poZapisie = () => { wyloguj(); zaloguj('B'); };
    await processQueue('A');
    expect(zapisy.map(z => [z.tresc.id, z.kto])).toEqual([['a1', 'A']]);
    expect(kolejka()).toEqual([['a2', undefined]]);
  });

  it('brak sesji nie zużywa prób, więc wpis nie zostanie porzucony', async () => {
    dodaj('a1', 'A');
    wyloguj();
    for (let i = 0; i < 4; i++) await processQueue('A');
    expect(kolejka()).toEqual([['a1', undefined]]);
  });

  it('sesja wygasła (401) też nie zużywa prób', async () => {
    dodaj('a1', 'A');
    dodaj('a2', 'A');
    zaloguj('A');
    const zwykly = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, o) => (o?.method === 'POST' ? Promise.resolve(json({ code: 'PGRST301', message: 'JWT expired' }, 401)) : zwykly(url, o))));
    await processQueue('A');
    expect(kolejka()).toEqual([['a1', undefined], ['a2', undefined]]);
  });
});

it('RPC idzie z tokenem sprawdzonej sesji, nawet gdy konto zmieni się tuż po sprawdzeniu', async () => {
  zaloguj('A');
  const { supabase } = await import('../../lib/supabase');
  const getSession = supabase.auth.getSession.bind(supabase.auth);
  vi.spyOn(supabase.auth, 'getSession').mockImplementationOnce(async () => {
    const wynik = await getSession();
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('B')));
    return wynik;
  });
  await api.dodajDoKolejki([{ opis: 'x' }]);
  expect(zapisy.map(z => z.kto)).toEqual(['A']);
});

it('bez zmiany konta zapis idzie do gospodarstwa autora', async () => {
  zaloguj('A');
  await api.addTransakcja(transakcja);
  expect(zapisy).toEqual([expect.objectContaining({ sciezka: 'transakcje', tresc: expect.objectContaining({ household_id: 'dom-A' }) })]);
});

it('klient aplikacji wysyła /logout z keepalive', async () => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://atrapa.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'atrapa');
  const { supabase } = await vi.importActual('../../lib/supabase');
  await supabase.auth.admin.signOut(sesja('A').access_token, 'global');
  const [adres, opcje] = globalThis.fetch.mock.lastCall;
  expect(adres).toContain('/logout');
  expect(opcje.keepalive).toBe(true);
  vi.unstubAllEnvs();
});
