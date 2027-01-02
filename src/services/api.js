import { supabase, db } from '../lib/supabase';
import { DEFAULT_KATEGORIE } from '../data/defaultKategorie';
import { pozycjaZRekordu, brakMigracji014, brakMigracji } from '../lib/importPozycje';
import { fetchAll } from '../lib/fetchAll';
import { biezacyUzytkownik, sprawdzAutora } from '../lib/wlasciciel';
import { bladBezTokenu, czyBezTokenu } from '../lib/odswiezanieTokenu';
import { LIMIT_HMAC_MS, fetchZLimitem } from '../lib/limitCzasu';
import { kanonicznyRachunek } from '../lib/odciski';
import { polaZapisu } from '../lib/zmianyTransakcji';
import { pobranaOd } from '../lib/chwilaPytania';
import { jakoZapis } from '../lib/niezapisane';
import * as pamiecRoku from '../lib/pamiecRoku';

// ═══════════════════════════════════════════
// PROFILE & HOUSEHOLD FUNCTIONS
// ═══════════════════════════════════════════

// Profil (household_id) nie zmienia się w trakcie sesji — od migracji 015
// użytkownik nie może go zmienić — więc pobieramy go raz na użytkownika
// zamiast 2 round-tripów (auth + profiles) przed każdym zapytaniem.
// Cache trzyma obietnicę, więc równoległe wywołania (getAllData) dzielą jedno
// zapytanie. Klucz: id użytkownika z lokalnej sesji — po przelogowaniu na
// inne konto profil pobiera się od nowa.
let profileCache = { userId: null, promise: null };

export function clearProfileCache() {
  profileCache = { userId: null, promise: null };
}

// Bez ważnego tokenu (#258, #271) getSession() czeka na serwer bez limitu.
function wymagajTokenu() {
  if (czyBezTokenu()) throw bladBezTokenu();
}

async function fetchProfile(userId) {
  const { data: profile, error: profileError, status } = await supabase
    .from('profiles')
    .select('id, email, display_name, household_id')
    .eq('id', userId)
    .single();

  if (profileError) handleAuthError(profileError, status);

  if (!profile.household_id) {
    throw new Error('Profil użytkownika nie ma przypisanego gospodarstwa (household)');
  }

  return profile;
}

/**
 * Pobiera profil zalogowanego użytkownika wraz z household_id.
 *
 * Tworzenie profilu (i przypisanie household) należy wyłącznie do triggera
 * `handle_new_user` po stronie bazy (migracje 006/007) — klient nigdy nie
 * zgaduje household_id, żeby nie dało się przypadkiem trafić do cudzego
 * gospodarstwa przy regresji RLS.
 *
 * Sesja z getSession() jest lokalna (bez żądania do Auth); ważność tokenu
 * i tak weryfikuje PostgREST przy każdym zapytaniu (RLS).
 */
export async function getUserProfile() {
  wymagajTokenu();
  const { data, error: authError } = await supabase.auth.getSession();
  const user = data?.session?.user;

  if (authError || !user) {
    clearProfileCache();
    throw Object.assign(new Error('Użytkownik nie zalogowany'), { brakSesji: true });
  }

  if (profileCache.userId === user.id && profileCache.promise) {
    return profileCache.promise;
  }

  const promise = fetchProfile(user.id);
  profileCache = { userId: user.id, promise };
  // Błąd (np. chwilowo brak sieci) nie może zostać zapamiętany na całą sesję.
  promise.catch(() => {
    if (profileCache.promise === promise) clearProfileCache();
  });
  return promise;
}

/**
 * Pobiera household_id zalogowanego użytkownika z jego profilu.
 *
 * Autorem operacji jest zalogowany w chwili wywołania (domyślna wartość liczy
 * się przed pierwszym `await`), a w kolejce offline — właściciel wpisu. Jeśli
 * w trakcie zmieniło się konto, rzuca zamiast oddać cudze gospodarstwo.
 */
export async function getHouseholdId(autor = biezacyUzytkownik()) {
  const profile = await getUserProfile();
  sprawdzAutora(autor, profile.id);
  return profile.household_id;
}

/**
 * To samo dla RPC, w których gospodarstwo wyznacza baza z tokenu. Zwraca token
 * sprawdzonej sesji — supabase-js sam zapytałby o sesję jeszcze raz i mógłby
 * dostać już inną.
 */
export async function potwierdzAutora(autor) {
  if (autor === undefined) return null;
  wymagajTokenu();
  const { data } = await supabase.auth.getSession();
  sprawdzAutora(autor, data?.session?.user?.id);
  return data.session.access_token;
}

const zTokenem = (zapytanie, token) =>
  (token ? zapytanie.setHeader('Authorization', `Bearer ${token}`) : zapytanie);

/**
 * Wykrywa błędy wygasłej/nieważnej sesji. PostgREST zwraca obiekt błędu bez
 * pola `.status`, więc poza HTTP 401/403 sprawdzamy też kod JWT (PGRST301)
 * oraz komunikat — inaczej automatyczne wylogowanie nigdy by się nie wyzwoliło.
 */
