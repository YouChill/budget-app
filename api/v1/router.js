/**
 * Vercel Serverless Function — REST API /api/v1/*
 *
 * Pełny CRUD dla zasobów gospodarstwa domowego:
 *   GET    /api/v1/me                       — profil + gospodarstwo zalogowanego użytkownika
 *   GET    /api/v1/transakcje              — lista (filtry: rok, miesiac, od, do, typ, kategoria, osoba + paginacja)
 *   POST   /api/v1/transakcje              — utworzenie (obiekt lub tablica ≤ 500)
 *   GET    /api/v1/transakcje/:id          — pojedynczy rekord
 *   PUT    /api/v1/transakcje/:id          — pełna aktualizacja
 *   PATCH  /api/v1/transakcje/:id          — częściowa aktualizacja
 *   DELETE /api/v1/transakcje/:id          — usunięcie
 *   (analogicznie: /kategorie, /osoby, /budzety, /zobowiazania)
 *
 * Idempotentny import (migracja 014):
 *   POST /transakcje z polami zrodlo + zrodlo_id zapisuje dowód operacji przez
 *   RPC importuj_transakcje. Ponowne wysłanie tego samego zrodlo_id nie tworzy
 *   duplikatu — odpowiedź 200 z `skipped` zamiast 201.
 *   POST /zobowiazania to upsert po (kontrahent, dokument) — radar Gmail może
 *   wysyłać tę samą fakturę wielokrotnie.
 *
 * HMAC rachunków (#130):
 *   POST /api/v1/rachunki/hmac { rachunki: string[] } → { hmac: (string|null)[] }
 *   — klucz RACHUNEK_HMAC_KEY wyłącznie po stronie serwera (api/_lib/hmac.js).
 *
 * Bezpieczeństwo:
 *   - Każde żądanie wymaga JWT sesji Supabase (Authorization: Bearer …).
 *   - Zapytania wykonuje klient z tokenem UŻYTKOWNIKA (klucz anon, nigdy
 *     service role) — polityki RLS z migracji 003/008 stanowią niezależną
 *     drugą warstwę izolacji gospodarstw.
 *   - household_id pochodzi wyłącznie z profilu użytkownika (serwer);
 *     wartości z body/query są ignorowane, a każde zapytanie jawnie
 *     filtruje po household_id (pierwsza warstwa izolacji).
 *   - Walidacja payloadów z białą listą pól (ochrona przed mass assignment).
 *   - Rekord spoza gospodarstwa i rekord nieistniejący dają identyczne 404
 *     (brak wycieku informacji o cudzych danych).
 */
import { createAuthContext } from '../_lib/auth.js';
import { pozycjaZRekordu } from '../../src/lib/importPozycje.js';
import { ApiError, badRequest, notFound, fromDbError, sendError } from '../_lib/errors.js';
import { kluczHmac, hmacRachunku } from '../_lib/hmac.js';
import {
  isUuid,
  validateTransakcja,
  validateTransakcjaZDowodem,
  validateZobowiazanie,
  validateKategoria,
  validateOsoba,
  validateBudzet,
  validateRachunki,
  TYPY,
  ZAKRESY,
  STATUSY_ZOBOWIAZAN,
} from '../_lib/validate.js';

const MAX_BATCH = 500;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

// ── Pomocnicze ──────────────────────────────────────────────────────────────

const API_PREFIX = '/api/v1/';

/**
 * Segmenty ścieżki po /api/v1/. Poza Next.js Vercel nie obsługuje plików
 * catch-all `[...x].js` dla wielu segmentów (np. /api/v1/zobowiazania/<id>
 * dawało NOT_FOUND platformy), dlatego vercel.json przepisuje /api/v1/:path*
 * na tę funkcję z `?__route=<ścieżka>`. Gdy `route` nie przyjdzie (np. wywołanie
 * wprost), ścieżkę bierzemy z `req.url`.
 */
