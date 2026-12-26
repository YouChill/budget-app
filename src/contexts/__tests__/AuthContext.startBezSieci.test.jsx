import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// Start z wygasłym tokenem (#258) na prawdziwym kliencie supabase-js i naszym
// `fetch`: o wyniku decyduje to, co biblioteka robi z odpowiedzią. Moduły są
// wczytywane w każdym teście od nowa, bo auth-js zaczyna przy ich wczytaniu.
const przeladowania = vi.hoisted(() => ({ ile: 0 }));
vi.mock('../../lib/przeladowanie', () => ({ przeladujStrone: () => { przeladowania.ile++; } }));

const KLUCZ = 'sb-atrapa-auth-token';
const LISTY = { kategorie: { Wydatek: { Dom: [] } }, osoby: ['Ala'] };
const teraz = () => Math.floor(Date.now() / 1000);
const sesja = (id, zaIle = 3600, nr = 1) => ({
  access_token: `t-${id}-${nr}`, token_type: 'bearer', expires_in: 3600, expires_at: teraz() + zaIle,
  refresh_token: `r-${id}-${nr}`, user: { id, email: `${id}@test.invalid`, user_metadata: {}, app_metadata: {} },
});
const zapisz = (s) => localStorage.setItem(KLUCZ, JSON.stringify(s));
const zapisana = () => JSON.parse(localStorage.getItem(KLUCZ));
const odp = (status, tresc) => new Response(typeof tresc === 'string' ? tresc : JSON.stringify(tresc), { status });
const siecPada = async () => { throw new TypeError('Failed to fetch'); };
const wisi = (_, { signal }) => new Promise((ok, zle) => signal.addEventListener('abort', () => zle(signal.reason)));
const ODMOWA = () => odp(400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token: Refresh Token Not Found' });

let auth, serwer, onLine, modul;
const minie = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));
const odswiezen = () => serwer.mock.calls.filter(([url]) => String(url).includes('grant_type=refresh_token')).length;
const sieci = (jest) => { onLine = jest; window.dispatchEvent(new Event(jest ? 'online' : 'offline')); };