function isSessionError(error) {
  if (!error) return false;
  if (error.status === 401 || error.status === 403) return true;
  if (error.code === 'PGRST301') return true; // JWT expired / invalid
  const msg = (error.message || '').toLowerCase();
  return msg.includes('jwt expired') || msg.includes('invalid token') || msg.includes('token is expired');
}

/**
 * Obsługuje błędy autoryzacji — powiadamia AuthContext o wygaśnięciu sesji.
 * Status odpowiedzi (0 = brak połączenia) trafia do `httpStatus` dla kolejki
 * offline. Nie do `status`: po nim isSessionError wylogowałoby przy każdym 403.
 */
export function handleAuthError(error, httpStatus) {
  if (httpStatus !== undefined) error.httpStatus = httpStatus;
  if (isSessionError(error)) {
    // Notify AuthContext to handle logout with session-expired reason
    window.dispatchEvent(new CustomEvent('auth:session-expired'));
    error.brakSesji = true;
  }
  throw error;
}

// ═══════════════════════════════════════════
// TRANSAKCJE
// ═══════════════════════════════════════════

export async function getTransakcje(miesiac, rok) {
  const householdId = await getHouseholdId();
  const startDate = `${rok}-${String(miesiac).padStart(2, '0')}-01`;
  const endDate = miesiac === 12
    ? `${rok + 1}-01-01`
    : `${rok}-${String(miesiac + 1).padStart(2, '0')}-01`;

  const { data, error } = await fetchAll(() => db.budzet
    .from('transakcje')
    .select('id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz', { count: 'exact' })
    .eq('household_id', householdId)
    .gte('data', startDate)
    .lt('data', endDate)
    .order('data', { ascending: false })
    .order('id', { ascending: false }));

  if (error) {
    handleAuthError(error);
  }
  return data;
}

/** Obecna treść transakcji w bazie; null, gdy już jej nie ma. */
export async function getTransakcja(id) {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('transakcje')
    .select('id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz')
    .eq('id', id)
    .eq('household_id', householdId)
    .maybeSingle();

  if (error) handleAuthError(error);
  return data;
}

/**
 * Dodaje transakcję. `transakcja.id` (UUID nadany przez klienta) czyni zapis
 * idempotentnym: kolejka offline ponawia operację, gdy odpowiedź zginęła po
 * udanym INSERT — konflikt klucza głównego oznacza wtedy „już zapisane",
 * a nie duplikat.
 */
export async function addTransakcja(transakcja, autor) {
  const householdId = await getHouseholdId(autor);
  const { data, error, status } = await db.budzet
    .from('transakcje')
    .insert({
      ...(transakcja.id ? { id: transakcja.id } : {}),
      household_id: householdId,
      data: transakcja.data,
      typ: transakcja.typ,
      kwota: Math.abs(transakcja.kwota),
      kategoria: transakcja.kategoria,
      podkategoria: transakcja.podkategoria || null,
      osoba: transakcja.osoba,
      komentarz: transakcja.komentarz || null,
    })
    .select('id')
    .single();

  pamiecRoku.uniewaznij(); // także po błędzie: mogła zginąć sama odpowiedź
  if (error) {
    if (error.code === '23505' && transakcja.id) {
      return { success: true, id: transakcja.id, duplicate: true };
    }
    handleAuthError(error, status);
  }
  return { success: true, id: data.id };
}

/**
 * Zmienia transakcję: tylko pola z `transakcja.zmienione`, a bez tej listy
 * wszystkie (#255, zmianyTransakcji.js). Edycja bez zmian też zwraca wiersz, więc
 * brak wiersza znaczy, że transakcji nie ma już w budżecie (#247): rzuca
 * `brakTransakcji`.
 */
export async function updateTransakcja(id, transakcja, autor) {
  const householdId = await getHouseholdId(autor);
  const rekord = {
    data: transakcja.data,
    typ: transakcja.typ,
    kwota: Math.abs(transakcja.kwota),
    kategoria: transakcja.kategoria,
    podkategoria: transakcja.podkategoria || null,
    osoba: transakcja.osoba,
    komentarz: transakcja.komentarz || null,
  };
  const { data, error, status } = await db.budzet
    .from('transakcje')
    .update(Object.fromEntries(polaZapisu(transakcja).map(pole => [pole, rekord[pole]])))
    .eq('id', id)
    .eq('household_id', householdId)
    .select('id');

  pamiecRoku.uniewaznij(); // także po błędzie: mogła zginąć sama odpowiedź
  if (error) {
    handleAuthError(error, status);
  }
  if (data.length === 0) throw Object.assign(new Error('Transakcji nie ma już w budżecie'), { brakTransakcji: true });
  return { success: true };
}

export async function deleteTransakcja(id, autor) {
  const householdId = await getHouseholdId(autor);
  const { error, status } = await db.budzet
    .from('transakcje')
    .delete()
    .eq('id', id)
    .eq('household_id', householdId);

  pamiecRoku.uniewaznij(); // także po błędzie: mogła zginąć sama odpowiedź
  if (error) {
    handleAuthError(error, status);
  }
  return { success: true };
}