function getSegments(req) {
  // __route ustawia rewrite z vercel.json (nazwa nie koliduje z parametrami
  // klienta); route — dawny parametr catch-all, zostaje dla zgodności testów.
  // Tablica (parametr powtórzony w żądaniu) jest ignorowana — liczy się napis.
  const route = req.query?.__route ?? req.query?.route;
  if (typeof route === 'string' && route !== '') return route.split('/').filter(Boolean);
  if (Array.isArray(route) && route.length > 0 && route.every(r => typeof r === 'string') && req.query?.__route === undefined) {
    return route;
  }

  const url = typeof req.url === 'string' ? req.url : '';
  const pathname = url.split('?')[0].split('#')[0];
  if (!pathname.startsWith(API_PREFIX)) return [];
  try {
    return pathname
      .slice(API_PREFIX.length)
      .split('/')
      .filter(Boolean)
      .map(decodeURIComponent);
  } catch {
    return []; // niepoprawne kodowanie procentowe → „Nieznana ścieżka”
  }
}

function parsePagination(query) {
  const limit = Math.min(
    Math.max(parseInt(query.limit ?? DEFAULT_LIMIT, 10) || DEFAULT_LIMIT, 1),
    MAX_LIMIT
  );
  const offset = Math.max(parseInt(query.offset ?? 0, 10) || 0, 0);
  return { limit, offset };
}

function parseIntParam(value, min, max, name) {
  if (value === undefined) return undefined;
  const num = parseInt(value, 10);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw badRequest(`Parametr "${name}" musi być liczbą całkowitą z zakresu ${min}–${max}`);
  }
  return num;
}

function parseDateParam(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
    throw badRequest(`Parametr "${name}" musi mieć format YYYY-MM-DD`);
  }
  return String(value);
}

function requireUuid(id) {
  if (!isUuid(id)) throw badRequest('Parametr ":id" musi być poprawnym UUID');
  return id;
}

function assertMethod(req, allowed, res) {
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.join(', '));
    throw new ApiError(405, 'Method not allowed');
  }
}

function assertValid({ values, errors }) {
  if (errors.length > 0) throw badRequest('Nieprawidłowe dane wejściowe', errors);
  if (Object.keys(values).length === 0) throw badRequest('Brak pól do zapisania');
  return values;
}

// ── Generyczny CRUD (wspólny dla wszystkich tabel) ──────────────────────────

/**
 * Konfiguracja zasobu:
 *   table    — nazwa tabeli w Supabase
 *   columns  — kolumny zwracane klientowi
 *   validate — walidator payloadu (validate.js)
 *   filters  — (query, builder) → builder; filtry listy specyficzne dla zasobu
 *   order    — [[kolumna, opts], …]
 */
