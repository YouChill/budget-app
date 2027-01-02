import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// Zapis należy do tego, kto go zaczął (#200): gdy w trakcie zmieni się konto,
// nie może pójść z tokenem i gospodarstwem następnej osoby. Prawdziwy klient
// supabase-js, bo to jego getSession() oddaje po czasie sesję kogoś innego.
vi.mock('../../lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { fetchSupabase } = await import('../../lib/fetchSupabase');
  const supabase = createClient('https://atrapa.supabase.co', 'atrapa', {
    auth: { autoRefreshToken: false },
    global: { fetch: fetchSupabase },
  });
  return { supabase, db: { budzet: supabase.schema('budzet'), energia: supabase.schema('energia') } };
});

import * as api from '../api';
import { dodajWpis, usunWpis, zmienWpis } from '../energia';
import { saveCategoryRule, saveCategoryRulesBatch } from '../categoryAI';
import { zapiszSalda } from '../oszczednosci';
import { addToQueue, getQueuedOperations, processQueue } from '../offlineQueue';
import { fetchSupabase } from '../../lib/fetchSupabase';
import { trwaInnyZapis } from '../../lib/niezapisane';
import { ustawBiezacego } from '../../lib/wlasciciel';
import { wlaczBlokady } from '../../test/blokady';

wlaczBlokady();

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
  ustawBiezacego(id, JSON.parse(localStorage.getItem(KLUCZ)).access_token);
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

describe('edycja wysyła tylko zmienione pola (#255)', () => {
  const pelny = { ...transakcja, podkategoria: null, komentarz: null };
  it.each([
    ['nowa edycja', { ...transakcja, kwota: -7, zmienione: ['kwota'] }, { kwota: 7 }],
    ['wyczyszczone pole', { ...transakcja, komentarz: '', zmienione: ['komentarz'] }, { komentarz: null }],
    ['wpis ze starszej wersji', transakcja, pelny],
  ])('%s, wprost i z kolejki', async (_, tresc, wyslane) => {
    zaloguj('A');
    await api.updateTransakcja('t1', tresc);
    addToQueue({ action: 'updateTransakcja', userId: 'A', payload: { id: 't1', transakcja: tresc } });
    await processQueue('A');
    expect(zapisy.map(z => z.tresc)).toEqual([wyslane, wyslane]);
  });
});