export const addTransakcjeBatch = jakoZapis(async (transakcje) => {
  const householdId = await getHouseholdId();
  const records = transakcje.map(t => {
    const rawKwota = typeof t.kwota === 'number' ? t.kwota : parseFloat(t.kwota);
    const kwota = isNaN(rawKwota) ? 0 : rawKwota;
    return {
      household_id: householdId,
      data: t.data,
      typ: t.typ || (kwota < 0 ? 'Wydatek' : 'Przychód'),
      kwota: Math.abs(kwota),
      kategoria: t.kategoria,
      podkategoria: t.podkategoria || null,
      osoba: t.osoba || null,
      komentarz: t.komentarz || t.opis || null,
    };
  });

  const { data, error } = await db.budzet
    .from('transakcje')
    .insert(records)
    .select('id');

  pamiecRoku.uniewaznij(); // także po błędzie: mogła zginąć sama odpowiedź
  if (error) {
    handleAuthError(error);
  }
  return { success: true, count: data.length, ids: data.map(d => d.id) };
});

// ═══════════════════════════════════════════
// IMPORT Z ODCISKAMI (migracja 014)
// ═══════════════════════════════════════════

// RPC przyjmuje do 2000 pozycji; odciski wysyłamy partiami, bo każdy to 64 znaki.
const IMPORT_CHUNK = 1000;
const ODCISKI_CHUNK = 500;

/**
 * Zapis importu przez RPC importuj_transakcje: dowody ON CONFLICT DO NOTHING,
 * transakcje tylko dla nowych dowodów, zamknięcie dopasowanych zobowiązań.
 * Rekordy w formacie pozycjaZRekordu() (src/lib/importPozycje.js).
 *
 * Zwraca { success, dodane, pominiete, polaczone, dolaczone, do_weryfikacji, wyniki }.
 * Błąd z kodem brakującej funkcji/tabeli ma ustawione `brakMigracji = true`.
 */
export const importujTransakcje = jakoZapis(async (rekordy, autor = biezacyUzytkownik()) => {
  const suma = { dodane: 0, pominiete: 0, polaczone: 0, dolaczone: 0, do_weryfikacji: 0, wyniki: [] };
  for (let i = 0; i < rekordy.length; i += IMPORT_CHUNK) {
    const pozycje = rekordy.slice(i, i + IMPORT_CHUNK).map(pozycjaZRekordu);
    const token = await potwierdzAutora(autor);
    const { data, error } = await zTokenem(db.budzet.rpc('importuj_transakcje', { p: { pozycje } }), token);
    pamiecRoku.uniewaznij(); // po każdej partii, także po błędzie
    if (error) {
      if (brakMigracji014(error)) {
        const err = new Error('Baza nie ma jeszcze migracji 014 (odciski importu)');
        err.brakMigracji = true;
        throw err;
      }
      handleAuthError(error);
    }
    for (const k of ['dodane', 'pominiete', 'polaczone', 'dolaczone', 'do_weryfikacji']) suma[k] += data[k] || 0;
    suma.wyniki.push(...(data.wyniki || []));
  }
  return { success: true, ...suma };
});

/**
 * Które odciski danego źródła są już w bazie.
 * Zwraca Map<zrodlo_id, transakcja_id | null> (null = transakcję usunięto).
 */
export async function sprawdzOdciski(zrodlo, ids) {
  const wynik = new Map();
  const unikalne = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unikalne.length; i += ODCISKI_CHUNK) {
    const { data, error } = await db.budzet.rpc('istniejace_odciski', {
      p_zrodlo: zrodlo,
      p_ids: unikalne.slice(i, i + ODCISKI_CHUNK),
    });
    if (error) {
      if (brakMigracji014(error)) return null;
      handleAuthError(error);
    }
    for (const row of data) wynik.set(row.zrodlo_id, row.transakcja_id);
  }
  return wynik;
}

const ZOBOWIAZANIE = 'id, kontrahent, dokument, kwota_pelna, data_wystawienia, termin, sposob, kategoria, podkategoria, udzial, status, transakcja_id';

// Otwarte, opłacone mailem bez transakcji z banku i te, których wydatek z faktury czeka na bank.
async function pobierzZobowiazania(householdId) {
  const zapytanie = (kolumny, warunek) => db.budzet.from('zobowiazania')
    .select(kolumny).eq('household_id', householdId).or(warunek);
  const otwarte = 'status.eq.otwarte,and(status.eq.oplacone,transakcja_id.is.null)';
  const wynik = await zapytanie(`${ZOBOWIAZANIE}, czeka_na_bank`, `${otwarte},czeka_na_bank.is.true`);
  // Front wdraża się szybciej niż migracja #300 — do tego czasu nie ma tej kolumny.
  return wynik.error?.code === '42703' ? zapytanie(ZOBOWIAZANIE, otwarte) : wynik;
}

/** Zobowiązaniom, które czekają na bank, dopisuje ich `wydatek` (jego data bywa daleko poza wyciągiem). */
async function zWydatkami(zobowiazania, householdId) {
  const ids = zobowiazania.filter(z => z.czeka_na_bank && z.transakcja_id).map(z => z.transakcja_id);
  if (!ids.length) return zobowiazania;
  const { data, error } = await fetchAll(() => db.budzet.from('transakcje')
    .select('id, data, typ, kwota, kategoria, podkategoria, komentarz', { count: 'exact' })
    .eq('household_id', householdId).in('id', ids).order('id'));
  if (error) handleAuthError(error);
  const wgId = new Map(data.map(t => [t.id, t]));
  return zobowiazania.map(z => ({ ...z, wydatek: (z.czeka_na_bank && wgId.get(z.transakcja_id)) || null }));
}

