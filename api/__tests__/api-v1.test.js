/**
 * Testy REST API /api/v1/* — routing, autoryzacja, walidacja,
 * izolacja gospodarstw (household) i ochrona przed mass assignment.
 *
 * Klient Supabase jest mockowany — testy sprawdzają kontrakt HTTP oraz to,
 * jakie zapytania API buduje (w szczególności jawne filtry household_id).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';

const HOUSEHOLD_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const USER_ID = '11111111-2222-3333-4444-555555555555';
const ROW_ID = '99999999-8888-7777-6666-555555555555';

// Stan mocka konfigurowany per test
const state = {
  user: null,
  profile: null,
  tables: {},
  chains: {},
  rpc: null,
  rpcCalls: [],
  rpcSchemas: [],
};

function makeChain(table) {
  const response = () => state.tables[table] ?? { data: [], error: null, count: 0 };
  const chain = { calls: [] };
  const methods = ['select', 'insert', 'update', 'delete', 'upsert', 'eq', 'gte', 'lt', 'lte', 'is', 'in', 'order'];
  for (const m of methods) {
    chain[m] = vi.fn((...args) => {
      chain.calls.push([m, ...args]);
      return chain;
    });
  }
  chain.range = vi.fn(() => Promise.resolve(response()));
  chain.single = vi.fn(() => Promise.resolve(response()));
  chain.maybeSingle = vi.fn(() => Promise.resolve(response()));
  chain.then = (onFulfilled, onRejected) => Promise.resolve(response()).then(onFulfilled, onRejected);
  return chain;
}

function makeDb(schema) {
  return {
    rpc: vi.fn((name, args) => {
      state.rpcCalls.push([name, args]);
      state.rpcSchemas.push([name, schema]);
      return Promise.resolve(state.rpc ?? { data: null, error: null });
    }),
    from: vi.fn(table => {
      const chain = makeChain(table);
      chain.schema = schema;
      state.chains[table] = chain;
      return chain;
    }),
  };
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn(() =>
        Promise.resolve(
          state.user
            ? { data: { user: state.user }, error: null }
            : { data: { user: null }, error: { message: 'invalid token' } }
        )
      ),
    },
    ...makeDb('public'),
    schema: vi.fn(name => makeDb(name)),
  })),
}));

let handler;

beforeAll(async () => {
  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  handler = (await import('../v1/[...route].js')).default;
});

beforeEach(() => {
  state.user = { id: USER_ID, email: 'test@example.com' };
  state.profile = { household_id: HOUSEHOLD_ID, display_name: 'Test', email: 'test@example.com' };
  state.tables = {
    profiles: { data: state.profile, error: null },
  };
  state.chains = {};
  state.rpc = null;
  state.rpcCalls = [];
  state.rpcSchemas = [];
});

function mockReq({ method = 'GET', route = [], query = {}, body, token = 'valid-token', url } = {}) {
  return {
    method,
    url,
    query: url !== undefined ? { ...query } : { ...query, route },
    body,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  };
}

function mockRes() {
  const res = { statusCode: null, headers: {}, body: undefined };
  res.setHeader = vi.fn((k, v) => { res.headers[k] = v; });
  res.status = vi.fn(code => { res.statusCode = code; return res; });
  res.json = vi.fn(payload => { res.body = payload; return res; });
  res.end = vi.fn(() => res);
  return res;
}

async function call(reqOpts) {
  const req = mockReq(reqOpts);
  const res = mockRes();
  await handler(req, res);
  return res;
}

// ── AUTORYZACJA ─────────────────────────────────────────────────────────────

describe('autoryzacja', () => {
  it('zwraca 401 bez nagłówka Authorization', async () => {
    const res = await call({ route: ['transakcje'], token: null });
    expect(res.statusCode).toBe(401);
  });

  it('zwraca 401 dla nieważnego tokenu', async () => {
    state.user = null;
    const res = await call({ route: ['transakcje'] });
    expect(res.statusCode).toBe(401);
  });

  it('zwraca 403 gdy profil nie ma przypisanego gospodarstwa', async () => {
    state.tables.profiles = { data: { household_id: null, display_name: 'X' }, error: null };
    const res = await call({ route: ['transakcje'] });
    expect(res.statusCode).toBe(403);
  });

  it('wymaga autoryzacji także dla nieznanych ścieżek (auth przed routingiem)', async () => {
    const res = await call({ route: ['nieistniejacy-zasob'], token: null });
    expect(res.statusCode).toBe(401);
  });

  it('ustawia Cache-Control: no-store na każdej odpowiedzi', async () => {
    const res = await call({ route: ['transakcje'], token: null });
    expect(res.headers['Cache-Control']).toBe('no-store');
  });
});

// ── ROUTING ─────────────────────────────────────────────────────────────────

describe('routing', () => {
  it('zwraca 404 dla nieznanego zasobu', async () => {
    const res = await call({ route: ['faktury'] });
    expect(res.statusCode).toBe(404);
  });

  it('zwraca 404 dla zbyt głębokiej ścieżki', async () => {
    const res = await call({ route: ['transakcje', ROW_ID, 'extra'] });
    expect(res.statusCode).toBe(404);
  });

  it('zwraca 405 z nagłówkiem Allow dla niedozwolonej metody na kolekcji', async () => {
    const res = await call({ method: 'DELETE', route: ['transakcje'] });
    expect(res.statusCode).toBe(405);
    expect(res.headers['Allow']).toBe('GET, POST');
  });

  it('zwraca 400 dla id niebędącego UUID', async () => {
    const res = await call({ route: ['transakcje', 'abc'] });
    expect(res.statusCode).toBe(400);
  });
});

// ── IZOLACJA GOSPODARSTW ────────────────────────────────────────────────────

describe('izolacja household', () => {
  it('lista transakcji filtruje po household_id z profilu', async () => {
    state.tables.transakcje = { data: [], error: null, count: 0 };
    const res = await call({ route: ['transakcje'] });
    expect(res.statusCode).toBe(200);
    expect(state.chains.transakcje.calls).toContainEqual(['eq', 'household_id', HOUSEHOLD_ID]);
  });

  it('POST ignoruje household_id z body — rekord dostaje household z profilu (mass assignment)', async () => {
    state.tables.transakcje = { data: [{ id: ROW_ID }], error: null };
    const res = await call({
      method: 'POST',
      route: ['transakcje'],
      body: {
        data: '2026-07-01', typ: 'Wydatek', kwota: 50, kategoria: 'Jedzenie',
        household_id: 'ffffffff-0000-0000-0000-000000000000',
        id: 'ffffffff-0000-0000-0000-000000000001',
      },
    });
    expect(res.statusCode).toBe(201);
    const [, inserted] = state.chains.transakcje.calls.find(c => c[0] === 'insert');
    expect(inserted[0].household_id).toBe(HOUSEHOLD_ID);
    expect(inserted[0].id).toBeUndefined();
  });

  it('UPDATE zawsze filtruje po household_id (nie da się nadpisać cudzego rekordu)', async () => {
    state.tables.transakcje = { data: { id: ROW_ID }, error: null };
    await call({
      method: 'PATCH',
      route: ['transakcje', ROW_ID],
      body: { kwota: 99 },
    });
    expect(state.chains.transakcje.calls).toContainEqual(['eq', 'household_id', HOUSEHOLD_ID]);
  });

  it('DELETE rekordu spoza gospodarstwa zwraca 404 (bez wycieku informacji)', async () => {
    state.tables.osoby = { data: [], error: null };
    const res = await call({ method: 'DELETE', route: ['osoby', ROW_ID] });
    expect(res.statusCode).toBe(404);
    expect(state.chains.osoby.calls).toContainEqual(['eq', 'household_id', HOUSEHOLD_ID]);
  });
});

// ── WALIDACJA ───────────────────────────────────────────────────────────────

describe('walidacja transakcji', () => {
  it('odrzuca transakcję bez wymaganych pól', async () => {
    const res = await call({ method: 'POST', route: ['transakcje'], body: { kwota: 10 } });
    expect(res.statusCode).toBe(400);
    expect(res.body.details).toEqual(expect.arrayContaining([
      expect.stringContaining('"data"'),
      expect.stringContaining('"typ"'),
      expect.stringContaining('"kategoria"'),
    ]));
  });

  it('odrzuca nieprawidłowy typ i kwotę zero', async () => {
    const res = await call({
      method: 'POST',
      route: ['transakcje'],
      body: { data: '2026-07-01', typ: 'Zakup', kwota: 0, kategoria: 'X' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('odrzuca nieistniejącą datę kalendarzową', async () => {
    const res = await call({
      method: 'POST',
      route: ['transakcje'],
      body: { data: '2026-02-30', typ: 'Wydatek', kwota: 10, kategoria: 'X' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('normalizuje kwotę do wartości bezwzględnej', async () => {
    state.tables.transakcje = { data: [{ id: ROW_ID }], error: null };
    await call({
      method: 'POST',
      route: ['transakcje'],
      body: { data: '2026-07-01', typ: 'Wydatek', kwota: -123.45, kategoria: 'X' },
    });
    const [, inserted] = state.chains.transakcje.calls.find(c => c[0] === 'insert');
    expect(inserted[0].kwota).toBe(123.45);
  });

  it('odrzuca batch większy niż limit', async () => {
    const tx = { data: '2026-07-01', typ: 'Wydatek', kwota: 1, kategoria: 'X' };
    const res = await call({
      method: 'POST',
      route: ['transakcje'],
      body: Array.from({ length: 501 }, () => ({ ...tx })),
    });
    expect(res.statusCode).toBe(413);
  });

  it('wskazuje indeks błędnego rekordu w batchu', async () => {
    const ok = { data: '2026-07-01', typ: 'Wydatek', kwota: 1, kategoria: 'X' };
    const res = await call({
      method: 'POST',
      route: ['transakcje'],
      body: [ok, { ...ok, kwota: 'zła' }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('rekord 1');
  });

  it('PATCH z pustym zestawem pól zwraca 400', async () => {
    const res = await call({
      method: 'PATCH',
      route: ['transakcje', ROW_ID],
      body: { nieznane_pole: 1 },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('walidacja budżetów', () => {
  it('wymaga miesiaca dla zakresu monthly', async () => {
    const res = await call({
      method: 'POST',
      route: ['budzety'],
      body: { kategoria: 'Jedzenie', limit_kwota: 1000, zakres: 'monthly', rok: 2026 },
    });
    expect(res.statusCode).toBe(400);
  });

  it('dla zakresu yearly wymusza miesiac = null', async () => {
    state.tables.budzety = { data: [{ id: ROW_ID }], error: null };
    await call({
      method: 'POST',
      route: ['budzety'],
      body: { kategoria: 'Jedzenie', limit_kwota: 1000, zakres: 'yearly', rok: 2026, miesiac: 5 },
    });
    const [, inserted] = state.chains.budzety.calls.find(c => c[0] === 'insert');
    expect(inserted[0].miesiac).toBeNull();
  });

  it('duplikat budżetu (unikalny indeks) zwraca 409', async () => {
    state.tables.budzety = { data: null, error: { code: '23505', message: 'duplicate key' } };
    const res = await call({
      method: 'POST',
      route: ['budzety'],
      body: { kategoria: 'Jedzenie', limit_kwota: 1000, zakres: 'monthly', rok: 2026, miesiac: 7 },
    });
    expect(res.statusCode).toBe(409);
  });
});

// ── FILTRY LIST ─────────────────────────────────────────────────────────────

describe('filtry list', () => {
  it('miesiac bez roku zwraca 400', async () => {
    const res = await call({ route: ['transakcje'], query: { miesiac: '7' } });
    expect(res.statusCode).toBe(400);
  });

  it('rok+miesiac budują zakres dat', async () => {
    state.tables.transakcje = { data: [], error: null, count: 0 };
    await call({ route: ['transakcje'], query: { rok: '2026', miesiac: '12' } });
    const calls = state.chains.transakcje.calls;
    expect(calls).toContainEqual(['gte', 'data', '2026-12-01']);
    expect(calls).toContainEqual(['lt', 'data', '2027-01-01']);
  });

  it('nieprawidłowy parametr typ zwraca 400', async () => {
    const res = await call({ route: ['transakcje'], query: { typ: 'Inne' } });
    expect(res.statusCode).toBe(400);
  });

  it('paginacja jest ograniczona do maksymalnego limitu', async () => {
    state.tables.transakcje = { data: [], error: null, count: 0 };
    const res = await call({ route: ['transakcje'], query: { limit: '99999', offset: '-5' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.limit).toBe(500);
    expect(res.body.offset).toBe(0);
    expect(state.chains.transakcje.range).toHaveBeenCalledWith(0, 499);
  });
});

// ── OPERACJE CRUD ───────────────────────────────────────────────────────────

describe('operacje CRUD', () => {
  it('GET /me zwraca użytkownika, profil i gospodarstwo', async () => {
    state.tables.households = { data: { id: HOUSEHOLD_ID, name: 'Dom' }, error: null };
    const res = await call({ route: ['me'] });
    expect(res.statusCode).toBe(200);
    expect(res.body.user.id).toBe(USER_ID);
    expect(res.body.household).toEqual({ id: HOUSEHOLD_ID, name: 'Dom' });
  });

  it('GET rekordu, który nie istnieje, zwraca 404', async () => {
    state.tables.transakcje = { data: null, error: null };
    const res = await call({ route: ['transakcje', ROW_ID] });
    expect(res.statusCode).toBe(404);
  });

  it('POST osoby zwraca 201 z utworzonym rekordem', async () => {
    state.tables.osoby = { data: [{ id: ROW_ID, nazwa: 'Ania' }], error: null };
    const res = await call({ method: 'POST', route: ['osoby'], body: { nazwa: '  Ania  ' } });
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ id: ROW_ID, nazwa: 'Ania' });
    const [, inserted] = state.chains.osoby.calls.find(c => c[0] === 'insert');
    expect(inserted[0].nazwa).toBe('Ania'); // przycięte spacje
  });

  it('DELETE istniejącego rekordu zwraca 204 bez body', async () => {
    state.tables.osoby = { data: [{ id: ROW_ID }], error: null };
    const res = await call({ method: 'DELETE', route: ['osoby', ROW_ID] });
    expect(res.statusCode).toBe(204);
    expect(res.end).toHaveBeenCalled();
  });

  it('PATCH kategorii aktualizuje tylko przysłane pola', async () => {
    state.tables.kategorie = { data: { id: ROW_ID, typ: 'Wydatek', kategoria: 'Nowa', podkategoria: null }, error: null };
    const res = await call({
      method: 'PATCH',
      route: ['kategorie', ROW_ID],
      body: { kategoria: 'Nowa' },
    });
    expect(res.statusCode).toBe(200);
    const [, updated] = state.chains.kategorie.calls.find(c => c[0] === 'update');
    expect(updated).toEqual({ kategoria: 'Nowa' });
  });

  it('wygasła sesja (PGRST301) daje 401', async () => {
    state.tables.transakcje = { data: null, error: { code: 'PGRST301', message: 'JWT expired' } };
    const res = await call({ route: ['transakcje'] });
    expect(res.statusCode).toBe(401);
  });
});

// ── IDEMPOTENTNY IMPORT (migracja 014) ──────────────────────────────────────

describe('POST /transakcje z odciskiem', () => {
  const TX_ID = '12345678-1234-1234-1234-123456789012';
  const body = {
    data: '2026-10-04', typ: 'Wydatek', kwota: 59.99, kategoria: 'Rachunki', podkategoria: 'Telefon',
    osoba: 'Paweł', kwota_pelna: 119.98, udzial: '1/2',
    zrodlo: 'millennium', zrodlo_id: 'abc123', dokument: 'F/60345080/09/26',
    household_id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
  };

  it('idzie przez RPC importuj_transakcje z dowodem i bez household_id z body', async () => {
    state.rpc = { data: { dodane: 1, pominiete: 0, polaczone: 0, wyniki: [{ status: 'dodana', transakcja_id: TX_ID }] }, error: null };
    state.tables.transakcje = { data: [{ id: TX_ID, kwota: 59.99 }], error: null };
    const res = await call({ method: 'POST', route: ['transakcje'], body });

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ id: TX_ID });
    const [name, args] = state.rpcCalls[0];
    expect(name).toBe('importuj_transakcje');
    const [poz] = args.p.pozycje;
    expect(poz.dowod).toMatchObject({ zrodlo: 'millennium', zrodlo_id: 'abc123', kwota_pelna: -119.98 });
    expect(poz.transakcja).toMatchObject({ kwota: 59.99, udzial: '1/2' });
    expect(JSON.stringify(args)).not.toContain('ffffffff');
  });

  it('ponowne wysłanie tego samego zrodlo_id → 200 skipped, bez błędu', async () => {
    state.rpc = { data: { dodane: 0, pominiete: 1, polaczone: 0, wyniki: [{ status: 'pominieta', transakcja_id: TX_ID }] }, error: null };
    const res = await call({ method: 'POST', route: ['transakcje'], body });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ skipped: true, id: TX_ID });
  });

  it('batch raportuje liczbę pominiętych', async () => {
    state.rpc = { data: { dodane: 0, pominiete: 2, polaczone: 0, wyniki: [{ status: 'pominieta' }, { status: 'pominieta' }] }, error: null };
    const res = await call({ method: 'POST', route: ['transakcje'], body: [body, { ...body, zrodlo_id: 'abc124' }] });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ count: 0, skipped: 2 });
  });

  it('bez zrodlo_id — zwykły INSERT, bez RPC', async () => {
    const { zrodlo: _z, zrodlo_id: _zid, dokument: _d, ...plain } = body;
    state.tables.transakcje = { data: [{ id: TX_ID }], error: null };
    const res = await call({ method: 'POST', route: ['transakcje'], body: plain });
    expect(res.statusCode).toBe(201);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('zrodlo_id bez zrodlo → 400', async () => {
    const res = await call({ method: 'POST', route: ['transakcje'], body: { ...body, zrodlo: undefined } });
    expect(res.statusCode).toBe(400);
  });

  it('nieprawidłowy udział → 400', async () => {
    const res = await call({ method: 'POST', route: ['transakcje'], body: { ...body, udzial: '3/2' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('/zobowiazania', () => {
  it('POST to upsert po (household, kontrahent, dokument) bez nadpisywania pól nieprzysłanych', async () => {
    state.tables.zobowiazania = { data: [{ id: ROW_ID }], error: null };
    const res = await call({
      method: 'POST',
      route: ['zobowiazania'],
      body: { kontrahent: ' Play ', dokument: 'F/60345080/09/26', kwota_pelna: 119.98, termin: '2026-10-05', udzial: '1/2', household_id: 'x' },
    });
    expect(res.statusCode).toBe(200);
    const upsert = state.chains.zobowiazania.calls.find(c => c[0] === 'upsert');
    expect(upsert[1][0]).toMatchObject({ kontrahent: 'play', household_id: HOUSEHOLD_ID });
    expect(upsert[1][0]).not.toHaveProperty('status');
    expect(upsert[2]).toEqual({ onConflict: 'household_id,kontrahent,dokument', defaultToNull: false });
  });

  it('GET filtruje po statusie i household', async () => {
    state.tables.zobowiazania = { data: [], error: null, count: 0 };
    const res = await call({ route: ['zobowiazania'], query: { status: 'otwarte' } });
    expect(res.statusCode).toBe(200);
    const calls = state.chains.zobowiazania.calls;
    expect(calls).toContainEqual(['eq', 'household_id', HOUSEHOLD_ID]);
    expect(calls).toContainEqual(['eq', 'status', 'otwarte']);
  });

  it('nieznany status → 400', async () => {
    const res = await call({ route: ['zobowiazania'], query: { status: 'zaplacone' } });
    expect(res.statusCode).toBe(400);
  });

  it('PATCH zmienia status', async () => {
    state.tables.zobowiazania = { data: { id: ROW_ID, status: 'oplacone' }, error: null };
    const res = await call({ method: 'PATCH', route: ['zobowiazania', ROW_ID], body: { status: 'oplacone' } });
    expect(res.statusCode).toBe(200);
    const update = state.chains.zobowiazania.calls.find(c => c[0] === 'update');
    expect(update[1]).toEqual({ status: 'oplacone' });
  });
});

// ── HMAC RACHUNKÓW (#130) ───────────────────────────────────────────────────

describe('POST /rachunki/hmac', () => {
  const KLUCZ = Buffer.alloc(48, 7).toString('base64');
  const NRB = '61109010140000071219812874';
  const hmac = (body) => call({ method: 'POST', route: ['rachunki', 'hmac'], body });

  beforeEach(() => { process.env.RACHUNEK_HMAC_KEY = KLUCZ; });
  afterAll(() => { delete process.env.RACHUNEK_HMAC_KEY; });

  it('401 bez tokenu', async () => {
    const res = await call({ method: 'POST', route: ['rachunki', 'hmac'], body: { rachunki: [NRB] }, token: null });
    expect(res.statusCode).toBe(401);
  });

  it('503 bez klucza albo z kluczem krótszym niż 32 bajty', async () => {
    delete process.env.RACHUNEK_HMAC_KEY;
    expect((await hmac({ rachunki: [NRB] })).statusCode).toBe(503);
    process.env.RACHUNEK_HMAC_KEY = Buffer.alloc(16, 1).toString('base64');
    const res = await hmac({ rachunki: [NRB] });
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/RACHUNEK_HMAC_KEY/);
  });

  it('400 przy > 2000 elementów, zbyt długim elemencie albo złym typie — bez wartości w odpowiedzi', async () => {
    expect((await hmac({ rachunki: Array(2001).fill(NRB) })).statusCode).toBe(400);
    const dlugi = await hmac({ rachunki: [NRB, 'PL' + '1'.repeat(40)] });
    expect(dlugi.statusCode).toBe(400);
    expect(JSON.stringify(dlugi.body)).not.toContain('1111111111');
    expect((await hmac({ rachunki: [123] })).statusCode).toBe(400);
    expect((await hmac({})).statusCode).toBe(400);
  });

  it('405 dla GET, 404 dla nieznanej podścieżki', async () => {
    expect((await call({ route: ['rachunki', 'hmac'] })).statusCode).toBe(405);
    expect((await call({ method: 'POST', route: ['rachunki'] })).statusCode).toBe(404);
  });

  it('ten sam rachunek → ten sam HMAC; PL i spacje bez znaczenia; krótki → null', async () => {
    const res = await hmac({ rachunki: [NRB, `PL${NRB}`, '61 1090 1014 0000 0712 1981 2874', '12345', ''] });
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('no-store');
    const [a, b, c, d, e] = res.body.hmac;
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect([d, e]).toEqual([null, null]);
  });

  it('inne gospodarstwo → inny HMAC; inny klucz → inny HMAC', async () => {
    const [a] = (await hmac({ rachunki: [NRB] })).body.hmac;
    state.tables.profiles = { data: { ...state.profile, household_id: '00000000-1111-2222-3333-444444444444' }, error: null };
    const [b] = (await hmac({ rachunki: [NRB] })).body.hmac;
    expect(b).not.toBe(a);
    state.tables.profiles = { data: state.profile, error: null };
    process.env.RACHUNEK_HMAC_KEY = Buffer.alloc(48, 9).toString('base64');
    const [c] = (await hmac({ rachunki: [NRB] })).body.hmac;
    expect(c).not.toBe(a);
  });

  it('nie loguje rachunków ani wyników', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});
    await hmac({ rachunki: [NRB] });
    delete process.env.RACHUNEK_HMAC_KEY;
    await hmac({ rachunki: [NRB] });
    const wszystko = JSON.stringify([...log.mock.calls, ...info.mock.calls].map(a => a.map(String)));
    expect(wszystko).not.toContain('1219812874');
    log.mockRestore();
    info.mockRestore();
  });
});

// ── SCHEMAT budzet (#162) ───────────────────────────────────────────────────

describe('schemat budzet', () => {
  it.each(['transakcje', 'kategorie', 'osoby', 'zobowiazania', 'budzety'])(
    'GET /%s czyta z budzet.<tabela>, profil z public',
    async table => {
      state.tables[table] = { data: [], error: null, count: 0 };
      const res = await call({ route: [table] });
      expect(res.statusCode).toBe(200);
      expect(state.chains[table].schema).toBe('budzet');
      expect(state.chains.profiles.schema).toBe('public');
    }
  );

  it('importuj_transakcje i odczyt utworzonych wierszy idą przez budzet', async () => {
    const TX_ID = '12345678-1234-1234-1234-123456789012';
    state.rpc = { data: { dodane: 1, pominiete: 0, polaczone: 0, wyniki: [{ status: 'dodana', transakcja_id: TX_ID }] }, error: null };
    state.tables.transakcje = { data: [{ id: TX_ID }], error: null };
    const res = await call({
      method: 'POST',
      route: ['transakcje'],
      body: {
        data: '2026-10-04', typ: 'Wydatek', kwota: 1, kategoria: 'Inne', osoba: 'Test',
        zrodlo: 'millennium', zrodlo_id: 'x1',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(state.rpcSchemas).toEqual([['importuj_transakcje', 'budzet']]);
    expect(state.chains.transakcje.schema).toBe('budzet');
  });

  it('upsert zobowiązań idzie do budzet.zobowiazania (nie przez widok zgodności)', async () => {
    state.tables.zobowiazania = { data: [{ id: ROW_ID }], error: null };
    await call({
      method: 'POST',
      route: ['zobowiazania'],
      body: { kontrahent: 'play', dokument: 'F/1/11/26', kwota_pelna: 10, termin: '2026-11-21' },
    });
    expect(state.chains.zobowiazania.schema).toBe('budzet');
    expect(state.chains.zobowiazania.calls.some(c => c[0] === 'upsert')).toBe(true);
  });

  it('GET /:id czyta z budzet', async () => {
    state.tables.osoby = { data: { id: ROW_ID, nazwa: 'Ania' }, error: null };
    const res = await call({ route: ['osoby', ROW_ID] });
    expect(res.statusCode).toBe(200);
    expect(state.chains.osoby.schema).toBe('budzet');
  });

  it.each(['PUT', 'PATCH'])('%s /:id zapisuje do budzet', async method => {
    state.tables.osoby = { data: { id: ROW_ID, nazwa: 'Ania' }, error: null };
    const res = await call({ method, route: ['osoby', ROW_ID], body: { nazwa: 'Ania' } });
    expect(res.statusCode).toBe(200);
    expect(state.chains.osoby.schema).toBe('budzet');
    expect(state.chains.osoby.calls.some(c => c[0] === 'update')).toBe(true);
  });

  it('DELETE /:id usuwa z budzet', async () => {
    state.tables.osoby = { data: [{ id: ROW_ID }], error: null };
    const res = await call({ method: 'DELETE', route: ['osoby', ROW_ID] });
    expect(res.statusCode).toBe(204);
    expect(state.chains.osoby.schema).toBe('budzet');
  });

  it('POST bez odcisku (zwykły insert) zapisuje do budzet', async () => {
    state.tables.osoby = { data: [{ id: ROW_ID, nazwa: 'Ania' }], error: null };
    const res = await call({ method: 'POST', route: ['osoby'], body: { nazwa: 'Ania' } });
    expect(res.statusCode).toBe(201);
    expect(state.chains.osoby.schema).toBe('budzet');
    expect(state.chains.osoby.calls.some(c => c[0] === 'insert')).toBe(true);
  });

  it('GET /me czyta households z public', async () => {
    state.tables.households = { data: { id: HOUSEHOLD_ID, name: 'Dom' }, error: null };
    const res = await call({ route: ['me'] });
    expect(res.statusCode).toBe(200);
    expect(state.chains.households.schema).toBe('public');
  });
});

// ── ROUTING Z req.url (Vercel bez req.query.route) ───────────────────────────

describe('routing z req.url, gdy Vercel nie przekazuje query.route', () => {
  it('GET /api/v1/transakcje → lista z budzet', async () => {
    state.tables.transakcje = { data: [{ id: ROW_ID }], error: null };
    const res = await call({ url: '/api/v1/transakcje?limit=5' });
    expect(res.statusCode).toBe(200);
    expect(state.chains.transakcje.schema).toBe('budzet');
  });

  it('GET /api/v1/transakcje/:id → pojedynczy rekord', async () => {
    state.tables.transakcje = { data: { id: ROW_ID }, error: null };
    const res = await call({ url: `/api/v1/transakcje/${ROW_ID}` });
    expect(res.statusCode).toBe(200);
  });

  it('GET /api/v1/me → profil', async () => {
    const res = await call({ url: '/api/v1/me' });
    expect(res.statusCode).toBe(200);
  });

  it('pusty /api/v1/ → 404 Nieznana ścieżka', async () => {
    const res = await call({ url: '/api/v1/' });
    expect(res.statusCode).toBe(404);
    expect(res.body.error).toBe('Nieznana ścieżka');
  });

  it('za dużo segmentów → 404', async () => {
    const res = await call({ url: `/api/v1/transakcje/${ROW_ID}/extra` });
    expect(res.statusCode).toBe(404);
  });

  it('niepoprawne kodowanie → 404, bez wyjątku', async () => {
    const res = await call({ url: '/api/v1/%E0%A4%A' });
    expect(res.statusCode).toBe(404);
  });

  it('segmenty są dekodowane (transakcj%65 → transakcje)', async () => {
    state.tables.transakcje = { data: [], error: null };
    const res = await call({ url: '/api/v1/transakcj%65' });
    expect(res.statusCode).toBe(200);
  });

  it('query.route ma pierwszeństwo przed url', async () => {
    state.tables.osoby = { data: [], error: null };
    const req = mockReq({ route: ['osoby'] });
    req.url = '/api/v1/nieistnieje';
    const res = mockRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(state.chains.osoby.schema).toBe('budzet');
  });

  it('klucze prototypu nie są zasobami → 404', async () => {
    for (const name of ['constructor', 'toString', '__proto__']) {
      const res = await call({ url: `/api/v1/${name}` });
      expect(res.statusCode).toBe(404);
    }
  });
});