describe('zmiana konta w trakcie zapisu', () => {
  it.each([
    ['dodanie', () => dodajWpis('taryfy', 'n1', { taryfa: 'X' }, { autor: 'A' })],
    ['zmiana', () => zmienWpis('faktury', 'f1', { numer: '1' }, { autor: 'A' })],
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
    expect(v).toMatchObject({ succeeded: 0, failed: 0 });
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

describe('zasiew kategorii (#244)', () => {
  it.each([
    ['autor podany', () => api.seedDefaultKategorie('A')],
    ['autor z chwili wywołania', () => api.seedDefaultKategorie()],
  ])('konto zmienia się w trakcie liczenia kategorii: nic nie wychodzi (%s)', async (_, zasiej) => {
    zaloguj('A');
    const zwykly = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, o) => {
      if (o?.method !== 'HEAD') return zwykly(url, o);
      wyloguj();
      zaloguj('B');
      return new Response(null, { status: 200, headers: { 'content-range': '*/0' } });
    }));
    await expect(zasiej()).rejects.toMatchObject({ name: 'ZmianaKonta' });
    expect(zapisy).toEqual([]);
  });

  it('wołany dla poprzedniej osoby nie pyta nawet o kategorie następnej', async () => {
    zaloguj('B');
    await expect(api.seedDefaultKategorie('A')).rejects.toMatchObject({ name: 'ZmianaKonta' });
    expect(globalThis.fetch.mock.calls.filter(([url]) => String(url).includes('/kategorie'))).toEqual([]);
    expect(zapisy).toEqual([]);
  });

  it('konto zmienia się, zanim znane jest gospodarstwo', async () => {
    const { e } = await zmianaKontaWTrakcie(() => api.seedDefaultKategorie());
    expect(e).toMatchObject({ name: 'ZmianaKonta' });
    expect(zapisy).toEqual([]);
  });

  it('idzie z tokenem sprawdzonej sesji', async () => {
    zaloguj('A');
    const zwykly = globalThis.fetch;
    let policzone = false;
    vi.stubGlobal('fetch', vi.fn(async (url, o) => {
      if (o?.method !== 'HEAD') return zwykly(url, o);
      policzone = String(url).includes('/transakcje'); // drugie z dwóch liczeń
      return new Response(null, { status: 200, headers: { 'content-range': '*/0' } });
    }));
    const { supabase } = await import('../../lib/supabase');
    const getSession = supabase.auth.getSession.bind(supabase.auth);
    vi.spyOn(supabase.auth, 'getSession').mockImplementation(async () => {
      const wynik = await getSession();
      // Konto zmienia się tuż po ostatnim sprawdzeniu, przed samym zapisem.
      if (policzone) localStorage.setItem(KLUCZ, JSON.stringify(sesja('B')));
      return wynik;
    });
    await api.seedDefaultKategorie();
    expect(zapisy.map(z => z.kto)).toEqual(['A']);
    vi.restoreAllMocks();
  });
});

describe('zasiew tylko w pustym gospodarstwie (#237)', () => {
  // Liczba wierszy z nagłówka content-range; null = serwer jej nie podał.
  const policz = (kategorie, transakcje) => {
    zaloguj('A');
    const zwykly = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, o) => {
      if (o?.method !== 'HEAD') return zwykly(url, o);
      const ile = String(url).includes('/kategorie') ? kategorie : transakcje;
      if (ile === 500) return new Response(null, { status: 500 });
      return new Response(null, { status: 200, headers: ile === null ? {} : { 'content-range': `*/${ile}` } });
    }));
  };

  it.each([[0, 0, 1], [3, 0, 0], [0, 5, 0]])('kategorii: %s, transakcji: %s, zapisów: %s', async (kategorie, transakcje, ile) => {
    policz(kategorie, transakcje);
    await api.seedDefaultKategorie();
    expect(zapisy).toHaveLength(ile);
  });

  it('drugie urządzenie założyło je w tej samej chwili: to nie błąd (#262)', async () => {
    policz(0, 0);
    const zwykly = globalThis.fetch;
    const odpowiedz = (code) => vi.stubGlobal('fetch', vi.fn(async (url, o) => (o?.method === 'POST'
      ? new Response(JSON.stringify({ code, message: 'x' }), { status: 409, headers: { 'content-type': 'application/json' } })
      : zwykly(url, o))));
    odpowiedz('23505');
    expect(await api.seedDefaultKategorie()).toEqual({ success: true, seeded: 0 });
    odpowiedz('23503');
    await expect(api.seedDefaultKategorie()).rejects.toMatchObject({ code: '23503' });
  });

  it.each([[null, 0], [0, null], ['*', 0], [0, '*'], [500, 0], [0, 500]])('nieznana liczba to nie zero (kategorie: %s, transakcje: %s)', async (...ile) => {
    policz(...ile);
    await expect(api.seedDefaultKategorie()).rejects.toBeDefined();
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
  const siec = vi.fn(async () => json({}));
  vi.stubGlobal('fetch', siec);
  fetchSupabase('https://x.test/auth/v1/logout?scope=global', { method: 'POST' });
  fetchSupabase('https://x.test/rest/v1/transakcje', { method: 'POST' });
  expect(siec.mock.calls.map(([, o]) => o.keepalive)).toEqual([true, undefined]);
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

describe('token w RPC', () => {
  it.each([
    ['dodajDoKolejki', () => api.dodajDoKolejki([{ opis: 'x' }])],
    ['zatwierdzKolejke', () => api.zatwierdzKolejke([{ dowod_id: 'd' }])],
    ['importujTransakcje', () => api.importujTransakcje([{ data: '2026-12-01', kwota: -5, opis: 'x' }])],
  ])('%s: token sprawdzonej sesji, nawet gdy konto zmieni się tuż po sprawdzeniu', async (_, zapisz) => {
    zaloguj('A');
    const { supabase } = await import('../../lib/supabase');
    const getSession = supabase.auth.getSession.bind(supabase.auth);
    vi.spyOn(supabase.auth, 'getSession').mockImplementationOnce(async () => {
      const wynik = await getSession();
      localStorage.setItem(KLUCZ, JSON.stringify(sesja('B')));
      return wynik;
    });
    await zapisz();
    expect(zapisy.map(z => z.kto)).toEqual(['A']);
  });

  it('każda partia ma token aktualny w chwili jej wysłania', async () => {
    zaloguj('A', 3600);
    const tokeny = [];
    const zwykly = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, o) => {
      if (String(url).includes('/rpc/')) {
        tokeny.push(new Headers(o.headers).get('authorization'));
        zaloguj('A', 7200); // odświeżony między partiami
      }
      return zwykly(url, o);
    }));
    await api.dodajDoKolejki(Array.from({ length: 1001 }, () => ({ opis: 'x' })));
    expect(tokeny).toHaveLength(2);
    expect(tokeny[0]).not.toBe(tokeny[1]);
  });
});

