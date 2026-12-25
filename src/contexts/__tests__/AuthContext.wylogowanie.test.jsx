import { useEffect } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// Wylogowanie (#200) na prawdziwym kliencie supabase-js i podstawionym `fetch`:
// to zachowanie biblioteki przy błędach jest tu źródłem usterki.
vi.mock('../../lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient('https://atrapa.supabase.co', 'atrapa', {
    auth: { autoRefreshToken: false },
    global: { fetch: (...a) => globalThis.fetch(...a) },
  });
  return { supabase, db: { budzet: supabase.schema('budzet') } };
});

import { AuthProvider, useAuth } from '../AuthContext';
import { supabase } from '../../lib/supabase';
import { LIMIT_WYLOGOWANIA_MS } from '../../lib/wylogowanie';
import { RULES_STORAGE_KEY } from '../../lib/lokalneReguly';
import { addToQueue, getQueuedOperations } from '../../services/offlineQueue';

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
const odpowiedz = (status, tresc) => new Response(tresc ? JSON.stringify(tresc) : null, { status, headers: { 'content-type': 'application/json' } });
const zostaw = () => localStorage.getItem(KLUCZ);

let auth, serwer;
function Sonda({ onAuth }) {
  const stan = useAuth();
  useEffect(() => onAuth(stan));
  return <p>{stan.isLoading ? 'ładowanie' : stan.user?.id ?? 'wylogowany'}</p>;
}
const operacja = (userId) => addToQueue({ action: 'deleteTransakcja', userId, payload: { id: 'x' } });

beforeEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem(KLUCZ, JSON.stringify(sesja('A')));
  serwer = vi.fn(async () => odpowiedz(204));
  vi.stubGlobal('fetch', serwer);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  render(<AuthProvider><Sonda onAuth={(stan) => { auth = stan; }} /></AuthProvider>);
  await screen.findByText('A');
  sessionStorage.setItem('yearly_transakcje_2026', '[1]');
  operacja('A');
  operacja('B');
  localStorage.setItem(RULES_STORAGE_KEY, '[{"keyword":"orlen","kategoria":"Transport"}]');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wylogowanyDoCzysta = () => {
  expect(screen.getByText('wylogowany')).toBeInTheDocument();
  expect(auth.isLoggingOut).toBe(false);
  expect(zostaw()).toBeNull();
  expect(sessionStorage.length).toBe(0);
  expect(localStorage.getItem(RULES_STORAGE_KEY)).toBeNull();
  expect(getQueuedOperations().map(op => op.userId)).toEqual(['B']); // cudzych nie ruszamy
};

describe('„Wyloguj"', () => {
  it('online: unieważnia sesję na serwerze i czyści urządzenie', async () => {
    await act(() => auth.logout());
    expect(serwer).toHaveBeenCalledTimes(1);
    expect(serwer.mock.calls[0][0]).toContain('/logout?scope=global');
    wylogowanyDoCzysta();
  });

  it.each([
    ['5xx', async () => odpowiedz(503, { message: 'awaria' })],
    ['zerwane połączenie', async () => { throw new TypeError('Failed to fetch'); }],
  ])('%s: wylogowuje urządzenie mimo błędu', async (_, odp) => {
    serwer.mockImplementation(odp);
    await act(() => auth.logout());
    wylogowanyDoCzysta();
  });

  it('bez sieci: od razu, bez żądań, także z wygasłym tokenem', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    serwer.mockReturnValue(new Promise(() => {}));
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('A', -60)));
    await act(() => auth.logout());
    expect(serwer).not.toHaveBeenCalled();
    wylogowanyDoCzysta();
  });

  it('serwer nie odpowiada: czeka najwyżej limit, a spóźniona odpowiedź nie rusza nowej sesji', async () => {
    let zwolnij;
    serwer.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let koniec;
    await act(async () => { koniec = auth.logout(); });
    expect(auth.isLoggingOut).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(LIMIT_WYLOGOWANIA_MS - 100));
    expect(auth.isLoggingOut).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(() => koniec);
    wylogowanyDoCzysta();

    localStorage.setItem(KLUCZ, JSON.stringify(sesja('B')));
    await act(async () => { zwolnij(odpowiedz(204)); });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(JSON.parse(zostaw()).user.id).toBe('B');
  });

  it('odświeżenie tokenu, które kończy się po wylogowaniu, nie odtwarza sesji', async () => {
    let zwolnij;
    serwer.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    const odswiezenie = supabase.auth.refreshSession();
    await vi.waitFor(() => expect(serwer).toHaveBeenCalled());
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await act(() => auth.logout());
    await act(async () => { zwolnij(odpowiedz(200, sesja('A'))); await odswiezenie; });
    wylogowanyDoCzysta();
  });
});

describe('poza przyciskiem', () => {
  it('SIGNED_OUT z innej karty czyści dane tej karty', async () => {
    await act(() => supabase.auth.signOut({ scope: 'local' }));
    expect(sessionStorage.length).toBe(0);
  });

  it('„Anuluj" przy nowym haśle kończy sesję bez sieci i nie pokazuje wcześniej aplikacji (#216)', async () => {
    let zwolnij;
    serwer.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    await act(() => supabase.auth._notifyAllSubscribers('PASSWORD_RECOVERY', sesja('A')));
    expect(auth.isRecoveringPassword).toBe(true);
    let koniec;
    await act(async () => { koniec = auth.cancelPasswordRecovery(); });
    expect(auth.isRecoveringPassword).toBe(true); // sesja jeszcze trwa
    await act(async () => { zwolnij(odpowiedz(503, { message: 'awaria' })); await koniec; });
    expect(auth.isRecoveringPassword).toBe(false);
    expect(screen.getByText('wylogowany')).toBeInTheDocument();
    expect(zostaw()).toBeNull();
    expect(getQueuedOperations('A')).toHaveLength(1); // nie pytaliśmy, więc zostają
  });

  it('wygaśnięcie sesji nie usuwa niewysłanych zmian', async () => {
    serwer.mockImplementation(async () => odpowiedz(401, { message: 'JWT expired' }));
    await act(async () => { window.dispatchEvent(new CustomEvent('auth:session-expired')); });
    expect(await screen.findByText('wylogowany')).toBeInTheDocument();
    expect(auth.sessionExpired).toBe(true);
    expect(getQueuedOperations('A')).toHaveLength(1);
  });
});