const RESOURCES = {
  transakcje: {
    table: 'transakcje',
    columns: 'id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz, kwota_pelna, udzial',
    validate: validateTransakcja,
    create: createTransakcje,
    order: [['data', { ascending: false }], ['id', { ascending: false }]],
    filters(query, builder) {
      const rok = parseIntParam(query.rok, 1970, 2100, 'rok');
      const miesiac = parseIntParam(query.miesiac, 1, 12, 'miesiac');
      if (miesiac !== undefined && rok === undefined) {
        throw badRequest('Parametr "miesiac" wymaga podania "rok"');
      }
      if (rok !== undefined) {
        if (miesiac !== undefined) {
          const start = `${rok}-${String(miesiac).padStart(2, '0')}-01`;
          const end = miesiac === 12
            ? `${rok + 1}-01-01`
            : `${rok}-${String(miesiac + 1).padStart(2, '0')}-01`;
          builder = builder.gte('data', start).lt('data', end);
        } else {
          builder = builder.gte('data', `${rok}-01-01`).lt('data', `${rok + 1}-01-01`);
        }
      }
      const od = parseDateParam(query.od, 'od');
      const doDate = parseDateParam(query.do, 'do');
      if (od) builder = builder.gte('data', od);
      if (doDate) builder = builder.lte('data', doDate);
      if (query.typ !== undefined) {
        if (!TYPY.includes(query.typ)) throw badRequest(`Parametr "typ" musi być jednym z: ${TYPY.join(', ')}`);
        builder = builder.eq('typ', query.typ);
      }
      if (query.kategoria !== undefined) builder = builder.eq('kategoria', String(query.kategoria));
      if (query.osoba !== undefined) builder = builder.eq('osoba', String(query.osoba));
      return builder;
    },
  },
  kategorie: {
    table: 'kategorie',
    columns: 'id, typ, kategoria, podkategoria',
    validate: validateKategoria,
    order: [['typ', {}], ['kategoria', {}], ['podkategoria', {}]],
    filters(query, builder) {
      if (query.typ !== undefined) {
        if (!TYPY.includes(query.typ)) throw badRequest(`Parametr "typ" musi być jednym z: ${TYPY.join(', ')}`);
        builder = builder.eq('typ', query.typ);
      }
      return builder;
    },
  },
  osoby: {
    table: 'osoby',
    columns: 'id, nazwa',
    validate: validateOsoba,
    order: [['nazwa', {}]],
    filters: (query, builder) => builder,
  },
  zobowiazania: {
    table: 'zobowiazania',
    columns: 'id, kontrahent, dokument, kwota_pelna, data_wystawienia, termin, sposob, kategoria, podkategoria, udzial, status, transakcja_id, gmail_thread, created_at, updated_at',
    validate: validateZobowiazanie,
    create: upsertZobowiazania,
    order: [['termin', { ascending: false, nullsFirst: false }], ['id', { ascending: false }]],
    filters(query, builder) {
      if (query.status !== undefined) {
        if (!STATUSY_ZOBOWIAZAN.includes(query.status)) {
          throw badRequest(`Parametr "status" musi być jednym z: ${STATUSY_ZOBOWIAZAN.join(', ')}`);
        }
        builder = builder.eq('status', query.status);
      }
      if (query.kontrahent !== undefined) builder = builder.eq('kontrahent', String(query.kontrahent).toLowerCase());
      const od = parseDateParam(query.od, 'od');
      const doDate = parseDateParam(query.do, 'do');
      if (od) builder = builder.gte('termin', od);
      if (doDate) builder = builder.lte('termin', doDate);
      return builder;
    },
  },
  budzety: {
    table: 'budzety',
    columns: 'id, kategoria, limit_kwota, miesiac, rok, osoba, zakres, notatki',
    validate: validateBudzet,
    order: [['rok', { ascending: false }], ['kategoria', {}], ['miesiac', {}]],
    filters(query, builder) {
      const rok = parseIntParam(query.rok, 1970, 2100, 'rok');
      const miesiac = parseIntParam(query.miesiac, 1, 12, 'miesiac');
      if (rok !== undefined) builder = builder.eq('rok', rok);
      if (miesiac !== undefined) builder = builder.eq('miesiac', miesiac);
      if (query.zakres !== undefined) {
        if (!ZAKRESY.includes(query.zakres)) throw badRequest(`Parametr "zakres" musi być jednym z: ${ZAKRESY.join(', ')}`);
        builder = builder.eq('zakres', query.zakres);
      }
      if (query.kategoria !== undefined) builder = builder.eq('kategoria', String(query.kategoria));
      return builder;
    },
  },
};

async function listRecords(ctx, resource, req, res) {
  const { limit, offset } = parsePagination(req.query);

  let builder = ctx.budzet
    .from(resource.table)
    .select(resource.columns, { count: 'exact' })
    .eq('household_id', ctx.householdId);

  builder = resource.filters(req.query, builder);
  for (const [column, opts] of resource.order) {
    builder = builder.order(column, opts);
  }

  const { data, error, count } = await builder.range(offset, offset + limit - 1);
  if (error) throw fromDbError(error);

  return res.status(200).json({ items: data, total: count, limit, offset });
}

async function getRecord(ctx, resource, id, res) {
  const { data, error } = await ctx.budzet
    .from(resource.table)
    .select(resource.columns)
    .eq('household_id', ctx.householdId)
    .eq('id', requireUuid(id))
    .maybeSingle();

  if (error) throw fromDbError(error);
  if (!data) throw notFound();
  return res.status(200).json(data);
}

function readBatch(req) {
  const body = req.body;
  const isBatch = Array.isArray(body);
  const inputs = isBatch ? body : [body];

  if (inputs.length === 0) throw badRequest('Tablica rekordów nie może być pusta');
  if (inputs.length > MAX_BATCH) {
    throw new ApiError(413, `Zbyt wiele rekordów — maksymalnie ${MAX_BATCH} na żądanie`);
  }
  return { isBatch, inputs };
}