describe('wygasły token, serwer logowania nieosiągalny (#242)', () => {
  it('to brak sesji dla kolejki, ale nie odpowiedź 401', async () => {
    addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: { ...transakcja, id: 'x1' } } });
    zaloguj('A', -60);
    // Prawdziwy klient ponawiałby do 30 s, a potem oddał to samo.
    const { supabase } = await import('../../lib/supabase');
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: null }, error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }),
    });
    const err = await api.getUserProfile().catch(e => e);
    expect(err.brakSesji).toBe(true);
    expect(err.odpowiedz401).toBeUndefined();
    await processQueue('A');
    expect(getQueuedOperations('A').map(op => [op.blad, op.attempts])).toEqual([['sesja', undefined]]);
    vi.restoreAllMocks();
  });
});

describe('401 i kolejka offline (#222)', () => {
  const odmowa = (tresc, status = 401) => json(tresc, status);
  const dodaj = () => addToQueue({ action: 'addTransakcja', userId: 'A', payload: { transakcja: { ...transakcja, id: 'a1' } } });
  const nasluch = () => {
    const wygaslo = vi.fn();
    window.addEventListener('auth:session-expired', wygaslo);
    onTestFinished(() => window.removeEventListener('auth:session-expired', wygaslo));
    return wygaslo;
  };
  const odpowiadaj = (warunek, odp) => {
    const zwykly = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, o) => (warunek(String(url), o) ? odp(o) : zwykly(url, o))));
  };

  // Wylogowanie pomaga tylko na wygasły albo zepsuty token. PGRST303 z tym
  // komunikatem to różnica zegarów — nowy token dostałby to samo.
  it.each([
    ['PGRST301', () => odmowa({ code: 'PGRST301', message: 'JWT invalid' }), true],
    ['PGRST303, wygasł', () => odmowa({ code: 'PGRST303', message: 'JWT expired' }), true],
    ['PGRST303, różnica zegarów', () => odmowa({ code: 'PGRST303', message: 'JWT issued at future' }), false],
    ['z bramki, bez kodu', () => odmowa({ message: 'Unauthorized' }), false],
    ['bez treści', () => new Response(null, { status: 401 }), false],
    ['nie JSON', () => new Response('<h1>401</h1>', { status: 401 }), false],
  ])('trzy przeładowania przy 401 na profilu (%s): zmiana zostaje bez zużytej próby', async (_, odp, wylogowuje) => {
    dodaj();
    const wygaslo = nasluch();
    odpowiadaj(url => url.includes('/profiles'), async () => odp());
    for (let i = 0; i < 3; i++) {
      api.clearProfileCache(); // jak po przeładowaniu
      zaloguj('A');
      await processQueue('A');
    }
    expect(getQueuedOperations('A').map(op => op.attempts)).toEqual([undefined]);
    expect(wygaslo).toHaveBeenCalledTimes(wylogowuje ? 3 : 0);
  });

  it('brak uprawnień (42501) to nie brak sesji: zużywa próbę i nie wylogowuje', async () => {
    dodaj();
    zaloguj('A');
    const wygaslo = nasluch();
    odpowiadaj((_, o) => o?.method === 'POST', async () => odmowa({ code: '42501', message: 'permission denied for table transakcje' }, 403));
    await processQueue('A');
    expect(getQueuedOperations('A').map(op => op.attempts)).toEqual([1]);
    expect(wygaslo).not.toHaveBeenCalled();
  });

  it.each([
    ['spóźnione, sprzed ponownego zalogowania', true, 0],
    ['dla bieżącego tokenu', false, 1],
  ])('401 %s', async (_, zaloguj2, ile) => {
    dodaj();
    zaloguj('A', 3600);
    const wygaslo = nasluch();
    odpowiadaj((_url, o) => o?.method === 'POST', async () => {
      if (zaloguj2) zaloguj('A', 7200); // nowa sesja, zanim przyszła odpowiedź na starą
      return odmowa({ code: 'PGRST301', message: 'JWT expired' });
    });
    await processQueue('A');
    expect(wygaslo).toHaveBeenCalledTimes(ile);
    expect(getQueuedOperations('A').map(op => op.attempts)).toEqual([undefined]);
  });
});