/**
 * Dane do parowania wierszy wyciągu (src/lib/parowanie.js): otwarte
 * zobowiązania, aliasy kontrahentów i transakcje bez dowodu w oknie dat
 * (wpisy ręczne oraz wszystko sprzed wprowadzenia odcisków).
 * Zwraca null, gdy baza nie ma migracji 014.
 * hmacAliasow: aliasy rachunków dostają wzorzecHmac — dla wierszy kolejki,
 * które mają tylko rachunek_hmac (#130).
 */
export async function getKontekstParowania(od, doDaty, { hmacAliasow = false } = {}) {
  const householdId = await getHouseholdId();
  const [zob, aliasy, tx, dowody] = await Promise.all([
    pobierzZobowiazania(householdId),
    db.budzet.from('kontrahenci_aliasy')
      .select('wzorzec, typ_wzorca, kontrahent')
      .eq('household_id', householdId),
    // Okno wyciągu może mieć ponad 1000 transakcji/dowodów — bez stronicowania
    // część kandydatów do parowania by zniknęła, a import zrobiłby duplikaty.
    fetchAll(() => db.budzet.from('transakcje')
      .select('id, data, typ, kwota, kategoria, podkategoria, komentarz', { count: 'exact' })
      .eq('household_id', householdId).gte('data', od).lte('data', doDaty)
      .order('id')),
    fetchAll(() => db.budzet.from('transakcje_dowody')
      .select('transakcja_id', { count: 'exact' })
      .eq('household_id', householdId).gte('data', shiftDate(od, -40)).lte('data', shiftDate(doDaty, 40))
      .not('transakcja_id', 'is', null)
      .order('id')),
  ]);
  for (const r of [zob, aliasy, tx, dowody]) {
    if (r.error) {
      if (brakMigracji014(r.error)) return null;
      handleAuthError(r.error);
    }
  }
  const zDowodem = new Set(dowody.data.map(d => d.transakcja_id));
  return {
    zobowiazania: await zWydatkami(zob.data, householdId),
    aliasy: hmacAliasow ? await zHmacAliasow(aliasy.data) : aliasy.data,
    bezDowodu: tx.data.filter(t => !zDowodem.has(t.id)),
  };
}

// ═══════════════════════════════════════════
// KOLEJKA IMPORTU (#131, #132)
// ═══════════════════════════════════════════

const KOLEJKA_CHUNK = 1000;

function bladKolejki(error, nazwa) {
  if (brakMigracji(error, nazwa)) {
    const err = new Error('Baza nie ma migracji kolejki importu');
    err.brakMigracji = true;
    throw err;
  }
  handleAuthError(error);
}

/**
 * Zapis operacji z wyciągu do kolejki (RPC kolejka_dodaj), partiami po 1000.
 * Zwraca { dodane, pominiete } — pominięte = już w kolejce, zaksięgowane
 * albo wykluczone. Bez migracji: błąd z `brakMigracji = true`, bez fallbacku.
 */
export const dodajDoKolejki = jakoZapis(async (pozycje, autor = biezacyUzytkownik()) => {
  const suma = { dodane: 0, pominiete: 0 };
  for (let i = 0; i < pozycje.length; i += KOLEJKA_CHUNK) {
    const token = await potwierdzAutora(autor);
    const { data, error } = await zTokenem(db.budzet.rpc('kolejka_dodaj', { p: { pozycje: pozycje.slice(i, i + KOLEJKA_CHUNK) } }), token);
    if (error) bladKolejki(error, 'kolejka_dodaj');
    suma.dodane += data.dodane || 0;
    suma.pominiete += data.pominiete || 0;
  }
  return suma;
});

const KOLEJKA_KOLUMNY = 'id, zrodlo, data, kwota_pelna, opis, osoba, kontrahent, dokument, rachunek_hmac, status';

/**
 * Operacje z kolejki (domyślnie status 'nowy'), od najstarszej, ze
 * stronicowaniem. Opcjonalny zakres dat { od, do } (YYYY-MM-DD).
 */
export async function getKolejka({ od, do: doDaty, status = 'nowy' } = {}) {
  const householdId = await getHouseholdId();
  const { data, error } = await fetchAll(() => {
    let q = db.budzet.from('transakcje_dowody')
      .select(KOLEJKA_KOLUMNY, { count: 'exact' })
      .eq('household_id', householdId)
      .eq('status', status);
    if (od) q = q.gte('data', od);
    if (doDaty) q = q.lte('data', doDaty);
    return q.order('data').order('id');
  });
  if (error) bladKolejki(error, 'transakcje_dowody');
  return data;
}

// Id w adresie zapytania: 100 UUID to ok. 4 KB.
const ID_CHUNK = 100;