async function start() {
  vi.resetModules();
  vi.stubEnv('VITE_SUPABASE_URL', 'https://atrapa.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'atrapa');
  const { AuthProvider, useAuth } = await import('../AuthContext');
  modul = {
    ...await import('../../lib/supabase'), ...await import('../../lib/odswiezanieTokenu'),
    ...await import('../../lib/wlasciciel'), ...await import('../../services/offlineQueue'), api: await import('../../services/api'),
  };
  const { useOffline } = await import('../../hooks/useOffline');
  function Sonda() {
    const stan = useAuth();
    const { isOffline } = useOffline();
    auth = stan; // eslint-disable-line react-hooks/globals -- podgląd stanu dla testu
    return <p>{stan.isLoading ? 'ładowanie' : stan.user ? `${stan.user.id} ${isOffline ? 'offline' : 'online'}` : 'logowanie'}</p>;
  }
  render(<AuthProvider><Sonda /></AuthProvider>);
}
const widac = (tekst) => expect(screen.getByText(tekst)).toBeInTheDocument();

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  przeladowania.ile = 0;
  onLine = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine);
  for (const m of ['warn', 'error']) vi.spyOn(console, m).mockImplementation(() => {});
  serwer = vi.fn(siecPada);
  vi.stubGlobal('fetch', serwer);
  zapisz(sesja('A', -7200));
  localStorage.setItem('budzet_slowniki', JSON.stringify({ osoba: 'A', ...LISTY }));
});
afterEach(async () => {
  cleanup();
  // Czekające odświeżenie nasłuchuje na window, które testy dzielą.
  localStorage.clear();
  modul.sprawdzOdswiezanie();
  await vi.advanceTimersByTimeAsync(50);
  await modul.supabase.auth.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('otwarcie', () => {
  it('bez sieci: od razu jako zapisana osoba, bez żądań i bez limitu dni', async () => {
    onLine = false;
    zapisz(sesja('A', -400 * 86400));
    await start();
    widac('A offline');
    await minie(3600_000);
    widac('A offline');
    expect(serwer).not.toHaveBeenCalled();
    expect(localStorage.getItem('budzet_slowniki')).not.toBeNull();
  });

  it.each([['pada', siecPada], ['wisi', wisi]])('sieć bez internetu, żądanie %s: po 1,5 s', async (_, odpowiada) => {
    serwer.mockImplementation(odpowiada);
    await start();
    widac('ładowanie');
    await minie(1500);
    widac('A offline');
    expect(zapisana().user.id).toBe('A');
  });

  it('serwer odpowiada od razu: bez stanu pośredniego', async () => {
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    await start();
    await minie(10);
    widac('A online');
    expect(odswiezen()).toBe(1);
  });

  it('ważny token: jak dotąd, bez odświeżania', async () => {
    zapisz(sesja('A'));
    await start();
    await minie(10);
    widac('A online');
    expect(serwer).not.toHaveBeenCalled();
  });

  it.each([['brak sesji', null], ['uszkodzona sesja', '{"user":'], ['sesja bez osoby', '{"access_token":"x","refresh_token":"y","expires_at":1}']])(
    '%s: logowanie', async (_, wpis) => {
      if (wpis) localStorage.setItem(KLUCZ, wpis); else localStorage.removeItem(KLUCZ);
      onLine = false;
      await start();
      await minie(40_000);
      widac('logowanie');
    });

  it('link z e-maila: zapisana osoba się nie pokazuje', async () => {
    window.history.replaceState(null, '', '/#access_token=x&refresh_token=y&expires_in=3600&token_type=bearer&type=recovery');
    serwer.mockImplementation(wisi);
    await start();
    await minie(5000);
    widac('ładowanie');
    expect(auth.isRecoveringPassword).toBe(true);
  });
});

describe('bez tokenu nic nie wychodzi', () => {
  it('odczyt i zapis kończą się od razu, bez żądania', async () => {
    onLine = false;
    await start();
    onLine = true; // „sieć”, ale token jeszcze stary
    await expect(modul.api.addTransakcja({ kwota: 1 })).rejects.toMatchObject({ brakSesji: true });
    await expect(modul.api.potwierdzAutora('A')).rejects.toMatchObject({ brakSesji: true });
    expect(serwer).not.toHaveBeenCalled();
    expect(modul.biezacyUzytkownik()).toBe('A');
    expect(modul.biezacyToken()).toBeNull();
  });
});

describe('powrót sieci', () => {
  it('jedno odświeżenie, potem zwykła praca z nowym tokenem', async () => {
    onLine = false;
    await start();
    await minie(600_000);
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    sieci(true);
    await minie(10);
    widac('A online');
    expect(odswiezen()).toBe(1);
    expect(modul.biezacyToken()).toBe('t-A-2');
    await minie(120_000);
    expect(odswiezen()).toBe(1);
  });

  it('żądanie wiszące sprzed powrotu sieci nie wstrzymuje nowego', async () => {
    serwer.mockImplementation(wisi);
    await start();
    await minie(5000);
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    sieci(true);
    await minie(10);
    widac('A online');
  });

  it('serwer długo milczy: coraz rzadsze próby, najwyżej co minutę', async () => {
    await start();
    await minie(3600_000);
    widac('A offline');
    expect(odswiezen()).toBeGreaterThan(50);
    expect(odswiezen()).toBeLessThan(70);
  });

  it('seria powrotów do karty nie zalewa serwera', async () => {
    await start();
    for (let i = 0; i < 100; i++) {
      window.dispatchEvent(new Event('focus'));
      await minie(100);
    }
    expect(odswiezen()).toBeLessThanOrEqual(6); // 10 s, najwyżej co 2 s
  });

  it('przejście na nową wersję (#196) wstrzymuje tylko żądanie w drodze, nie czekanie', async () => {
    let saNiezapisane;
    serwer.mockImplementation(wisi);
    await start();
    ({ saNiezapisane } = await import('../../lib/niezapisane'));
    await minie(1600);
    expect(saNiezapisane()).toBe(true); // żądanie w drodze: przerwane mogłoby zakończyć sesję
    serwer.mockImplementation(siecPada);
    await minie(20_000);
    expect(saNiezapisane()).toBe(false);
  });
});

describe('odpowiedź serwera', () => {
  it.each([
    ['nieznany token', ODMOWA],
    ['starszy format', () => odp(400, { code: 400, error_code: 'session_expired', msg: 'Session Expired' })],
    ['usunięta sesja', () => odp(403, { code: 'session_not_found', message: 'x' })],
    ['zablokowane konto', () => odp(400, { code: 'user_banned', message: 'x' })],
  ])('odmowa (%s): logowanie z powodem, niewysłane zmiany zostają pod swoją osobą', async (_, odmowa) => {
    onLine = false;
    await start();
    modul.addToQueue({ action: 'deleteTransakcja', userId: 'A', payload: { id: 'x' } });
    serwer.mockImplementation(async () => odmowa());
    sieci(true);
    await minie(10);
    widac('logowanie');
    expect(auth.sessionExpired).toBe(true);
    expect(zapisana()).toBeNull();
    expect(localStorage.getItem('budzet_slowniki')).toBeNull();
    expect(modul.getQueuedOperations('A')).toHaveLength(1);
    expect(modul.getQueuedOperations('B')).toHaveLength(0);
    await minie(120_000);
    expect(odswiezen()).toBe(1);
  });

  it.each([
    ['500', () => odp(500, { code: 'unexpected_failure', message: 'x' })],
    ['540, wstrzymany projekt', () => odp(540, { message: 'x' })],
    ['429', () => odp(429, { code: 'over_request_rate_limit', message: 'x' })],
    ['409, równoczesne odświeżenie', () => odp(409, { code: 'conflict', message: 'x' })],
    ['401 z bramki', () => odp(401, { message: 'Invalid API key' })],
    ['403 ze stroną pośrednika', () => odp(403, '<html>Zaloguj się do Wi-Fi</html>')],
    ['200 ze stroną pośrednika', () => odp(200, '<html>Zaloguj się do Wi-Fi</html>')],
  ])('%s to nie odmowa: sesja zostaje, a po powrocie serwera wszystko działa', async (_, blad) => {
    serwer.mockImplementation(async () => blad());
    await start();
    await minie(40_000);
    widac('A offline');
    expect(zapisana().refresh_token).toBe('r-A-1');
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    await minie(130_000);
    widac('A online');
  });

  it('po 429 minuta ciszy, także mimo powrotów do karty', async () => {
    serwer.mockImplementation(async () => odp(429, { code: 'over_request_rate_limit' }));
    await start();
    for (let i = 0; i < 19; i++) {
      await minie(3000);
      window.dispatchEvent(new Event('focus'));
    }
    expect(odswiezen()).toBe(1);
  });

  it('w działającej aplikacji 429 też nie wylogowuje', async () => {
    zapisz(sesja('A'));
    await start();
    await minie(10);
    serwer.mockImplementation(async () => odp(429, { code: 'over_request_rate_limit' }));
    await minie(3700_000);
    widac('A online');
    expect(zapisana().refresh_token).toBe('r-A-1');
  });
});

// Reguły ponownego użycia z dokumentacji Supabase (User sessions): zużyty token
// działa, dopóki jest rodzicem aktywnego; starszy kończy całą sesję.
describe('ponowne użycie tokenu', () => {
  const serwerZRotacja = () => {
    let aktywny = 1;
    let koniec = false;
    const stan = { zgub: 0 };
    serwer.mockImplementation(async (_, { body }) => {
      const nr = Number(JSON.parse(body).refresh_token.split('-')[2]);
      if (koniec || nr < aktywny - 1) { koniec = true; return ODMOWA(); }
      if (nr === aktywny) aktywny++;
      if (stan.zgub-- > 0) throw new TypeError('Failed to fetch');
      return odp(200, sesja('A', 3600, aktywny));
    });
    return stan;
  };

  it('odpowiedź zginęła kilka razy, potem tydzień bez sieci: sesja wraca bez logowania', async () => {
    serwerZRotacja().zgub = 3;
    await start();
    await minie(7000);
    sieci(false);
    await minie(7 * 86400_000);
    expect(odswiezen()).toBe(3);
    sieci(true);
    await minie(10);
    widac('A online');
    expect(zapisana().refresh_token).toBe('r-A-2');
  });

  it('to samo w działającej aplikacji', async () => {
    zapisz(sesja('A'));
    await start();
    await minie(10);
    serwerZRotacja().zgub = 1;
    await minie(3600_000);
    widac('A online');
    expect(zapisana().refresh_token).toBe('r-A-2');
  });
});

describe('blokada między kartami', () => {
  let zwolnij, prosby;
  // Blokadę ma inna karta, dopóki test jej nie zwolni.
  beforeEach(() => {
    prosby = 0;
    const cudza = new Promise(ok => { zwolnij = ok; });
    navigator.locks = {
      request: (_, { signal }, fn) => {
        prosby++;
        return new Promise((ok, zle) => {
          signal.addEventListener('abort', () => zle(signal.reason));
          cudza.then(() => { if (!signal.aborted) ok(fn()); });
        });
      },
    };
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 3)));
  });
  afterEach(() => { delete navigator.locks; });

  it('start: token odświeżyła inna karta, ta nie wysyła starego', async () => {
    await start();
    await minie(1500);
    widac('A offline');
    zapisz(sesja('A', 3600, 2)); // zanim dotrze jakiekolwiek zdarzenie
    zwolnij();
    await minie(100);
    widac('A online');
    expect(prosby).toBe(1);
    expect(serwer).not.toHaveBeenCalled();
    expect(modul.biezacyToken()).toBe('t-A-2');
  });

  it('działająca aplikacja: tak samo', async () => {
    zapisz(sesja('A', 300));
    await start();
    await minie(170_000);
    expect(prosby).toBe(0);
    await minie(20_000); // odświeża w 180. sekundzie
    expect(prosby).toBe(1);
    zapisz(sesja('A', 3600, 2));
    zwolnij();
    await minie(100);
    expect(serwer).not.toHaveBeenCalled();
    expect(await modul.api.potwierdzAutora('A')).toBe('t-A-2');
    expect(zapisana().refresh_token).toBe('r-A-2');
  });

  it('karta, która zasnęła z blokadą, wstrzymuje najwyżej na limit próby', async () => {
    await start();
    await minie(14_000);
    expect(serwer).not.toHaveBeenCalled();
    await minie(2000);
    widac('A online');
  });

  it('wylogowanie nie czeka na blokadę', async () => {
    await start();
    await minie(1500);
    await act(() => auth.logout());
    widac('logowanie');
    zwolnij();
    await minie(60_000);
    expect(localStorage.length).toBe(0);
  });
});