// Prawdziwy klient supabase-js: skąd kolejka zna status odpowiedzi (#240).
describe('kolejka offline: przyczyna błędu z odpowiedzi serwera', () => {
  const zmiany = {
    addTransakcja: { transakcja: { ...transakcja, id: 'a1' } },
    updateTransakcja: { id: 'a1', transakcja },
    deleteTransakcja: { id: 'a1' },
  };
  const odpowiadaj = (warunek, odp) => {
    const zwykly = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, o) => (warunek(String(url), o) ? odp() : zwykly(url, o))));
  };
  const zapis = (_url, o) => o?.method && o.method !== 'GET';

  it.each(Object.keys(zmiany).flatMap(akcja => [
    [akcja, 'brak sieci', () => Promise.reject(new TypeError('Failed to fetch')), 'siec'],
    [akcja, '503', async () => json({ message: 'x' }, 503), 'serwer'],
    [akcja, '502 bez JSON', async () => new Response('<h1>502</h1>', { status: 502 }), 'serwer'],
    [akcja, '403', async () => json({ code: '42501', message: 'x' }, 403), 'uprawnienia'],
    [akcja, '400', async () => json({ code: '22P02', message: 'x' }, 400), 'dane'],
    [akcja, '409', async () => json({ code: '23503', message: 'x' }, 409), 'konflikt'],
  ]))('%s: %s', async (akcja, _, odp, przyczyna) => {
    addToQueue({ action: akcja, userId: 'A', payload: zmiany[akcja] });
    zaloguj('A');
    odpowiadaj(zapis, odp);
    await processQueue('A');
    expect(getQueuedOperations('A')).toEqual([expect.objectContaining({ blad: przyczyna, attempts: 1 })]);
  });

  // #247: PostgREST oddaje zmienione wiersze, a edycja bez zmian też jest zmianą.
  it.each([
    ['edycja usuniętej na innym urządzeniu', 'updateTransakcja', [], 'usunieta'],
    ['edycja, która niczego nie zmienia', 'updateTransakcja', [{ id: 'a1' }], null],
    ['usunięcie już usuniętej', 'deleteTransakcja', [], null],
  ])('zero wierszy: %s', async (_, akcja, wiersze, przyczyna) => {
    addToQueue({ action: akcja, userId: 'A', payload: zmiany[akcja] });
    zaloguj('A');
    const adresy = [];
    odpowiadaj((url, o) => zapis(url, o) && adresy.push(new URL(url).searchParams.get('select')), async () => json(wiersze));
    expect(await processQueue('A')).toMatchObject({ succeeded: przyczyna ? 0 : 1, ponowic: false });
    expect(getQueuedOperations('A').map(op => op.blad)).toEqual(przyczyna ? [przyczyna] : []);
    if (akcja === 'updateTransakcja') expect(adresy).toEqual(['id']);
  });

  it('zawieszone żądanie: limit czasu, zmiana zostaje, a pozostałe wychodzą (#248)', async () => {
    zaloguj('A');
    await api.getHouseholdId('A');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => vi.useRealTimers());
    addToQueue({ action: 'addTransakcja', userId: 'A', payload: zmiany.addTransakcja });
    addToQueue({ action: 'deleteTransakcja', userId: 'A', payload: { id: 'a2' } });
    odpowiadaj((_url, o) => o?.method === 'POST', () => new Promise(() => {}));
    const wysylka = processQueue('A');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await wysylka).toMatchObject({ succeeded: 1, failed: 1, ponowic: true });
    expect(getQueuedOperations('A')).toEqual([expect.objectContaining({ action: 'addTransakcja', blad: 'czas' })]);
  });

  it('błąd serwera już na profilu też jest przejściowy', async () => {
    addToQueue({ action: 'deleteTransakcja', userId: 'A', payload: zmiany.deleteTransakcja });
    zaloguj('A');
    odpowiadaj(url => url.includes('/profiles'), async () => json({ message: 'x' }, 500));
    await processQueue('A');
    expect(getQueuedOperations('A')[0].blad).toBe('serwer');
    expect(zapisy).toEqual([]);
  });

  it('409/23505 przy dodaniu znaczy „już zapisane": znika z kolejki i unieważnia pamięć roku', async () => {
    addToQueue({ action: 'addTransakcja', userId: 'A', payload: zmiany.addTransakcja });
    zaloguj('A');
    sessionStorage.setItem('yearly_transakcje_A_2026', '[]');
    odpowiadaj(zapis, async () => json({ code: '23505', message: 'x' }, 409));
    expect(await processQueue('A')).toMatchObject({ succeeded: 1 });
    expect(getQueuedOperations('A')).toEqual([]);
    expect(sessionStorage.getItem('yearly_transakcje_A_2026')).toBeNull();
  });
});

