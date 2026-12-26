import { useLayoutEffect } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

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
import LoginPage from '../../components/LoginPage';
import { supabase } from '../../lib/supabase';
import { RULES_STORAGE_KEY } from '../../lib/lokalneReguly';
import { biezacyUzytkownik } from '../../lib/wlasciciel';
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
  // Layout effect: razem z ekranem. Zwykły efekt przychodzi później i test
  // potrafił wywołać `logout` z renderu sprzed zalogowania.
  useLayoutEffect(() => onAuth(stan));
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wylogowanyDoCzysta = () => {
  expect(screen.getByText('wylogowany')).toBeInTheDocument();
  expect(zostaw()).toBeNull();
  expect(sessionStorage.length).toBe(0);
  expect(localStorage.getItem(RULES_STORAGE_KEY)).toBeNull();
  expect(getQueuedOperations().map(op => op.userId)).toEqual(['B']); // cudzych nie ruszamy
};

describe('„Wyloguj"', () => {
  it('online: unieważnia sesję na serwerze i czyści urządzenie', async () => {
    await act(() => auth.logout());
    await vi.waitFor(() => expect(serwer).toHaveBeenCalledTimes(1)); // w tle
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

  it('serwer nie odpowiada: urządzenie jest czyste od razu, a spóźniona odpowiedź nie rusza nowej sesji', async () => {
    let zwolnij;
    serwer.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    let koniec;
    expect(biezacyUzytkownik()).toBe('A');
    act(() => {
      koniec = auth.logout();
      expect(biezacyUzytkownik()).toBeNull(); // zapisy w toku widzą to przed renderem
    });
    // Bez czekania na cokolwiek: zamknięcie karty w tej chwili nie zostawia sesji.
    wylogowanyDoCzysta();
    await act(() => koniec);
    await vi.waitFor(() => expect(serwer).toHaveBeenCalled());

    localStorage.setItem(KLUCZ, JSON.stringify(sesja('B')));
    await act(async () => { zwolnij(odpowiedz(204)); });
    await new Promise(r => setTimeout(r, 20));
    expect(JSON.parse(zostaw()).user.id).toBe('B');
  });

  it('wygasły token i wiszące odświeżenie: serwer dostaje tylko token wylogowanego, nigdy następnej osoby', async () => {
    const tokenA = JSON.parse(zostaw()).access_token;
    const wygasla = sesja('A', -60);
    localStorage.setItem(KLUCZ, JSON.stringify(wygasla));
    let zwolnij;
    serwer.mockImplementation(async (url) => (url.includes('/token')
      ? new Promise(ok => { zwolnij = ok; })
      : odpowiedz(204)));
    const odswiezenie = supabase.auth.getSession(); // trwa w chwili kliknięcia
    await vi.waitFor(() => expect(zwolnij).toBeTypeOf('function'));
    let koniec;
    act(() => { koniec = auth.logout(); });
    wylogowanyDoCzysta();
    await act(() => koniec);

    const b = sesja('B');
    localStorage.setItem(KLUCZ, JSON.stringify(b));
    await act(async () => { zwolnij(odpowiedz(200, sesja('A'))); await odswiezenie; });
    await new Promise(r => setTimeout(r, 20));
    const wylogowania = serwer.mock.calls.filter(([url]) => url.includes('/logout'));
    expect(wylogowania).toHaveLength(1);
    expect(new Headers(wylogowania[0][1].headers).get('authorization')).toBe(`Bearer ${tokenA}`);
    expect(JSON.parse(zostaw()).access_token).toBe(b.access_token);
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

  it('„Anuluj" przy nowym haśle kończy sesję mimo milczącego serwera i nie pokazuje wcześniej aplikacji (#216)', async () => {
    serwer.mockReturnValue(new Promise(() => {}));
    await act(() => supabase.auth._notifyAllSubscribers('PASSWORD_RECOVERY', sesja('A')));
    expect(auth.isRecoveringPassword).toBe(true);
    let koniec;
    act(() => { koniec = auth.cancelPasswordRecovery(); });
    expect(screen.getByText('wylogowany')).toBeInTheDocument();
    expect(zostaw()).toBeNull();
    await act(() => koniec);
    expect(auth.isRecoveringPassword).toBe(false);
    expect(getQueuedOperations('A')).toHaveLength(1); // nie pytaliśmy, więc zostają
  });

  it('dwa wygaśnięcia naraz dają jedno /logout', async () => {
    await act(async () => {
      window.dispatchEvent(new CustomEvent('auth:session-expired'));
      window.dispatchEvent(new CustomEvent('auth:session-expired'));
    });
    await vi.waitFor(() => expect(serwer).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 20));
    expect(serwer.mock.calls.filter(([url]) => url.includes('/logout'))).toHaveLength(1);
  });

  it('wygaśnięcie sesji nie usuwa niewysłanych zmian', async () => {
    serwer.mockImplementation(async () => odpowiedz(401, { message: 'JWT expired' }));
    await act(async () => { window.dispatchEvent(new CustomEvent('auth:session-expired')); });
    expect(await screen.findByText('wylogowany')).toBeInTheDocument();
    expect(auth.sessionExpired).toBe(true);
    expect(getQueuedOperations('A')).toHaveLength(1);
  });
});

// Po odświeżeniu strony nie ma już powodu wylogowania, a zmiany nadal czekają (#258).
it.each([
  [0, null],
  [1, 'Na tym urządzeniu czeka 1 niewysłana zmiana transakcji.'],
  [2, 'Na tym urządzeniu czekają 2 niewysłane zmiany transakcji.'],
  [5, 'Na tym urządzeniu czeka 5 niewysłanych zmian transakcji.'],
])('ekran logowania mówi o niewysłanych zmianach: %i', async (ile, tekst) => {
  cleanup();
  localStorage.clear();
  for (let i = 0; i < ile; i++) operacja('A');
  render(<AuthProvider><LoginPage /></AuthProvider>);
  await screen.findByText('Hasło');
  const status = screen.queryByRole('status');
  if (tekst) expect(status).toHaveTextContent(`${tekst} Aplikacja wyśle ${ile === 1 ? 'ją' : 'je'} po zalogowaniu na konto, na którym ${ile === 1 ? 'powstała' : 'powstały'}.`);
  else expect(status).toBeNull();
});

it('ekran logowania pokazuje też zmianę, która trafiła do kolejki już po nim (#278)', async () => {
  cleanup();
  localStorage.clear();
  render(<AuthProvider><LoginPage /></AuthProvider>);
  await screen.findByText('Hasło');
  expect(screen.queryByRole('status')).toBeNull();
  act(() => { operacja('A'); });
  expect(screen.getByRole('status')).toHaveTextContent('Na tym urządzeniu czeka 1 niewysłana zmiana transakcji.');
});

// Prawdziwy LoginPage: po #214 nie jest odmontowywany, więc sam musi wyjść
// z ustawiania hasła.
describe('ekran nowego hasła', () => {
  const zdarzenie = (nazwa) => act(() => supabase.auth._notifyAllSubscribers(nazwa, nazwa === 'SIGNED_OUT' ? null : sesja('A')));
  const nowe = () => screen.queryByText('Nowe hasło');
  beforeEach(async () => {
    cleanup();
    render(<AuthProvider><LoginPage /></AuthProvider>);
    await screen.findByText('Hasło');
    await zdarzenie('PASSWORD_RECOVERY');
    expect(nowe()).toBeInTheDocument();
  });

  it('„Anuluj" wraca do logowania', async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    expect(await screen.findByRole('button', { name: 'Zaloguj się' })).toBeInTheDocument();
    expect(nowe()).not.toBeInTheDocument();
  });

  it('„Anuluj" jest nieaktywne, dopóki wysyła się nowe hasło', async () => {
    let zwolnij;
    serwer.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    document.querySelectorAll('input[type=password]').forEach(p => fireEvent.change(p, { target: { value: 'nowe-haslo' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Ustaw nowe hasło' }));
    expect(screen.getByRole('button', { name: 'Anuluj' })).toBeDisabled();
    await vi.waitFor(() => expect(serwer).toHaveBeenCalled());
    await act(async () => { zwolnij(odpowiedz(500, { message: 'awaria' })); });
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Anuluj' })).toBeEnabled());
    expect(screen.getByText(/Nie udało się zmienić hasła/)).toBeInTheDocument();
    expect(screen.queryByText(/awaria/)).not.toBeInTheDocument();
  });

  it.each(['USER_UPDATED', 'SIGNED_OUT'])('%s z drugiej karty wraca do logowania', async (nazwa) => {
    await zdarzenie(nazwa);
    expect(screen.getByRole('button', { name: 'Zaloguj się' })).toBeInTheDocument();
    expect(nowe()).not.toBeInTheDocument();
  });
});