/** Które z operacji `ids` są wykluczone (reszta spoza kolejki jest rozliczona). Zwraca Set. */
export async function getWykluczoneSposrod(ids) {
  const householdId = await getHouseholdId();
  const wykluczone = new Set();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await db.budzet.from('transakcje_dowody')
      .select('id')
      .eq('household_id', householdId)
      .eq('status', 'wykluczony')
      .in('id', ids.slice(i, i + ID_CHUNK));
    if (error) bladKolejki(error, 'transakcje_dowody');
    data.forEach(d => wykluczone.add(d.id));
  }
  return wykluczone;
}

/**
 * Liczba operacji czekających w kolejce (opcjonalnie w zakresie dat).
 * null = baza bez migracji kolejki.
 */
export async function getLicznikKolejki({ od, do: doDaty } = {}) {
  const householdId = await getHouseholdId();
  let q = db.budzet.from('transakcje_dowody')
    .select('id', { count: 'exact' })
    .eq('household_id', householdId)
    .eq('status', 'nowy')
    .limit(1); // nie HEAD: odmowa bez treści nie mówi, że token wygasł (#273)
  if (od) q = q.gte('data', od);
  if (doDaty) q = q.lte('data', doDaty);
  const { count, error } = await q;
  if (error) {
    // brak kolumny status (42703) = baza sprzed migracji kolejki
    if (brakMigracji(error, 'transakcje_dowody') || error.code === '42703') return null;
    handleAuthError(error);
  }
  return count ?? 0;
}

/**
 * Zatwierdzenie pozycji kolejki (RPC kolejka_zatwierdz), partiami po 1000.
 * Zwraca { zatwierdzone, dolaczone, pominiete, polaczone, wyniki }.
 */
export const zatwierdzKolejke = jakoZapis(async (pozycje, autor = biezacyUzytkownik()) => {
  const suma = { zatwierdzone: 0, dolaczone: 0, pominiete: 0, polaczone: 0, wyniki: [] };
  for (let i = 0; i < pozycje.length; i += KOLEJKA_CHUNK) {
    const token = await potwierdzAutora(autor);
    const { data, error } = await zTokenem(db.budzet.rpc('kolejka_zatwierdz', { p: { pozycje: pozycje.slice(i, i + KOLEJKA_CHUNK) } }), token);
    pamiecRoku.uniewaznij(); // po każdej partii, także po błędzie
    if (error) bladKolejki(error, 'kolejka_zatwierdz');
    for (const k of ['zatwierdzone', 'dolaczone', 'pominiete', 'polaczone']) suma[k] += data[k] || 0;
    suma.wyniki.push(...(data.wyniki || []));
  }
  return suma;
});

/**
 * Wykluczenie ('wykluczony') albo przywrócenie ('nowy') operacji kolejki.
 * Zwykły UPDATE przez RLS — przejścia pilnuje strażnik w bazie, a filtr
 * po statusie źródłowym pomija wiersze zmienione w międzyczasie na innym
 * urządzeniu. Zwraca liczbę zmienionych wierszy.
 */
export const ustawStatusKolejki = jakoZapis(async (ids, status) => {
  if (!['nowy', 'wykluczony'].includes(status)) throw new Error(`Nieobsługiwany status: ${status}`);
  const householdId = await getHouseholdId();
  const zrodlowy = status === 'nowy' ? 'wykluczony' : 'nowy';
  const { data, error } = await db.budzet.from('transakcje_dowody')
    .update({ status })
    .eq('household_id', householdId)
    .eq('status', zrodlowy)
    .in('id', ids)
    .select('id');
  if (error) bladKolejki(error, 'transakcje_dowody');
  return data.length;
});

/** Aliasy kontrahentów gospodarstwa; [] gdy baza nie ma migracji 014. */
export async function getAliasyKontrahentow() {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('kontrahenci_aliasy')
    .select('wzorzec, typ_wzorca, kontrahent')
    .eq('household_id', householdId);
  if (error) {
    if (brakMigracji014(error)) return [];
    handleAuthError(error);
  }
  return data;
}

// ═══════════════════════════════════════════
// HMAC RACHUNKÓW KONTRAHENTÓW (#130)
// ═══════════════════════════════════════════

const HMAC_CHUNK = 2000;

/**
 * HMAC rachunków (POST /api/v1/rachunki/hmac) w kolejności wejścia; null dla
 * rachunku krótszego niż 26 cyfr. Endpoint niedostępny (503 bez klucza,
 * brak sieci, błąd) → same null: import nie może się przez to zablokować,
 * dowód po prostu nie dostaje rachunek_hmac. Rachunków nie logujemy.
 */
export async function hmacRachunkow(lista) {
  const wynik = new Array(lista.length).fill(null);
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return wynik;
    for (let i = 0; i < lista.length; i += HMAC_CHUNK) {
      const partia = lista.slice(i, i + HMAC_CHUNK).map(r => String(r ?? '').slice(0, 40));
      const res = await fetchZLimitem('/api/v1/rachunki/hmac', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rachunki: partia }),
      }, LIMIT_HMAC_MS);
      if (!res.ok) return new Array(lista.length).fill(null);
      const { hmac } = await res.json();
      if (!Array.isArray(hmac) || hmac.length !== partia.length) return new Array(lista.length).fill(null);
      hmac.forEach((h, j) => { wynik[i + j] = typeof h === 'string' ? h : null; });
    }
  } catch {
    return new Array(lista.length).fill(null);
  }
  return wynik;
}