async function createRecords(ctx, resource, req, res) {
  const { isBatch, inputs } = readBatch(req);

  const rows = inputs.map((input, i) => {
    const { values, errors } = resource.validate(input);
    if (errors.length > 0) {
      throw badRequest(
        isBatch ? `Nieprawidłowe dane wejściowe (rekord ${i})` : 'Nieprawidłowe dane wejściowe',
        errors
      );
    }
    // household_id nadawany WYŁĄCZNIE po stronie serwera
    return { ...values, household_id: ctx.householdId };
  });

  const { data, error } = await ctx.budzet
    .from(resource.table)
    .insert(rows)
    .select(resource.columns);

  if (error) throw fromDbError(error);
  return res.status(201).json(isBatch ? { items: data, count: data.length } : data[0]);
}

/**
 * POST /transakcje. Bez zrodlo_id — zwykły INSERT (jak dotąd). Gdy choć jeden
 * rekord ma zrodlo_id, całe żądanie idzie przez RPC importuj_transakcje
 * (jedna transakcja bazy, RLS, household z profilu): dowód z tym samym
 * (zrodlo, zrodlo_id) zapisany wcześniej → rekord pominięty, bez błędu.
 */
async function createTransakcje(ctx, resource, req, res) {
  const { isBatch, inputs } = readBatch(req);

  const parsed = inputs.map((input, i) => {
    const { values, dowod, errors } = validateTransakcjaZDowodem(input);
    if (errors.length > 0) {
      throw badRequest(
        isBatch ? `Nieprawidłowe dane wejściowe (rekord ${i})` : 'Nieprawidłowe dane wejściowe',
        errors
      );
    }
    return { values, dowod };
  });

  if (!parsed.some(p => p.dowod)) return createRecords(ctx, resource, req, res);

  const pozycje = parsed.map(({ values, dowod }) => pozycjaZRekordu({ ...values, ...(dowod ?? {}) }));
  const { data: raport, error } = await ctx.budzet.rpc('importuj_transakcje', { p: { pozycje } });
  if (error) throw fromDbError(error);

  const ids = raport.wyniki.filter(w => w.status === 'dodana').map(w => w.transakcja_id);
  let created = [];
  if (ids.length > 0) {
    const { data, error: selError } = await ctx.budzet
      .from(resource.table)
      .select(resource.columns)
      .eq('household_id', ctx.householdId)
      .in('id', ids);
    if (selError) throw fromDbError(selError);
    // Kolejność odpowiedzi = kolejność wejścia
    const byId = new Map(data.map(r => [r.id, r]));
    created = ids.map(id => byId.get(id)).filter(Boolean);
  }

  const status = raport.dodane > 0 ? 201 : 200;
  if (!isBatch) {
    const [wynik] = raport.wyniki;
    if (wynik.status === 'pominieta') {
      return res.status(200).json({ skipped: true, id: wynik.transakcja_id });
    }
    // Wydatek z tej faktury już był i czekał na bank: dowód dołączył się do niego (#300).
    if (wynik.status === 'dolaczona') {
      return res.status(200).json({ dolaczona: true, id: wynik.transakcja_id });
    }
    return res.status(status).json(created[0]);
  }
  return res.status(status).json({
    items: created,
    count: created.length,
    skipped: raport.pominiete,
    polaczone: raport.polaczone,
    dolaczone: raport.dolaczone ?? 0,
  });
}

const ZOBOWIAZANIA_ON_CONFLICT = 'household_id,kontrahent,dokument';
const kluczZobowiazania = r => `${r.kontrahent}\u0000${r.dokument}`;

