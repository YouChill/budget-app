import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';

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

describe('link do zmiany hasła z ważną sesją innej osoby', () => {
  const LINK = '/#access_token=x&refresh_token=y&expires_in=3600&token_type=bearer&type=recovery';
  beforeEach(() => {
    zapisz(sesja('A'));
    window.history.replaceState(null, '', LINK);
  });

  it.each([['wygasł', async () => odp(403, { code: 'bad_jwt', message: 'x' })], ['serwer nie odpowiada', siecPada]])(
    '%s: bez formularza, bo hasło dostałaby osoba zalogowana wcześniej', async (_, odpowiada) => {
      serwer.mockImplementation(odpowiada);
      await start();
      await minie(40_000);
      widac('A online');
      expect(auth.isRecoveringPassword).toBe(false);
    });

  it('działa: formularz dla osoby z linku', async () => {
    serwer.mockImplementation(async () => odp(200, sesja('B').user));
    await start();
    await minie(10);
    widac('B online');
    expect(auth.isRecoveringPassword).toBe(true);
    expect(window.location.hash).toBe('');
  });
});

describe('link z błędem w adresie (#272)', () => {
  const BLAD = 'error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid';

  it.each([['fragment', `/prad?rok=2026#${BLAD}`], ['zapytanie', `/prad?rok=2026&${BLAD}`]])(
    'bez sieci, %s: od razu zapisana osoba, a adres zostaje bez błędu', async (_, adres) => {
      window.history.replaceState({ idx: 3 }, '', adres);
      onLine = false;
      await start();
      widac('A offline');
      await minie(60_000);
      widac('A offline');
      expect(window.location.pathname + window.location.search + window.location.hash).toBe('/prad?rok=2026');
      expect(window.history.state).toEqual({ idx: 3 });
    });

  it('bez zapisanej sesji: logowanie, bez formularza nowego hasła', async () => {
    window.history.replaceState(null, '', `/#${BLAD}&type=recovery`);
    localStorage.clear();
    await start();
    await minie(10);
    widac('logowanie');
    expect(auth.isRecoveringPassword).toBe(false);
  });

  it('token w adresie zostaje, choć obok jest błąd', async () => {
    window.history.replaceState(null, '', `/#access_token=x&refresh_token=y&expires_in=3600&token_type=bearer&${BLAD}`);
    serwer.mockImplementation(wisi);
    await start();
    expect(window.location.hash).toContain('access_token=x');
  });

  it('dwa ukośniki na początku ścieżki nie psują startu', async () => {
    window.history.replaceState(null, '', `${window.location.origin}//prad#${BLAD}`);
    onLine = false;
    await start();
    widac('A offline');
    expect(window.location.href).toBe(`${window.location.origin}//prad`);
  });

  it('inny fragment adresu zostaje', async () => {
    window.history.replaceState(null, '', '/prad#errorbar');
    await start();
    expect(window.location.hash).toBe('#errorbar');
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

  it('„Spróbuj ponownie” (sprawdzOdswiezanie) nie czeka do końca odstępu', async () => {
    await start();
    await minie(35_000); // po 5. próbie następna byłaby za 32 s
    const przed = odswiezen();
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    modul.sprawdzOdswiezanie();
    await minie(10);
    expect(odswiezen()).toBe(przed + 1);
    widac('A online');
  });

  it('ukryta karta nie próbuje, a po powrocie od razu', async () => {
    await start();
    await minie(1500);
    const ukryta = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await minie(3600_000);
    window.dispatchEvent(new Event('focus'));
    await minie(10);
    expect(odswiezen()).toBe(1);
    ukryta.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await minie(10);
    expect(odswiezen()).toBe(2);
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
    ['najstarszy format', () => odp(400, { error: 'invalid_grant', error_description: 'x' })],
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
    ['408', () => odp(408, { code: 'request_timeout', message: 'x' })],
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
    widac('A offline'); // stary token już nie działa, nowego jeszcze nie ma
    expect(zapisana().refresh_token).toBe('r-A-1');
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
    await minie(130_000);
    widac('A online');
  });
});

// Token wygasa w otwartej aplikacji (#271).
describe('otwarta aplikacja', () => {
  const nowyToken = () => serwer.mockImplementation(async () => odp(200, sesja('A', 3600, 2)));
  const otworz = async (zaIle = 300) => {
    zapisz(sesja('A', zaIle));
    await start();
    await minie(10);
    widac('A online');
  };

  // Czas bez sieci liczony od chwili, gdy auth-js próbuje odświeżyć token (180. s).
  it.each([3, 20, 45, 75, 100, 3600])('powrót sieci po %i s od razu odświeża token, raz', async (s) => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(s * 1000);
    expect(serwer).not.toHaveBeenCalled();
    nowyToken();
    sieci(true);
    await minie(10);
    widac('A online');
    expect(modul.czyBezTokenu()).toBe(false);
    expect(await modul.api.potwierdzAutora('A')).toBe('t-A-2');
    await minie(120_000);
    expect(odswiezen()).toBe(1);
  });

  it('auth-js zaczął próby, gdy sieć padała: jej powrót też budzi od razu', async () => {
    await otworz();
    serwer.mockImplementation(siecPada);
    await minie(209_000); // seria nieudanych prób, potem minuta zapamiętanego błędu
    sieci(false);
    await minie(120_000);
    const przed = odswiezen();
    nowyToken();
    sieci(true);
    await minie(10);
    widac('A online');
    expect(odswiezen()).toBe(przed + 1);
  });

  it('dopóki serwer nie wyda tokenu, działa jak bez sieci, a sesja zostaje', async () => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(200_000);
    sieci(true); // sieć jest, serwer logowania nie odpowiada
    await minie(60_000);
    widac('A offline');
    await expect(modul.api.potwierdzAutora('A')).rejects.toMatchObject({ brakSesji: true });
    nowyToken();
    act(() => modul.sprawdzOdswiezanie()); // „Spróbuj ponownie”
    await minie(2000);
    widac('A online');
  });

  it('jedna nieudana próba nie przełącza w tryb bez sieci', async () => {
    await otworz();
    serwer.mockImplementation(siecPada);
    await minie(266_000);
    let ile = 0;
    serwer.mockImplementation(async () => { if (++ile === 1) throw new TypeError('x'); return odp(200, sesja('A', 3600, 2)); });
    const przelaczenia = [];
    modul.poZmianieTokenu(() => przelaczenia.push(modul.czyBezTokenu()));
    const token = modul.api.potwierdzAutora('A');
    await minie(10_000);
    expect(await token).toBe('t-A-2');
    expect(ile).toBe(2);
    expect(przelaczenia).toEqual([]);
    expect(modul.biezacyToken()).toBe('t-A-2');
  });

  it('zapis, który czekał na token, kończy się błędem i nie wychodzi po powrocie sieci', async () => {
    await otworz();
    const zapisy = () => serwer.mock.calls.filter(([url]) => String(url).includes('/transakcje')).length;
    serwer.mockImplementation(async () => odp(200, { id: 'A', household_id: 'dom' }));
    await modul.api.getUserProfile(); // profil w pamięci: zapis pyta o sesję tuż przed wysłaniem
    serwer.mockImplementation(siecPada);
    await minie(266_000); // przed końcem minutowej przerwy auth-js nie pyta serwera
    const wynik = modul.db.budzet.from('transakcje').insert({ id: 'x' });
    const zlapany = wynik.then(w => w.error, e => e);
    sieci(false);
    await minie(1000);
    expect(modul.czyNieWyszlo(await zlapany)).toBe(true); // dodanie z formularza pójdzie do kolejki
    nowyToken();
    sieci(true);
    await minie(120_000);
    widac('A online');
    expect(zapisy()).toBe(0);
  });

  describe('serwer odrzuca sesję, gdy zapis czeka na token (#278)', () => {
    const pelna = { id: 't1', data: '2026-11-02', typ: 'Wydatek', kwota: 40, kategoria: 'Dom', podkategoria: null, osoba: 'Ala', komentarz: null };
    const akcje = [
      ['dodanie', (h) => h.addTransaction({ ...pelna, id: 'n1' }), 'addTransakcja'],
      ['edycja', (h) => h.editTransaction({ ...pelna, podstawa: null, zListy: pelna }, { ...pelna, kwota: 50 }), 'updateTransakcja'],
      ['usunięcie', (h) => h.deleteTransaction('t1'), 'deleteTransakcja'],
    ];
    const doDanych = () => serwer.mock.calls.filter(([url]) => String(url).includes('/rest/v1/')).length;
    // Urządzenie spało: token wygasł, a kliknięcie jest pierwsze po przebudzeniu.
    const kliknijZWygaslym = async (akcja, { profil }) => {
      await otworz();
      if (profil) {
        serwer.mockImplementation(async () => odp(200, { id: 'A', household_id: 'dom' }));
        await modul.api.getUserProfile();
      }
      serwer.mockClear();
      let odpowiedz;
      serwer.mockImplementation((...z) => new Promise((ok, zle) => { odpowiedz = ok; wisi(...z).catch(zle); }));
      vi.setSystemTime(Date.now() + 400_000);
      const { useTransactionActions } = await import('../../hooks/useTransactionActions');
      const addToast = vi.fn();
      const nic = () => {};
      const { result } = renderHook(() => useTransactionActions({
        isOffline: false, userId: 'A', transakcje: [pelna], setTransakcje: nic, refresh: async () => {},
        refreshPendingCount: nic, wyslijKolejke: nic, onUsuwana: nic, addToast,
      }));
      let wynik;
      act(() => { wynik = akcja(result.current); });
      await minie(100);
      return { wynik, addToast, odpowiedz: (o) => odpowiedz(o) };
    };

    it.each(akcje.flatMap(([n, a, r]) => [[n, 'profil w pamięci', a, r, true], [n, 'bez profilu', a, r, false]]))('%s (%s): do niewysłanych tej osoby, bez żądania do danych', async (_, _p, akcja, rodzaj, profil) => {
      const { wynik, addToast, odpowiedz } = await kliknijZWygaslym(akcja, { profil });
      odpowiedz(ODMOWA());
      await minie(500); // edycja czeka też na kolejkę: jsdom nie ma Web Locks
      expect(await wynik).toBe(true);
      widac('logowanie');
      expect(doDanych()).toBe(0);
      expect(modul.getQueuedOperations().map(op => [op.action, op.userId])).toEqual([[rodzaj, 'A']]);
      expect(addToast).not.toHaveBeenCalled();
    });

    it('żądanie czekające już po sprawdzeniu osoby nie wychodzi bez logowania', async () => {
      const { wynik, odpowiedz } = await kliknijZWygaslym(() => modul.db.budzet.from('transakcje').insert({ id: 'x' }).then(w => w.error), { profil: true });
      odpowiedz(ODMOWA());
      await minie(100);
      expect(modul.czyNieWyszlo(await wynik)).toBe(true);
      expect(doDanych()).toBe(0);
    });

    it.each(akcje)('%s i „Wyloguj” w trakcie czekania: nic nie zostaje na urządzeniu', async (_, akcja) => {
      const { wynik } = await kliknijZWygaslym(akcja, { profil: true });
      await act(() => auth.logout());
      await minie(100);
      expect(await wynik).toBe(false);
      expect(doDanych()).toBe(0);
      expect(localStorage.length).toBe(0);
    });
  });

  // Token bliski wygaśnięcia, sieć jest, a serwer logowania milczy.
  const czekaNaMilczacy = async () => {
    await otworz();
    serwer.mockImplementation(siecPada);
    await minie(266_000);
    serwer.mockImplementation(wisi);
    const wynik = modul.supabase.auth.getSession().then(() => 'sesja', e => e.name);
    await minie(1000);
    expect(modul.czyBezTokenu()).toBe(false);
    return { wynik };
  };

  it('sieć znika w trakcie próby: od razu „bez tokenu”, także dla czekających', async () => {
    const { wynik } = await czekaNaMilczacy();
    act(() => sieci(false));
    expect(modul.czyBezTokenu()).toBe(true);
    expect(await wynik).toBe('BezTokenu');
  });

  it('próby przerwane powrotem do aplikacji nie liczą się jako nieudane', async () => {
    await czekaNaMilczacy();
    for (let i = 0; i < 4; i++) {
      await minie(2500);
      window.dispatchEvent(new Event('focus'));
    }
    await minie(10);
    expect(modul.czyBezTokenu()).toBe(false);
  });

  it('getSession() w stanie „bez tokenu” kończy się od razu, a po odpowiedzi nie zostawia słuchacza', async () => {
    await otworz();
    const dodane = vi.spyOn(Set.prototype, 'add');
    const usuniete = vi.spyOn(Set.prototype, 'delete');
    await modul.supabase.auth.getSession();
    await minie(1);
    const funkcje = (szpieg) => szpieg.mock.calls.map(([f]) => f).filter(f => typeof f === 'function');
    expect(funkcje(dodane)).toHaveLength(1);
    expect(funkcje(usuniete)).toEqual(funkcje(dodane));

    act(() => modul.ustawBezTokenu(true));
    const zegarStoi = Promise.race([modul.supabase.auth.getSession().catch(e => e), Promise.resolve().then(() => new Promise(ok => { setTimeout(ok, 1, 'czeka'); }))]);
    await minie(1);
    expect(modul.czyNieWyszlo(await zegarStoi)).toBe(true);
  });

  it('sesja innej osoby w pamięci nie kończy stanu „bez tokenu”', async () => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(200_000);
    zapisz(sesja('B')); // zanim dotrze zdarzenie z drugiej karty
    sieci(true);
    await minie(10);
    expect(modul.czyBezTokenu()).toBe(true);
    expect(przeladowania.ile).toBe(0);
  });

  it('po wygaśnięciu stan „bez tokenu” kończy dopiero zapisana nowa sesja', async () => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(200_000);
    let wtedy;
    modul.poZmianieTokenu(() => { if (!modul.czyBezTokenu()) wtedy ??= zapisana()?.refresh_token; });
    nowyToken();
    sieci(true);
    await minie(10);
    expect(wtedy).toBe('r-A-2');
  });

  it('token odświeżyła inna karta, zanim dotarło jej zdarzenie', async () => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(200_000);
    widac('A offline');
    zapisz(sesja('A', 3600, 2));
    sieci(true);
    await minie(10);
    widac('A online');
    expect(odswiezen()).toBe(0);
  });

  it('odmowa przed wygaśnięciem: token działa do końca, potem logowanie z powodem', async () => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(20_000);
    serwer.mockImplementation(async () => ODMOWA());
    sieci(true);
    await minie(10);
    widac('A online');
    await minie(150_000);
    widac('logowanie');
    expect(auth.sessionExpired).toBe(true);
  });

  it('wylogowanie nie czeka na sieć i niczego później nie wysyła', async () => {
    await otworz();
    await minie(179_000);
    sieci(false);
    await minie(200_000);
    await act(() => auth.logout());
    widac('logowanie');
    nowyToken();
    sieci(true);
    await minie(120_000);
    expect(serwer).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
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
  let zwolnij, prosby, poBlokadzie;
  // Blokadę ma inna karta, dopóki test jej nie zwolni.
  beforeEach(() => {
    prosby = 0;
    const cudza = new Promise(ok => { zwolnij = ok; });
    navigator.locks = {
      request: (_, { signal }, fn) => {
        prosby++;
        return new Promise((ok, zle) => {
          signal.addEventListener('abort', () => zle(signal.reason));
          cudza.then(() => { if (!signal.aborted) ok(fn().then(() => { poBlokadzie = zapisana().refresh_token; })); });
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

  it('zwalnia blokadę dopiero po zapisaniu nowej sesji, także powolnym', async () => {
    const czytaj = Response.prototype.json;
    vi.spyOn(Response.prototype, 'json').mockImplementation(async function wolno() {
      await new Promise(ok => { setTimeout(ok, 200); });
      return czytaj.call(this);
    });
    zwolnij();
    await start();
    await minie(1400);
    widac('A online');
    expect(poBlokadzie).toBe('r-A-3');
  });

  it.each([
    ['odrzuca', async () => { throw new DOMException('x', 'SecurityError'); }],
    ['rzuca', () => { throw new DOMException('x', 'SecurityError'); }],
  ])('przeglądarka %s prośbę o blokadę: odświeża bez niej, raz', async (_, request) => {
    navigator.locks = { request };
    await start();
    await minie(10);
    widac('A online');
    expect(odswiezen()).toBe(1);
  });

  it('przerwane czekanie na blokadę nie wysyła żądania (#273)', async () => {
    zapisz(sesja('A', 300));
    await start();
    await minie(10);
    sieci(false);
    await minie(400_000);
    sieci(true);
    await minie(10);
    expect(prosby).toBe(1);
    await minie(5000);
    window.dispatchEvent(new Event('focus')); // przerywa czekanie i prosi od nowa
    await minie(10);
    expect(prosby).toBe(2);
    expect(serwer).not.toHaveBeenCalled();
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
    expect(modul.czyBezTokenu()).toBe(false);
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

  it.each([[-5], [5]])('zwykłe logowanie, serwer przesunięty o %i h: ważność według urządzenia', async (h) => {
    localStorage.clear();
    serwer.mockImplementation(async () => odp(200, sesja('A', 3600 + h * 3600)));
    await start();
    await minie(10);
    await act(() => auth.signIn('a@test.invalid', 'haslo-testowe'));
    expect(zapisana().expires_at - teraz()).toBe(3600);
  });

  it('zegar 5 h do tyłu: token odświeża się, zanim naprawdę wygaśnie', async () => {
    await zZegarem(5 * 3600);
    expect(zapisana().expires_at - teraz()).toBeLessThanOrEqual(3600);
    await minie(3600_000);
    expect(odswiezen()).toBe(2);
  });
});

// Token wydany przy zegarze spieszącym się, potem zegar poprawiono: urządzenie
// uważa go za ważny jeszcze długo po tym, jak wygasł na serwerze.
describe('serwer mówi, że token wygasł, a urządzenie, że nie', () => {
  const WYGASL = () => odp(401, { code: 'PGRST303', message: 'JWT expired' });
  const wierszy = () => serwer.mock.calls.filter(([url, o]) => String(url).includes('/transakcje') && o.method === 'POST').length;
  const tokenZ = (o) => new Headers(o.headers).get('authorization');
  let zapisane, auth401;
  // `auth401(nr)`: odpowiedź na n-te odświeżenie.
  beforeEach(async () => {
    zapisane = [];
    auth401 = async () => odp(200, sesja('A', 3600, 2));
    zapisz(sesja('A', 86400));
    serwer.mockImplementation(async (url, o) => {
      if (String(url).includes('/token')) return auth401();
      if (String(url).includes('/logout')) return new Response(null, { status: 204 });
      if (tokenZ(o) !== 'Bearer t-A-2') return WYGASL();
      if (String(url).includes('/profiles')) return odp(200, { id: 'A', household_id: 'dom' });
      if (o.method === 'POST') zapisane.push(JSON.parse(o.body));
      return odp(201, { id: 'x' });
    });
    await start();
    await minie(10);
    widac('A online');
  });
  const dodaj = () => {
    const wynik = modul.api.addTransakcja({ id: 'x', kwota: 1 }).then(v => ({ v }), blad => ({ blad }));
    return wynik;
  };

  it('jedno odświeżenie, zapis raz, bez logowania', async () => {
    const wynik = dodaj();
    await minie(100);
    expect((await wynik).v).toMatchObject({ success: true });
    expect(odswiezen()).toBe(1);
    expect(zapisane).toHaveLength(1);
    widac('A online');
  });

  it('token wygasa między profilem a zapisem: zapis ponowiony raz', async () => {
    const zwykly = serwer.getMockImplementation();
    serwer.mockImplementation(async (url, o) => (String(url).includes('/profiles') ? odp(200, { id: 'A', household_id: 'dom' }) : zwykly(url, o)));
    const wynik = dodaj();
    await minie(100);
    expect((await wynik).v).toMatchObject({ success: true });
    expect(wierszy()).toBe(2); // odrzucony przez serwer i ponowiony
    expect(zapisane).toHaveLength(1);
  });

  it('kilka żądań naraz, także spóźnione, dzieli jedno odświeżenie', async () => {
    const { db } = modul;
    let spoznione;
    const zwykly = serwer.getMockImplementation();
    serwer.mockImplementation((url, o) => (String(url).includes('/osoby') && tokenZ(o) !== 'Bearer t-A-2'
      ? new Promise(ok => { spoznione = () => ok(WYGASL()); }) : zwykly(url, o)));
    const wyniki = Promise.all(['kategorie', 'budzety', 'osoby'].map(t => db.budzet.from(t).select('id')));
    await minie(100);
    spoznione();
    await minie(100);
    expect((await wyniki).map(w => w.error)).toEqual([null, null, null]);
    expect(odswiezen()).toBe(1);
  });

  it('licznik „Do rozliczenia” też odświeża token i ponawia (#273)', async () => {
    const zwykly = serwer.getMockImplementation();
    serwer.mockImplementation(async (url, o) => {
      if (String(url).includes('/profiles')) return odp(200, { id: 'A', household_id: 'dom' });
      if (o.method === 'HEAD' && tokenZ(o) !== 'Bearer t-A-2') return new Response(null, { status: 401 }); // HEAD nie ma treści
      if (!String(url).includes('/transakcje_dowody') || tokenZ(o) !== 'Bearer t-A-2') return zwykly(url, o);
      return new Response(o.method === 'HEAD' ? null : '[{"id":"d1"}]', { status: 206, headers: { 'content-range': '0-0/7' } });
    });
    const licznik = modul.api.getLicznikKolejki().then(v => ({ v }), blad => ({ blad }));
    await minie(100);
    expect(await licznik).toEqual({ v: 7 });
    expect(odswiezen()).toBe(1);
    widac('A online');
  });

  it('nieudana wymiana tokenu nie jest zapamiętywana (#273)', async () => {
    auth401 = siecPada;
    const pierwszy = dodaj();
    await minie(90_000); // auth-js: do 30 s ponowień i minuta przerwy
    expect((await pierwszy).blad.code).toBe('TOKEN_NIEODSWIEZONY');
    expect(zapisana().refresh_token).toBe('r-A-1');
    auth401 = async () => odp(200, sesja('A', 3600, 2));
    const drugi = dodaj();
    await minie(100);
    expect((await drugi).v).toMatchObject({ success: true });
    expect(zapisane).toHaveLength(1);
  });

  it.each([
    ['różnica zegarów', { code: 'PGRST303', message: 'JWT issued at future' }],
    ['zły podpis', { code: 'PGRST301', message: 'No suitable key or wrong key type' }],
    ['brak uprawnień bez logowania', { code: '42501', message: 'permission denied for table transakcje' }],
    ['pusta odpowiedź', ''],
  ])('401 z innego powodu nie odświeża tokenu (#273): %s', async (_, tresc) => {
    serwer.mockImplementation(async () => odp(401, tresc));
    const wynik = dodaj();
    await minie(100);
    expect((await wynik).blad).toBeDefined();
    expect(odswiezen()).toBe(0);
  });

  it('odmowa kończy sesję z powodem, a próba jest jedna', async () => {
    auth401 = async () => ODMOWA();
    const wynik = dodaj();
    await minie(100);
    expect((await wynik).blad).toMatchObject({ brakSesji: true });
    widac('logowanie');
    expect(auth.sessionExpired).toBe(true);
    expect(zapisane).toHaveLength(0);
    expect(odswiezen()).toBe(1);
  });

  it('brak połączenia z logowaniem nie kończy sesji i nie zalewa serwera', async () => {
    auth401 = siecPada;
    const wynik = dodaj();
    await minie(15_000);
    const { blad } = await wynik;
    expect(blad).toMatchObject({ brakSesji: true, code: 'TOKEN_NIEODSWIEZONY' });
    expect(blad.odpowiedz401).toBeUndefined(); // rada: „Sprawdź połączenie”
    widac('A online');
    await minie(20_000);
    const po = odswiezen();
    for (let i = 0; i < 10; i++) {
      const kolejny = dodaj();
      await minie(1000);
      expect((await kolejny).blad.code).toBe('TOKEN_NIEODSWIEZONY');
    }
    expect(odswiezen()).toBe(po); // auth-js: minuta przerwy
    widac('A online');
  });

  it('nowy token też odrzucony: bez pętli', async () => {
    serwer.mockImplementation(async (url) => (String(url).includes('/token') ? auth401()
      : String(url).includes('/logout') ? new Response(null, { status: 204 }) : WYGASL()));
    const wynik = dodaj();
    await minie(5000);
    expect((await wynik).blad).toBeDefined();
    expect(odswiezen()).toBe(1);
    widac('logowanie');
  });

  it.each([['zdarzenie dotarło', true], ['jeszcze nie dotarło', false]])('inna osoba w trakcie odświeżania (%s): żądanie nie idzie z jej tokenem', async (_, dotarlo) => {
    let zwolnij;
    auth401 = () => new Promise(ok => { zwolnij = ok; });
    const wynik = dodaj();
    await minie(100);
    zapisz(sesja('B'));
    if (dotarlo) await act(() => modul.supabase.auth._notifyAllSubscribers('SIGNED_IN', sesja('B'), false));
    zwolnij(odp(200, sesja('A', 3600, 2)));
    await minie(100);
    expect((await wynik).blad).toBeDefined();
    expect(serwer.mock.calls.some(([, o]) => tokenZ(o) === 'Bearer t-B-1')).toBe(false);
    expect(zapisana().user.id).toBe('B');
  });
});