/**
 * Aliasy typu „rachunek” dostają wzorzecHmac (ten sam endpoint), żeby
 * rozpoznawać kontrahenta po rachunek_hmac dowodu, gdy pełnego numeru nie
 * ma już w pamięci. Aliasy krótsze niż 26 cyfr zostają bez HMAC.
 */
export async function zHmacAliasow(aliasy) {
  const rachunkowe = aliasy.filter(a => a.typ_wzorca === 'rachunek' && kanonicznyRachunek(a.wzorzec));
  if (rachunkowe.length === 0) return aliasy;
  const hmac = await hmacRachunkow(rachunkowe.map(a => a.wzorzec));
  const poAliasie = new Map(rachunkowe.map((a, i) => [a, hmac[i]]));
  return aliasy.map(a => (poAliasie.get(a) ? { ...a, wzorzecHmac: poAliasie.get(a) } : a));
}

// Data dowodu może odbiegać od daty transakcji (np. faktura vs przelew),
// więc dowody pobieramy z zapasem wokół okna.
function shiftDate(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ═══════════════════════════════════════════
// REGUŁY ROZPOZNAWANIA (#133)
// ═══════════════════════════════════════════

const REGULY_KOLUMNY = 'id, keyword, typ, kategoria, podkategoria';

/** Reguły „opis zawiera X → kategoria" gospodarstwa. null = baza bez migracji. */
export async function getReguly() {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('reguly_rozpoznawania')
    .select(REGULY_KOLUMNY)
    .eq('household_id', householdId)
    .order('created_at')
    .order('id');
  if (error) {
    if (brakMigracji(error, 'reguly_rozpoznawania')) return null;
    handleAuthError(error);
  }
  return data;
}

/**
 * Dodaje regułę. Ta sama fraza (bez względu na wielkość liter) dla tego
 * samego typu już istnieje → { duplikat: true } zamiast błędu.
 */
export const addRegula = jakoZapis(async ({ keyword, typ, kategoria, podkategoria }, autor) => {
  const householdId = await getHouseholdId(autor);
  const { data, error } = await db.budzet
    .from('reguly_rozpoznawania')
    .insert({
      household_id: householdId,
      keyword: String(keyword).trim(),
      typ: typ || null,
      kategoria,
      podkategoria: podkategoria || null,
    })
    .select(REGULY_KOLUMNY)
    .single();
  if (error) {
    if (error.code === '23505') return { duplikat: true };
    handleAuthError(error);
  }
  return { regula: data };
});

export const deleteRegula = jakoZapis(async (id) => {
  const householdId = await getHouseholdId();
  const { error } = await db.budzet
    .from('reguly_rozpoznawania')
    .delete()
    .eq('id', id)
    .eq('household_id', householdId);
  if (error) handleAuthError(error);
  return { success: true };
});

// ═══════════════════════════════════════════
// KATEGORIE
// ═══════════════════════════════════════════

export async function getKategorie() {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('kategorie')
    .select('typ, kategoria, podkategoria')
    .eq('household_id', householdId)
    .order('typ')
    .order('kategoria')
    .order('podkategoria');

  if (error) {
    handleAuthError(error);
  }

  // Transform flat rows → nested { Wydatek: { cat: [subcats] }, Przychód: {...} }
  const result = { Wydatek: {}, Przychód: {} };
  for (const row of data) {
    if (!result[row.typ]) result[row.typ] = {};
    if (!result[row.typ][row.kategoria]) result[row.typ][row.kategoria] = [];
    if (row.podkategoria) {
      result[row.typ][row.kategoria].push(row.podkategoria);
    }
  }
  return result;
}

// Bez liczby od serwera nie wiadomo, czy gospodarstwo jest puste, a zasiew
// dopisałby się do tego, co w nim jest (#237).
async function czyPusta(tabela, householdId) {
  const { count, error } = await tabela
    .select('*', { count: 'exact', head: true })
    .eq('household_id', householdId);
  if (error) handleAuthError(error);
  if (!Number.isInteger(count)) throw new Error('Serwer nie podał liczby wierszy');
  return count === 0;
}

// Zasiewa domyślny zestaw kategorii w nowym gospodarstwie: bez kategorii i bez
// transakcji. Kto ma transakcje, ten usunął kategorie celowo (#237).
export async function seedDefaultKategorie(autor = biezacyUzytkownik()) {
  const householdId = await getHouseholdId(autor);

  if (!await czyPusta(db.budzet.from('kategorie'), householdId)
    || !await czyPusta(db.budzet.from('transakcje'), householdId)) {
    return { success: true, seeded: 0 };
  }

  const rows = DEFAULT_KATEGORIE.map(k => ({
    household_id: householdId,
    typ: k.typ,
    kategoria: k.kategoria,
    podkategoria: k.podkategoria || null,
  }));

  // Konto mogło się zmienić w trakcie liczenia (#244).
  const token = await potwierdzAutora(autor);
  const { error } = await zTokenem(db.budzet.from('kategorie').insert(rows), token);

  // Drugie urządzenie założyło je w tej samej chwili (#262). Zapis jest jeden,
  // więc z naszego nic nie zostało.
  if (error?.code === '23505') return { success: true, seeded: 0 };
  if (error) {
    handleAuthError(error);
  }

  return { success: true, seeded: rows.length };
}

export const addKategoria = jakoZapis(async (typ, kategoria, podkategoria) => {
  if (!typ || typeof typ !== 'string' || !typ.trim()) throw new Error('Nieprawidłowy typ kategorii');
  if (!kategoria || typeof kategoria !== 'string' || !kategoria.trim()) throw new Error('Nieprawidłowa nazwa kategorii');
  const householdId = await getHouseholdId();
  const { error } = await db.budzet
    .from('kategorie')
    .insert({
      household_id: householdId,
      typ,
      kategoria,
      podkategoria: podkategoria || null,
    });

  if (error) {
    handleAuthError(error);
  }
  return { success: true };
});

export const deleteKategoria = jakoZapis(async (typ, kategoria, podkategoria) => {
  const householdId = await getHouseholdId();
  let query = db.budzet
    .from('kategorie')
    .delete()
    .eq('household_id', householdId)
    .eq('typ', typ)
    .eq('kategoria', kategoria);

  if (podkategoria) {
    query = query.eq('podkategoria', podkategoria);
  }

  const { error } = await query;
  if (error) {
    handleAuthError(error);
  }
  return { success: true };
});

// ═══════════════════════════════════════════
// OSOBY
// ═══════════════════════════════════════════

export async function getOsoby() {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('osoby')
    .select('nazwa')
    .eq('household_id', householdId)
    .order('nazwa');

  if (error) {
    handleAuthError(error);
  }
  return data.map(o => o.nazwa);
}

export const addOsoba = jakoZapis(async (osoba) => {
  const householdId = await getHouseholdId();
  const { error } = await db.budzet
    .from('osoby')
    .insert({
      household_id: householdId,
      nazwa: osoba,
    });

  if (error) {
    handleAuthError(error);
  }
  return { success: true };
});

export const deleteOsoba = jakoZapis(async (osoba) => {
  const householdId = await getHouseholdId();
  const { error } = await db.budzet
    .from('osoby')
    .delete()
    .eq('household_id', householdId)
    .eq('nazwa', osoba);

  if (error) {
    handleAuthError(error);
  }
  return { success: true };
});

// ═══════════════════════════════════════════
// BUDŻETY
// ═══════════════════════════════════════════

function transformBudget(b, zrodlo) {
  return {
    kategoria: b.kategoria,
    limit: b.limit_kwota,
    miesiac: b.miesiac,
    rok: b.rok,
    osoba: b.osoba || '',
    zakres: b.zakres,
    notatki: b.notatki || '',
    zrodlo,
    rocznyLimit: null,
    roczneNotatki: null,
  };
}

export async function getBudgets(miesiac, rok) {
  const householdId = await getHouseholdId();
  // Get monthly budgets for the specific month
  const { data: monthly, error: monthlyError } = await db.budzet
    .from('budzety')
    .select('*')
    .eq('household_id', householdId)
    .eq('zakres', 'monthly')
    .eq('miesiac', miesiac)
    .eq('rok', rok);

  if (monthlyError) {
    handleAuthError(monthlyError);
  }

  // Get yearly budgets
  const { data: yearly, error: yearlyError } = await db.budzet
    .from('budzety')
    .select('*')
    .eq('household_id', householdId)
    .eq('zakres', 'yearly')
    .eq('rok', rok);

  if (yearlyError) {
    handleAuthError(yearlyError);
  }

  // Resolve hierarchy: monthly overrides yearly
  const resolved = [];
  const monthlyByKey = new Map();

  for (const b of monthly) {
    const key = `${b.kategoria}|${b.osoba || ''}`;
    monthlyByKey.set(key, b);
    resolved.push(transformBudget(b, 'monthly'));
  }

  for (const b of yearly) {
    const key = `${b.kategoria}|${b.osoba || ''}`;
    if (!monthlyByKey.has(key)) {
      resolved.push(transformBudget(b, 'yearly'));
    } else {
      // Monthly exists — attach yearly info
      const existing = resolved.find(r =>
        r.kategoria === b.kategoria && (r.osoba || '') === (b.osoba || '') && r.zrodlo === 'monthly'
      );
      if (existing) {
        existing.rocznyLimit = b.limit_kwota;
        existing.roczneNotatki = b.notatki;
      }
    }
  }

  return resolved;
}

export async function getAllBudgetsForYear(rok) {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('budzety')
    .select('*')
    .eq('household_id', householdId)
    .eq('rok', rok)
    .order('kategoria')
    .order('zakres')
    .order('miesiac');

  if (error) {
    handleAuthError(error);
  }

  return data.map(b => ({
    kategoria: b.kategoria,
    limit: b.limit_kwota,
    miesiac: b.miesiac,
    rok: b.rok,
    osoba: b.osoba || '',
    zakres: b.zakres,
    notatki: b.notatki || '',
  }));
}

export const setBudget = jakoZapis(async (budget) => {
  const householdId = await getHouseholdId();
  const record = {
    household_id: householdId,
    kategoria: budget.kategoria,
    limit_kwota: budget.limit,
    rok: Number(budget.rok),
    osoba: budget.osoba || null,
    zakres: budget.zakres,
    notatki: budget.notatki || null,
    miesiac: budget.zakres === 'monthly' ? Number(budget.miesiac) : null,
  };

  const { error } = await db.budzet
    .from('budzety')
    .upsert(record, {
      onConflict: 'household_id,kategoria,osoba,zakres,rok,miesiac',
    });

  if (error) {
    handleAuthError(error);
  }
  return { success: true };
});

export const deleteBudget = jakoZapis(async (budget) => {
  const householdId = await getHouseholdId();
  let query = db.budzet
    .from('budzety')
    .delete()
    .eq('household_id', householdId)
    .eq('kategoria', budget.kategoria)
    .eq('zakres', budget.zakres)
    .eq('rok', budget.rok);

  if (budget.osoba) {
    query = query.eq('osoba', budget.osoba);
  } else {
    query = query.is('osoba', null);
  }

  if (budget.zakres === 'monthly' && budget.miesiac) {
    query = query.eq('miesiac', budget.miesiac);
  } else {
    query = query.is('miesiac', null);
  }

  const { error } = await query;
  if (error) {
    handleAuthError(error);
  }
  return { success: true };
});

// ═══════════════════════════════════════════
// YEARLY SUMMARY FUNCTIONS
// ═══════════════════════════════════════════

/** Zawsze z serwera. Dane z pamięci do pokazania od razu daje `pamiecRoku.wczytaj`. */
export async function getTransakcjeForYear(rok) {
  // Osoba z chwili wysłania: w trakcie zapytania karta może zmienić konto.
  const osoba = biezacyUzytkownik();
  const wersja = pamiecRoku.wersjaDanych();
  const od = Date.now();
  const householdId = await getHouseholdId();
  const { userId } = profileCache;
  // Rok łatwo przekracza 1000 wierszy (limit PostgREST) — stronicujemy.
  const { data, error } = await fetchAll(() => db.budzet
    .from('transakcje')
    .select('id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz', { count: 'exact' })
    .eq('household_id', householdId)
    .gte('data', `${rok}-01-01`)
    .lt('data', `${rok + 1}-01-01`)
    .order('data', { ascending: false })
    .order('id', { ascending: false }));

  if (error) handleAuthError(error);
  pobranaOd(data, od);

  // Odpowiedź po wylogowaniu: danych poprzedniego użytkownika nie zapisujemy.
  if (profileCache.userId !== userId) return data;

  pamiecRoku.zapisz(osoba, rok, data, wersja);
  return data;
}

export async function getAvailableYears() {
  const householdId = await getHouseholdId();
  const { data, error } = await db.budzet
    .from('transakcje')
    .select('data')
    .eq('household_id', householdId)
    .order('data', { ascending: true })
    .limit(1);

  if (error) handleAuthError(error);
  if (!data || data.length === 0) return [new Date().getFullYear()];

  const firstYear = new Date(data[0].data).getFullYear();
  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y = currentYear; y >= firstYear; y--) {
    years.push(y);
  }
  return years;
}