/**
 * POST /zobowiazania — upsert po (household_id, kontrahent, dokument).
 *
 * Pola nieprzysłane w danym rekordzie NIE są nadpisywane (#179): ponowne
 * wysłanie faktury nie cofa statusu „oplacone" na „otwarte" ani nie zeruje
 * kategorii / terminu / kwoty.
 *
 * Dlaczego grupy: postgrest-js wysyła jako `columns` SUMĘ kluczy wszystkich
 * rekordów żądania, a PostgREST (missing=default + merge-duplicates) w ON
 * CONFLICT DO UPDATE ustawia każdą kolumnę z `columns` — brakująca w rekordzie
 * dostaje DEFAULT albo NULL. Dlatego paczka jest dzielona na grupy rekordów
 * o IDENTYCZNYM zestawie kluczy i każda grupa to osobny upsert. Jednorodna
 * paczka (i pojedynczy rekord) = jedna grupa = jedno wywołanie, jak dotąd.
 *
 * Atomowość: każda grupa to osobna transakcja bazy. Cała walidacja (pola,
 * duplikaty klucza w paczce) odbywa się PRZED pierwszym zapisem; jeśli mimo to
 * zapis grupy k>1 się nie powiedzie (awaria PostgREST, wygasły token), błąd
 * zawiera w `details` indeksy rekordów już zapisanych i niezapisanych.
 * Upsert jest idempotentny — ponowne wysłanie całej paczki jest bezpieczne.
 */
async function upsertZobowiazania(ctx, resource, req, res) {
  const { isBatch, inputs } = readBatch(req);

  const rows = inputs.map((input, i) => {
    const { values, errors } = resource.validate(input);
    if (errors.length > 0) {
      throw badRequest(
        isBatch ? `Nieprawidłowe dane wejściowe (rekord ${i})` : 'Nieprawidłowe dane wejściowe',
        errors
      );
    }
    return { ...values, household_id: ctx.householdId };
  });

  // Duplikat klucza w jednej paczce: w jednym upsercie Postgres odrzuca go
  // (21000), ale rozbity na grupy przeszedłby po cichu (druga grupa nadpisałaby
  // pierwszą). Odrzucamy przed jakimkolwiek zapisem.
  const pierwszy = new Map();
  const duplikaty = [];
  rows.forEach((row, i) => {
    const k = kluczZobowiazania(row);
    if (pierwszy.has(k)) {
      duplikaty.push(`Rekord ${i} powtarza (kontrahent, dokument) rekordu ${pierwszy.get(k)}: ${row.kontrahent} / ${row.dokument}`);
    } else {
      pierwszy.set(k, i);
    }
  });
  if (duplikaty.length > 0) {
    throw badRequest('Paczka zawiera powtórzony klucz (kontrahent, dokument)', duplikaty);
  }

  // Grupy o identycznym zestawie kluczy, w kolejności pierwszego wystąpienia
  const grupy = new Map();
  rows.forEach((row, i) => {
    // Kolejność kluczy wynika ze schematu walidatora (stała); sort to tylko
    // zabezpieczenie, gdyby walidator kiedyś budował obiekt inaczej.
    const sygnatura = Object.keys(row).sort().join(',');
    if (!grupy.has(sygnatura)) grupy.set(sygnatura, { rows: [], indeksy: [] });
    const g = grupy.get(sygnatura);
    g.rows.push(row);
    g.indeksy.push(i);
  });

  const items = new Array(rows.length);
  const zapisane = [];
  for (const g of grupy.values()) {
    const { data, error } = await ctx.budzet
      .from(resource.table)
      .upsert(g.rows, { onConflict: ZOBOWIAZANIA_ON_CONFLICT, defaultToNull: false })
      .select(resource.columns);

    if (error) {
      const apiErr = fromDbError(error);
      if (zapisane.length > 0) {
        const zapisaneSet = new Set(zapisane);
        apiErr.details = {
          czesciowy_zapis: true,
          zapisane: [...zapisane].sort((a, b) => a - b),
          niezapisane: rows.map((_, i) => i).filter(i => !zapisaneSet.has(i)),
        };
      }
      throw apiErr;
    }

    // Odpowiedź w kolejności wejścia: mapowanie wyłącznie po kluczu. Brak
    // wiersza o tym kluczu → null (bez zgadywania po pozycji) + ostrzeżenie.
    const zwrocone = new Map((data ?? []).map(r => [kluczZobowiazania(r), r]));
    for (const idx of g.indeksy) {
      const wiersz = zwrocone.get(kluczZobowiazania(rows[idx]));
      if (!wiersz) console.warn(`[api/v1] upsert zobowiązań: brak zwróconego wiersza dla rekordu ${idx}`);
      items[idx] = wiersz ?? null;
    }
    zapisane.push(...g.indeksy);
  }

  return res.status(200).json(isBatch ? { items, count: items.length } : items[0]);
}