describe('fetchSupabase zmienia tylko 401 z danych', () => {
  const zapytaj = (sciezka, odp) => {
    zaloguj('A');
    vi.stubGlobal('fetch', vi.fn(async () => odp));
    return fetchSupabase(`https://atrapa.supabase.co${sciezka}`, { headers: { authorization: 'Bearer poprzedni' } });
  };

  it('odpowiedź logowania przechodzi bez zmian', async () => {
    const odp = json({ code: 'bad_jwt', message: 'x' }, 401);
    expect(await zapytaj('/auth/v1/user', odp)).toBe(odp);
  });

  it.each([200, 403, 409, 500])('status %i przechodzi bez zmian, także na stary token', async (status) => {
    const odp = json({ code: 'x' }, status);
    expect(await zapytaj('/dane', odp)).toBe(odp);
  });

  it('401 na stary token jest zastąpione, na bieżący zachowuje treść', async () => {
    expect(await (await zapytaj('/dane', json({ code: 'PGRST301', message: 'JWT expired' }, 401))).json())
      .toEqual({ code: 'STARY_TOKEN', message: expect.any(String), brakSesji: true, odpowiedz401: true });
    ustawBiezacego('A', 'poprzedni');
    globalThis.fetch.mockResolvedValue(json({ code: 'PGRST301', message: 'JWT expired', details: 'd' }, 401));
    const odp = await fetchSupabase('https://atrapa.supabase.co/dane', { headers: { authorization: 'Bearer poprzedni' } });
    expect(odp.status).toBe(401);
    expect(await odp.json()).toEqual({ code: 'PGRST301', message: 'JWT expired', details: 'd', brakSesji: true, odpowiedz401: true });
  });
});

it('bez zmiany konta zapis idzie do gospodarstwa autora', async () => {
  zaloguj('A');
  await api.addTransakcja(transakcja);
  expect(zapisy).toEqual([expect.objectContaining({ sciezka: 'transakcje', tresc: expect.objectContaining({ household_id: 'dom-A' }) })]);
});

it('budżet czekający na token: „Wyloguj” o nim wie, zanim wyjdzie żądanie (#321)', async () => {
  zaloguj('A', -10);
  const zapis = api.setBudget({ kategoria: 'Dom', limit: 5, rok: 2026, zakres: 'yearly' });
  await vi.waitFor(() => expect(dokonczOdswiezenie).toBeTypeOf('function'));
  expect([zapisy.length, trwaInnyZapis()]).toEqual([0, true]);
  dokonczOdswiezenie();
  await zapis;
  expect([zapisy.length, trwaInnyZapis()]).toEqual([1, false]);
});

it('salda: zgłoszenie trwa też w trakcie odczytu przed zapisem (#321)', async () => {
  zaloguj('A');
  const zwykly = globalThis.fetch.getMockImplementation();
  let oddaj;
  globalThis.fetch.mockImplementation((url, opcje) => (String(url).includes('/konta_oszczednosci')
    ? new Promise(ok => { oddaj = () => ok(json([{ id: 'k', zamkniete_od: null }])); })
    : String(url).includes('/salda_oszczednosci') && opcje.method === 'GET' ? Promise.resolve(json([])) : zwykly(url, opcje)));
  const zapis = zapiszSalda([{ konto_id: 'k', miesiac: '2026-12-01', saldo: 5, mozliwe: [null] }], 'A');
  await vi.waitFor(() => expect(oddaj).toBeTypeOf('function'));
  expect([zapisy.length, trwaInnyZapis()]).toEqual([0, true]);
  oddaj();
  await zapis;
  expect([zapisy.length, trwaInnyZapis()]).toEqual([1, false]);
});

// Ostatni: tworzy drugiego klienta z tą samą sesją.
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