// ═══════════════════════════════════════════
// COMBINED DATA FETCH
// ═══════════════════════════════════════════

/**
 * Transakcje miesiąca i słowniki. Błąd samych słowników nie przekreśla
 * transakcji: `kategorie` albo `osoby` mają wtedy wartość null. Z `czesci`
 * pobiera tylko wymienione, a reszta jest undefined.
 */
export async function getAllData(miesiac, rok, czesci = ['transakcje', 'kategorie', 'osoby']) {
  const pobierz = (czesc, fn) => (czesci.includes(czesc) ? fn() : undefined);
  const [txResult, katResult, osobyResult] = await Promise.allSettled([
    pobierz('transakcje', () => getTransakcje(miesiac, rok)),
    pobierz('kategorie', getKategorie),
    pobierz('osoby', getOsoby),
  ]);

  if (txResult.status === 'rejected') throw txResult.reason;

  const transakcje = txResult.value;
  const kategorie = katResult.status === 'fulfilled' ? katResult.value : null;
  const osoby = osobyResult.status === 'fulfilled' ? osobyResult.value : null;

  return { transakcje, kategorie, osoby };
}

// ═══════════════════════════════════════════
// OFFLINE QUEUE OPERATION PROCESSOR
// ═══════════════════════════════════════════

/** `autor` — użytkownik, który zapisał operację; tylko w jego sesji ją wysyłamy. */
export async function processOfflineOperation(operation, autor) {
  const { action, payload } = operation;

  switch (action) {
    case 'addTransakcja':
      return addTransakcja(payload.transakcja, autor);
    case 'updateTransakcja':
      return updateTransakcja(payload.id, payload.transakcja, autor);
    case 'deleteTransakcja':
      return deleteTransakcja(payload.id, autor);
    default:
      throw new Error(`Nieznana operacja offline: ${action}`);
  }
}
