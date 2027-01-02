import { useEffect, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// Inna osoba w tej samej karcie = przeładowanie strony (#230).
vi.mock('../../lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient('https://atrapa.supabase.co', 'atrapa', {
    auth: { autoRefreshToken: false },
    global: { fetch: (...a) => globalThis.fetch(...a) },
  });
  return { supabase, db: { budzet: supabase.schema('budzet') } };
});
const zdarzenia = vi.hoisted(() => []);
vi.mock('../../lib/przeladowanie', () => ({ przeladujStrone: () => zdarzenia.push('przeładowanie') }));

import { AuthProvider, useAuth } from '../AuthContext';
import { supabase } from '../../lib/supabase';
import { biezacyToken, biezacyUzytkownik, ustawBiezacego } from '../../lib/wlasciciel';
import { wczytajSlowniki, zapiszSlowniki } from '../../lib/pamiecSlownikow';
import { seedDefaultKategorie } from '../../services/api';

const KLUCZ = 'sb-atrapa-auth-token';
const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const sesja = (id, zaIle = 3600) => {
  const exp = Math.floor(Date.now() / 1000) + zaIle;
  return {
    access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: id, exp })}.eHh4`, token_type: 'bearer', expires_in: zaIle, expires_at: exp,
    refresh_token: `r-${id}`, user: { id, email: `${id}@test.invalid`, user_metadata: {}, app_metadata: {} },
  };
};
const json = (tresc) => new Response(JSON.stringify(tresc), { status: 200, headers: { 'content-type': 'application/json' } });

let auth, zapisy, dokonczOdswiezenie;
function Widok() {
  useEffect(() => () => { zdarzenia.push('odmontowanie widoku'); }, []);
  return <p>widok</p>;
}
function Sonda({ onAuth }) {
  const stan = useAuth();
  useLayoutEffect(() => onAuth(stan));
  return stan.isLoading ? <p>ładowanie</p> : <>{stan.user ? <Widok /> : <p>logowanie</p>}<i>{stan.user?.id}</i></>;
}
const zdarzenie = (nazwa, s) => act(async () => {
  if (s) localStorage.setItem(KLUCZ, JSON.stringify(s)); else localStorage.removeItem(KLUCZ);
  await supabase.auth._notifyAllSubscribers(nazwa, s);
});
const przeladowan = () => zdarzenia.filter(z => z === 'przeładowanie').length;

beforeEach(async () => {
  localStorage.clear();
  zdarzenia.length = 0;
  zapisy = [];
  dokonczOdswiezenie = null;
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET', headers } = {}) => {
    const adres = new URL(url);
    if (adres.pathname.endsWith('/token')) return new Promise(ok => { dokonczOdswiezenie = () => ok(json(sesja('A'))); });
    if (adres.pathname.endsWith('/profiles')) return json({ id: adres.searchParams.get('id').slice(3), household_id: 'dom' });
    if (method !== 'GET' && method !== 'HEAD') {
      zapisy.push([adres.pathname.split('/').pop(), JSON.parse(atob(new Headers(headers).get('authorization').split('.')[1])).sub]);
    }
    return new Response(method === 'HEAD' ? null : '{}', { status: 200, headers: { 'content-type': 'application/json', 'content-range': '*/0' } });
  }));
  localStorage.setItem(KLUCZ, JSON.stringify(sesja('A')));
  render(<AuthProvider><Sonda onAuth={(s) => { auth = s; }} /></AuthProvider>);
  await screen.findByText('A');
});
afterEach(() => {
  cleanup();
  ustawBiezacego(undefined);
  vi.unstubAllGlobals();
});

describe('zmiana osoby w karcie', () => {
  it.each([
    ['po wylogowaniu', async () => { await act(() => auth.logout()); }],
    ['od razu, z drugiej karty', async () => {}],
  ])('%s: jedno przeładowanie, po zniknięciu widoków, bez pokazania nowej osoby', async (_, przed) => {
    await przed();
    sessionStorage.setItem('yearly_transakcje_A_2026', '[1]');
    await zdarzenie('SIGNED_IN', sesja('B'));
    await zdarzenie('TOKEN_REFRESHED', sesja('B'));
    expect(zdarzenia).toEqual(['odmontowanie widoku', 'przeładowanie']);
    expect(screen.getByText('ładowanie')).toBeInTheDocument();
    expect(sessionStorage.length).toBe(0); // przeładowanie tego nie czyści
    expect(biezacyUzytkownik()).toBeNull(); // do przeładowania nikt nic nie zapisze
  });

  it('to samo konto: bez przeładowania', async () => {
    await zdarzenie('SIGNED_OUT', null);
    expect(screen.getByText('logowanie')).toBeInTheDocument();
    await zdarzenie('SIGNED_IN', sesja('A'));
    expect(screen.getByText('A')).toBeInTheDocument();
    expect(przeladowan()).toBe(0);
  });
});

it('bieżący token idzie za odświeżeniem i wylogowaniem (#222)', async () => {
  const nowa = sesja('A', 7200);
  await zdarzenie('TOKEN_REFRESHED', nowa);
  expect(biezacyToken()).toBe(nowa.access_token);
  await act(() => auth.logout());
  expect(biezacyToken()).toBeNull();
});

describe('link do zmiany hasła otwarty w drugiej karcie (#241)', () => {
  // Przeładowanie: nowa strona, pamięć przeglądarki zostaje.
  const poPrzeladowaniu = async (osoba) => {
    cleanup();
    render(<AuthProvider><Sonda onAuth={(s) => { auth = s; }} /></AuthProvider>);
    await screen.findByText(osoba);
  };

  it('karta innej osoby po przeładowaniu też pokazuje formularz, do ustawienia hasła', async () => {
    await zdarzenie('PASSWORD_RECOVERY', sesja('B'));
    expect(przeladowan()).toBe(1);
    await poPrzeladowaniu('B');
    expect(auth.isRecoveringPassword).toBe(true);

    await zdarzenie('USER_UPDATED', sesja('B')); // hasło ustawiła druga karta
    expect(auth.isRecoveringPassword).toBe(false);
    await poPrzeladowaniu('B');
    expect(auth.isRecoveringPassword).toBe(false);
  });

  it('zdarzenia nadchodzące przed końcem przeładowania nie gubią formularza', async () => {
    await zdarzenie('PASSWORD_RECOVERY', sesja('B'));
    await zdarzenie('SIGNED_IN', sesja('B'));
    await poPrzeladowaniu('B');
    expect(auth.isRecoveringPassword).toBe(true);
  });

  it('nowa karta w trakcie zmiany: też formularz, ale nie dla innej osoby i nie po godzinie', async () => {
    const zmienia = (id, minut) => localStorage.setItem('budzet_zmiana_hasla', JSON.stringify({ id, czas: Date.now() - minut * 60_000 }));
    for (const [id, minut, formularz] of [['A', 59, true], ['B', 1, false], ['A', 61, false]]) {
      zmienia(id, minut);
      await poPrzeladowaniu('A');
      expect(auth.isRecoveringPassword).toBe(formularz);
    }
  });

  it.each([
    ['ustawiła hasło', () => auth.updatePassword('nowe-haslo')],
    ['zrezygnowała', () => auth.cancelPasswordRecovery()],
  ])('inna karta %s, gdy tej nie było: formularz nie wraca', async (_, koniec) => {
    await zdarzenie('PASSWORD_RECOVERY', sesja('A'));
    await act(koniec);
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('A')));
    await poPrzeladowaniu('A');
    expect(auth.isRecoveringPassword).toBe(false);
  });

  it('hasło ustawione w tej karcie: formularz nie wraca', async () => {
    await zdarzenie('PASSWORD_RECOVERY', sesja('A'));
    await act(() => auth.updatePassword('nowe-haslo'));
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('A'))); // atrapa /user nie oddaje osoby
    await poPrzeladowaniu('A');
    expect(auth.isRecoveringPassword).toBe(false);
  });

  it('rezygnacja: po zalogowaniu formularz nie wraca', async () => {
    await zdarzenie('PASSWORD_RECOVERY', sesja('A'));
    await act(() => auth.cancelPasswordRecovery());
    await zdarzenie('SIGNED_IN', sesja('A'));
    expect(auth.isRecoveringPassword).toBe(false);
  });
});

describe('kategorie i osoby zapamiętane na urządzeniu (#237)', () => {
  const LISTY = { kategorie: { Wydatek: { Dom: [] } }, osoby: ['Ala'] };
  const naUrzadzeniu = () => localStorage.getItem('budzet_slowniki');
  beforeEach(() => zapiszSlowniki('A', LISTY));

  it.each([
    ['wylogowanie', () => act(() => auth.logout())],
    ['wygaśnięcie sesji', () => act(async () => { window.dispatchEvent(new CustomEvent('auth:session-expired')); })],
    ['wylogowanie w innej karcie', () => zdarzenie('SIGNED_OUT', null)],
    ['inna osoba z drugiej karty', () => zdarzenie('SIGNED_IN', sesja('B'))],
  ])('%s je usuwa', async (_, koniec) => {
    await koniec();
    expect(naUrzadzeniu()).toBeNull();
  });

  it('nieodświeżony token bez sieci (sesja null bez wylogowania) i ta sama osoba ich nie ruszają', async () => {
    await zdarzenie('INITIAL_SESSION', null);
    expect(wczytajSlowniki('A')).toEqual(LISTY);
    await zdarzenie('TOKEN_REFRESHED', sesja('A'));
    expect(wczytajSlowniki('A')).toEqual(LISTY);
  });

  it('pozostałe po A znikają, gdy w świeżej karcie loguje się B', async () => {
    cleanup();
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('B')));
    render(<AuthProvider><Sonda onAuth={(s) => { auth = s; }} /></AuthProvider>);
    await screen.findByText('B');
    expect(naUrzadzeniu()).toBeNull();
  });
});

describe('miejsca, których nie objął #211', () => {
  // Token A wygasł, odświeżenie wisi, w innej karcie loguje się B.
  const zmianaWTrakcie = async (zacznij) => {
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('A', -60)));
    let koniec;
    await act(async () => { koniec = zacznij().catch(e => e); });
    await vi.waitFor(() => expect(dokonczOdswiezenie).toBeTypeOf('function'));
    localStorage.setItem(KLUCZ, JSON.stringify(sesja('B'))); // zanim dotrze zdarzenie
    await act(async () => { dokonczOdswiezenie(); await koniec; });
  };

  it('nowe hasło nie trafia do osoby, która zalogowała się w trakcie', async () => {
    await zmianaWTrakcie(() => auth.updatePassword('nowe-haslo'));
    expect(zapisy).toEqual([]);
  });

  it('domyślne kategorie też nie', async () => {
    await zmianaWTrakcie(() => seedDefaultKategorie());
    expect(zapisy).toEqual([]);
  });

  it('kod poprzedniej osoby uruchomiony po zmianie, a przed przeładowaniem, nic nie zapisze', async () => {
    await zdarzenie('SIGNED_IN', sesja('B'));
    await expect(seedDefaultKategorie()).rejects.toThrow();
    expect(zapisy).toEqual([]);
  });

  it('bez zmiany konta hasło się ustawia', async () => {
    await act(() => auth.updatePassword('nowe-haslo'));
    expect(zapisy).toEqual([['user', 'A']]);
  });
});