async function updateRecord(ctx, resource, id, req, res) {
  const partial = req.method === 'PATCH';
  const values = assertValid(resource.validate(req.body, { partial }));

  const { data, error } = await ctx.budzet
    .from(resource.table)
    .update(values)
    .eq('household_id', ctx.householdId)
    .eq('id', requireUuid(id))
    .select(resource.columns)
    .maybeSingle();

  if (error) throw fromDbError(error);
  if (!data) throw notFound();
  return res.status(200).json(data);
}

async function deleteRecord(ctx, resource, id, res) {
  const { data, error } = await ctx.budzet
    .from(resource.table)
    .delete()
    .eq('household_id', ctx.householdId)
    .eq('id', requireUuid(id))
    .select('id');

  if (error) throw fromDbError(error);
  if (!data || data.length === 0) throw notFound();
  return res.status(204).end();
}

async function handleResource(ctx, resource, segments, req, res) {
  const id = segments[1];
  if (segments.length > 2) throw notFound('Nieznana ścieżka');

  if (id === undefined) {
    assertMethod(req, ['GET', 'POST'], res);
    if (req.method === 'GET') return listRecords(ctx, resource, req, res);
    return (resource.create ?? createRecords)(ctx, resource, req, res);
  }

  assertMethod(req, ['GET', 'PUT', 'PATCH', 'DELETE'], res);
  switch (req.method) {
    case 'GET':
      return getRecord(ctx, resource, id, res);
    case 'PUT':
    case 'PATCH':
      return updateRecord(ctx, resource, id, req, res);
    case 'DELETE':
      return deleteRecord(ctx, resource, id, res);
  }
}

async function handleMe(ctx, segments, req, res) {
  if (segments.length > 1) throw notFound('Nieznana ścieżka');
  assertMethod(req, ['GET'], res);

  const { data: household, error } = await ctx.supabase
    .from('households')
    .select('id, name')
    .eq('id', ctx.householdId)
    .maybeSingle();
  if (error) throw fromDbError(error);

  return res.status(200).json({
    user: { id: ctx.user.id, email: ctx.user.email },
    profile: { display_name: ctx.profile.display_name },
    household: household ?? { id: ctx.householdId, name: null },
  });
}

/**
 * POST /rachunki/hmac — HMAC rachunków kontrahentów w kolejności wejścia,
 * null dla rachunku krótszego niż 26 cyfr. Ani rachunki, ani wyniki nie
 * trafiają do logów (sendError loguje tylko błąd, nie body żądania).
 */
function handleRachunki(ctx, segments, req, res) {
  if (segments.length !== 2 || segments[1] !== 'hmac') throw notFound('Nieznana ścieżka');
  assertMethod(req, ['POST'], res);
  const klucz = kluczHmac();
  const { values, errors } = validateRachunki(req.body);
  if (errors.length > 0) throw badRequest('Nieprawidłowe dane wejściowe', errors);
  return res.status(200).json({ hmac: values.map(r => hmacRachunku(klucz, ctx.householdId, r)) });
}

// ── Handler ─────────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  // Odpowiedzi zawierają dane finansowe — zakaz cache'owania po drodze.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    const segments = getSegments(req);
    if (segments.length === 0) throw notFound('Nieznana ścieżka');

    // Uwierzytelnienie PRZED routingiem — żaden endpoint nie jest publiczny.
    const ctx = await createAuthContext(req);

    const [resourceName] = segments;
    if (resourceName === 'me') {
      return await handleMe(ctx, segments, req, res);
    }
    if (resourceName === 'rachunki') {
      return handleRachunki(ctx, segments, req, res);
    }

    // hasOwn: bez kluczy z prototypu (/api/v1/constructor → 404, nie 500)
    const resource = Object.hasOwn(RESOURCES, resourceName) ? RESOURCES[resourceName] : undefined;
    if (!resource) throw notFound('Nieznany zasób');

    return await handleResource(ctx, resource, segments, req, res);
  } catch (err) {
    return sendError(res, err);
  }
}
