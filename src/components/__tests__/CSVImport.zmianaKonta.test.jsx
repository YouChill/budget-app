import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

// Wyciąg A nie może trafić do gospodarstwa B, gdy konto zmieni się w trakcie
// przygotowań do zapisu (#200). Cała sekwencja na prawdziwym api.js i kliencie.
vi.mock('../../lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient('https://atrapa.supabase.co', 'atrapa', {
    auth: { autoRefreshToken: false },
    global: { fetch: (...a) => globalThis.fetch(...a) },
  });
  return { supabase, db: { budzet: supabase.schema('budzet') } };
});

import CSVImport from '../CSVImport';
import { clearProfileCache } from '../../services/api';
import { ustawBiezacego } from '../../lib/wlasciciel';

const zaloguj = (id) => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  localStorage.setItem('sb-atrapa-auth-token', JSON.stringify({
    access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: id, exp })}.eHh4`, token_type: 'bearer', expires_in: 3600, expires_at: exp,
    refresh_token: 'r', user: { id, email: `${id}@test.invalid` },
  }));
  clearProfileCache();
  ustawBiezacego(id);
};
const KONTO = '61109010140000071219812874'; // zmyślone
const WYCIAG = [
  'Numer rachunku/karty', 'Data transakcji', 'Data rozliczenia', 'Rodzaj transakcji', 'Na konto/Z konta',
  'Odbiorca/Zleceniodawca', 'Opis', 'Obciążenia', 'Uznania', 'Saldo', 'Waluta',
].map(x => `"${x}"`).join(',') + `\n"11","2026-10-03","2026-10-03","PRZELEW","PL${KONTO}","X","test","-9,98","","1,00","PLN"`;
const json = (tresc) => new Response(JSON.stringify(tresc), { status: 200, headers: { 'content-type': 'application/json' } });

let wstrzymane, zapisy;
beforeEach(() => {
  localStorage.clear();
  zapisy = [];
  wstrzymane = {};
  zaloguj('A');
});
afterEach(() => {
  ustawBiezacego(undefined);
  vi.unstubAllGlobals();
});

it.each([
  ['nikt się nie przelogował', null, 1],
  ['wiszą aliasy', 'kontrahenci_aliasy', 0],
  ['wisi HMAC rachunków', 'hmac', 0],
])('%s', async (_, wisi, ile) => {
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET' } = {}) => {
    const nazwa = String(url).split('?')[0].split('/').pop();
    if (nazwa === wisi) await new Promise(ok => { wstrzymane[nazwa] = ok; });
    if (nazwa === 'kolejka_dodaj') { zapisy.push(method); return json({ dodane: 1, pominiete: 0 }); }
    if (nazwa === 'profiles') return json({ id: new URL(url).searchParams.get('id').slice(3), household_id: 'h' });
    return json(nazwa === 'hmac' ? { hmac: ['f'] } : []);
  }));
  const { container } = render(<CSVImport osoby={['Ala']} />);
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File([WYCIAG], 'w.csv', { type: 'text/csv' })] } });
  await screen.findByText('Dopasuj kolumny do pól');
  fireEvent.change(screen.getByDisplayValue('— Wybierz osobę —'), { target: { value: 'Ala' } });
  fireEvent.click(screen.getByText('Zapisz do kolejki →'));
  if (wisi) {
    await vi.waitFor(() => expect(wstrzymane[wisi]).toBeTypeOf('function'));
    zaloguj('B');
    await act(async () => { wstrzymane[wisi](); });
    expect(await screen.findByRole('alert')).toHaveTextContent('zmieniło się zalogowane konto');
  } else {
    await screen.findByText('Wyciąg w kolejce');
  }
  expect(zapisy).toHaveLength(ile);
});