it('próg, od którego start czeka na nowy token, jest ten sam co w auth-js', async () => {
  serwer.mockImplementation(wisi);
  zapisz(sesja('A', 95));
  await start();
  await minie(1);
  widac('A online'); // biblioteka oddała sesję, my na nic nie czekamy
  expect(modul.sesjaBezTokenu()).toBeNull();

  cleanup();
  await modul.supabase.auth.dispose();
  zapisz(sesja('A', 85));
  await start();
  await minie(1);
  widac('ładowanie');
  expect(modul.sesjaBezTokenu()).not.toBeNull();
});

describe('wylogowanie bez sieci', () => {
  it('kończy dostęp od razu i nic nie wysyła, także po powrocie sieci', async () => {
    onLine = false;
    await start();
    await act(() => auth.logout()); // nie czeka na odświeżenie
    widac('logowanie');
    expect(auth.sessionExpired).toBe(false);
    expect(localStorage.length).toBe(0);
    sieci(true);
    await minie(120_000);
    expect(serwer).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('wygasły token nie idzie też do /logout, gdy sieć niby jest', async () => {
    await start();
    await minie(1500);
    await act(() => auth.logout());
    await minie(60_000);
    expect(serwer.mock.calls.filter(([url]) => String(url).includes('/logout'))).toHaveLength(0);
  });

  it('odświeżenie wysłane przed wylogowaniem nie rusza następnej osoby', async () => {
    serwer.mockImplementation(wisi);
    await start();
    await minie(1500);
    await act(() => auth.logout()); // przerywa je i nie czeka
    zapisz(sesja('B'));
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    sieci(true);
    await minie(60_000);
    expect(zapisana().user.id).toBe('B');
  });
});

describe('druga karta', () => {
  const zInnejKarty = (nazwa, s) => act(async () => {
    if (s) zapisz(s); else localStorage.removeItem(KLUCZ);
    if (!nazwa) window.dispatchEvent(new Event('storage')); // zdarzenia mogą przyjść w dowolnej kolejności
    else await modul.supabase.auth._notifyAllSubscribers(nazwa, s, false);
  });
  beforeEach(async () => {
    onLine = false;
    await start();
  });

  it.each([['SIGNED_OUT'], [null]])('wylogowanie (zdarzenie: %s) kończy dostęp i tu', async (nazwa) => {
    await zInnejKarty(nazwa, null);
    await minie(10);
    widac('logowanie');
    expect(localStorage.length).toBe(0);
  });

  it('token odświeżony tam działa i tu, bez drugiego odświeżenia', async () => {
    await zInnejKarty('TOKEN_REFRESHED', sesja('A', 3600, 2));
    await minie(10);
    expect(modul.czyBezTokenu()).toBe(false);
    expect(modul.biezacyToken()).toBe('t-A-2');
    expect(await modul.api.potwierdzAutora('A')).toBe('t-A-2'); // getSession() już nie czeka
    expect(odswiezen()).toBe(0);
  });

  it('inna osoba: jedno przeładowanie, jej sesja zostaje', async () => {
    await zInnejKarty('SIGNED_IN', sesja('B'));
    await minie(10);
    widac('ładowanie');
    expect(przeladowania.ile).toBe(1);
    expect(zapisana().user.id).toBe('B');
  });
});

describe('zła godzina w urządzeniu', () => {
  // Serwer ma czas przesunięty względem urządzenia o `o` sekund.
  const zZegarem = async (o) => {
    let nr = 1;
    serwer.mockImplementation(async (url) => (String(url).includes('/token')
      ? odp(200, sesja('A', 3600 + o, ++nr)) : odp(200, { id: 'A', household_id: 'dom' })));
    await start();
    await minie(10);
    widac('A online');
  };

  it('zegar 5 h do przodu: nowy token wystarcza na wiele zapytań', async () => {
    await zZegarem(-5 * 3600);
    for (let i = 0; i < 20; i++) await modul.api.potwierdzAutora('A');
    expect(odswiezen()).toBe(1);
  });

  it('zegar 5 h do tyłu: token odświeża się, zanim naprawdę wygaśnie', async () => {
    await zZegarem(5 * 3600);
    expect(zapisana().expires_at - teraz()).toBeLessThanOrEqual(3600);
    await minie(3600_000);
    expect(odswiezen()).toBe(2);
  });
});
