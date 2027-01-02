import { fetchZLimitem } from './limitCzasu';
import { naCzasZapisu } from './niezapisane';
import { ZMIANA_KONTA, ZmianaKonta, biezacyUzytkownik } from './wlasciciel';

// Odświeżanie tokenu i start bez sieci po jego wygaśnięciu (#258).
//
// auth-js przy starcie ponawia nieudane odświeżenie przez ok. 25 s, blokując
// w tym czasie getSession() i signOut(), a potem przez minutę oddaje brak sesji.
// Dlatego startowe odświeżenie czeka na serwer tutaj: dla biblioteki to jedno
// długie żądanie. Aplikacja otwiera się w tym czasie z zapisanej sesji, w stanie
// „bez tokenu”, który znaczy to samo co brak sieci.
//
// Tak samo czeka odświeżenie w otwartej aplikacji (#271). Nieudane auth-js
// ponawiałby własnym rytmem, a potem przez minutę oddawał zapamiętany błąd, więc
// powrót sieci nie mógłby go obudzić.
//
// Od auth-js zależą tu: próg MARGINES_MS, odrzucanie wyniku odświeżenia, gdy
// zapisana sesja zmieniła się w trakcie (commit guard), ponawianie tylko błędów
// sieci i ich nazwa AuthRetryableFetchError. Pilnuje ich AuthContext.startBezSieci.test.jsx
// na prawdziwej bibliotece; po jej aktualizacji to te testy mówią, czy nadal działa.

const S = 1000;
const MARGINES_MS = 90 * S; // EXPIRY_MARGIN_MS w auth-js: wcześniej odświeża
const LIMIT_PROBY_MS = 15 * S;
const LIMIT_MS = 30 * S;
const ODSTEP_MS = 2 * S; // 2 s, 4 s, 8 s… najwyżej minuta
const MAX_ODSTEP_MS = 60 * S;
const CISZA_MS = 60 * S; // po 429 niczego nie wysyłamy
const BLOKADA = 'odswiezanie_tokenu';

let auth = null; // klient auth-js
let start = false; // startowe odświeżenie jeszcze się nie skończyło
let obudz = () => {};
let ciszaDo = -Infinity;
let odrzucona = false;

function zapisanaSesja() {
  try {
    const s = JSON.parse(localStorage.getItem(auth?.storageKey));
    return s?.user?.id && s.access_token && s.refresh_token ? s : null;
  } catch {
    return null;
  }
}

// Link z e-maila zakłada własną sesję: zapisana nie może się pokazać przed nią.
const linkZMaila = () => /[#&]access_token=/.test(window.location.hash);

const BLAD_W_LINKU = ['error', 'error_code', 'error_description'];

/**
 * Przed utworzeniem klienta. Link z błędem (np. wygasły) nie zakłada sesji, ale
 * auth-js, widząc go w adresie, pomija start z zapisanej (#272). Bez tych
 * parametrów, także po odświeżeniu strony, startuje jak zwykle.
 */
export function usunBladZLinku() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (fragment.has('access_token')) return;
  const wFragmencie = BLAD_W_LINKU.some(k => fragment.has(k));
  const wZapytaniu = BLAD_W_LINKU.filter(k => url.searchParams.has(k));
  if (!wFragmencie && wZapytaniu.length === 0) return;
  if (wFragmencie) url.hash = '';
  wZapytaniu.forEach(k => url.searchParams.delete(k));
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

/** Zaraz po utworzeniu klienta, zanim auth-js zacznie odświeżać. */
export function przygotujStart(klientAuth) {
  auth = klientAuth;
  const sesja = zapisanaSesja();
  start = Boolean(sesja) && czyWygasa(sesja) && !linkZMaila();

  // Czekać na token może też żądanie w drodze: supabase-js pyta o sesję tuż przed
  // wysłaniem. Bez tego zapis wyszedłby sam po godzinach, gdy wróci sieć.
  const getSession = klientAuth.getSession.bind(klientAuth);
  klientAuth.getSession = () => {
    if (start) return getSession(); // pyta tylko AuthContext: czyja to sesja
    const osoba = biezacyUzytkownik();
    return dopokiJestToken(getSession()).then(wynik => sesjaOsoby(wynik, osoba));
  };
}

// Sesja skończyła się albo zmieniła, gdy żądanie na nią czekało (#278).
// supabase-js wysłałby je wtedy bez logowania albo w imieniu następnej osoby.
function sesjaOsoby(wynik, osoba) {
  if (osoba && wynik.data?.session?.user?.id !== osoba) throw new ZmianaKonta();
  return wynik;
}

const czyWygasa = (sesja) => Boolean(sesja.expires_at) && sesja.expires_at * S - Date.now() < MARGINES_MS;

/** Zapisana sesja, która od startu czeka na nowy token; null, gdy nie ma na co czekać. */
export const sesjaBezTokenu = () => (start ? zapisanaSesja() : null);

/**
 * Czekające odświeżenie ma sprawdzić, czy jest jeszcze aktualne (sesja mogła się
 * zmienić albo zniknąć), i spróbować od razu („Spróbuj ponownie”).
 */
export const sprawdzOdswiezanie = () => obudz();

// ── Stan „bez tokenu” ───────────────────────────────────────────────────────

let bezTokenu = false;
const sluchacze = new Set();
export const czyBezTokenu = () => bezTokenu;
export function ustawBezTokenu(nowy) {
  if (nowy === bezTokenu) return;
  bezTokenu = nowy;
  sluchacze.forEach(fn => fn());
}
export function poZmianieTokenu(fn) {
  sluchacze.add(fn);
  return () => { sluchacze.delete(fn); };
}

const BEZ_TOKENU = 'BezTokenu';
export const bladBezTokenu = () => Object.assign(new Error('Sesja czeka na nowy token'), { brakSesji: true, name: BEZ_TOKENU });
/** Żądanie na pewno nie wyszło. postgrest-js z rzuconego błędu zostawia tekst „nazwa: treść”. */
export const czyNieWyszlo = (err) => [BEZ_TOKENU, ZMIANA_KONTA]
  .some(nazwa => err?.name === nazwa || err?.message?.startsWith(`${nazwa}: `));

/** Wynik `obietnicy` albo błąd, gdy zacznie się stan „bez tokenu”. */
function dopokiJestToken(obietnica) {
  return new Promise((ok, zle) => {
    const sprawdz = () => { if (bezTokenu) zle(bladBezTokenu()); };
    const wypisz = poZmianieTokenu(sprawdz);
    obietnica.then(ok, zle).finally(wypisz);
    sprawdz();
  });
}

/** Sieć jest, brakuje tylko nowego tokenu: nie odpowiada serwer logowania. */
export const brakTylkoTokenu = () => navigator.onLine && bezTokenu;

/** Czy wolno pytać serwer o dane. */
export const jestPolaczenie = () => navigator.onLine && !bezTokenu;

// ── Odpowiedź serwera ───────────────────────────────────────────────────────

/** Serwer odrzucił sesję tego urządzenia (nie sieć i nie „Wyloguj”). */
export const czySesjaOdrzucona = () => odrzucona;
export const zapomnijOdrzucenie = () => { odrzucona = false; };

// Odmowa Auth ma kod: refresh_token_not_found, session_expired, user_banned…
// 401 daje bramka przy złym kluczu aplikacji, 409 to równoczesne odświeżenie,
// a 4xx bez kodu bywa od pośrednika. auth-js po każdej z nich usuwa sesję.
const NIE_ODMOWA = new Set([401, 408, 409, 429]);
const czyOdmowa = (status, tresc) => status >= 400 && status < 500 && !NIE_ODMOWA.has(status)
  && [tresc?.code, tresc?.error_code, tresc?.error].some(k => typeof k === 'string');

const json = (tresc) => new Response(JSON.stringify(tresc), { status: 200, headers: { 'content-type': 'application/json' } });
const trescOdpowiedzi = (odpowiedz) => odpowiedz.clone().json().catch(() => null);

/**
 * Ważność nowego tokenu według zegara urządzenia, bo nim mierzy ją auth-js.
 * Serwer podaje swój czas: przy zegarze spieszącym się o godzinę świeży token
 * wyglądałby na wygasły i każde zapytanie odświeżałoby go od nowa, a przy
 * spóźnionym nie odświeżyłby się na czas.
 */
export async function zWaznosciaUrzadzenia(odpowiedz) {
  const tresc = odpowiedz.ok ? await trescOdpowiedzi(odpowiedz) : null;
  if (!tresc?.expires_at || !tresc.expires_in) return odpowiedz;
  const teraz = Math.floor(Date.now() / S);
  const lokalnie = teraz + tresc.expires_in;
  const wygladaNaWygasly = (tresc.expires_at - teraz) * S < MARGINES_MS + 30 * S;
  if (!wygladaNaWygasly && tresc.expires_at <= lokalnie) return odpowiedz;
  return json({ ...tresc, expires_at: lokalnie });
}

const tokenZadania = (opcje) => JSON.parse(opcje.body).refresh_token;

/** Nowy token albo odmowa Auth. Wszystko inne rzuca: dla auth-js to błąd sieci. */
async function wyslij(adres, opcje, limit) {
  if (performance.now() < ciszaDo) throw new Error('Odświeżanie tokenu wstrzymane po odpowiedzi 429');
  const odpowiedz = await naCzasZapisu(() => fetchZLimitem(adres, opcje, limit));
  const tresc = await trescOdpowiedzi(odpowiedz);
  if (odpowiedz.ok && tresc?.access_token && tresc.refresh_token) return zWaznosciaUrzadzenia(odpowiedz);
  if (czyOdmowa(odpowiedz.status, tresc)) {
    if (czyZapisany(tokenZadania(opcje))) odrzucona = true;
    return odpowiedz;
  }
  if (odpowiedz.status === 429) ciszaDo = performance.now() + CISZA_MS;
  throw new Error(`Serwer logowania nie odświeżył tokenu (HTTP ${odpowiedz.status})`);
}

const czyZapisany = (token) => zapisanaSesja()?.refresh_token === token;

// Wylogowanie albo sesja z innej karty. auth-js odrzuca wynik odświeżenia, gdy
// zapisana sesja zmieniła się w trakcie (commit guard): nie zapisze tego ani
// nikogo nie wyloguje. Błąd ponawiałby, blokując w tym czasie signOut().
const porzucone = () =>
  json({ access_token: 'porzucone', refresh_token: 'porzucone', token_type: 'bearer', expires_in: 1 });

/**
 * Jedna karta naraz. Auth przyjmuje zużyty token tylko wtedy, gdy jest rodzicem
 * aktywnego (ponowienie po zgubionej odpowiedzi, bez limitu czasu); starszy
 * kończy całą sesję (supabase.com/docs/guides/auth/sessions). Zwraca null, gdy
 * token odświeżyła już inna karta. Karta uśpiona z blokadą wstrzymuje najwyżej
 * na `limit`.
 */
function pojedynczo(token, limit, sygnal, wykonaj) {
  if (!navigator.locks) return wykonaj();
  return new Promise((ok, zle) => {
    const rezygnacja = new AbortController();
    let maBlokade = false;
    const zegar = setTimeout(() => rezygnacja.abort(), limit);
    const przerwij = () => rezygnacja.abort();
    sygnal?.addEventListener('abort', przerwij);
    const zBlokada = async () => navigator.locks.request(BLOKADA, { signal: rezygnacja.signal }, async () => {
      maBlokade = true;
      clearTimeout(zegar);
      if (!czyZapisany(token)) return ok(null);
      ok(await wykonaj());
      // auth-js zapisuje sesję dopiero po naszej odpowiedzi: następna karta ma już zobaczyć nową.
      for (let i = 0; i < 50 && czyZapisany(token); i++) await new Promise(r => setTimeout(r, 20));
      await new Promise(r => setTimeout(r, 50));
    });
    zBlokada().catch((err) => {
      // Bez blokady, gdy trwa to za długo albo przeglądarka jej odmawia (np.
      // SecurityError): inaczej token nie odświeżyłby się nigdy.
      if (maBlokade || sygnal?.aborted) zle(err);
      else ok(wykonaj());
    }).finally(() => {
      clearTimeout(zegar);
      sygnal?.removeEventListener('abort', przerwij);
    });
  });
}

/** `fetch` dla żądania odświeżenia tokenu (fetchSupabase). */
export async function odswiezToken(adres, opcje) {
  if (!start) {
    const token = tokenZadania(opcje);
    const wykonaj = () => wyslij(adres, opcje, LIMIT_MS);
    if (!czyZapisany(token)) return wykonaj();
    // Dopóki token działa, a sieć jest, wystarczą ponowienia auth-js.
    if (biezacyUzytkownik() && (!navigator.onLine || czyWygasa(zapisanaSesja()))) return czekajWOtwartej(adres, opcje);
    return await pojedynczo(token, LIMIT_MS, null, wykonaj) ?? porzucone();
  }
  try {
    return await czekajNaSerwer(adres, opcje);
  } finally {
    start = false;
  }
}

async function czekajWOtwartej(adres, opcje) {
  const osoba = biezacyUzytkownik();
  try {
    return await czekajNaSerwer(adres, opcje, () => ustawBezTokenu(true));
  } finally {
    // O nowym tokenie i końcu sesji powie zdarzenie auth-js (AuthContext). Nie ma
    // go, gdy token odświeżyła inna karta albo odmowa przyszła przed wygaśnięciem.
    const sesja = zapisanaSesja();
    if (sesja?.user.id === osoba && sesja.expires_at * S > Date.now()) ustawBezTokenu(false);
  }
}

/** `bezPolaczenia()`: nie ma sieci albo serwer nie odpowiedział drugi raz. */
async function czekajNaSerwer(adres, opcje, bezPolaczenia = () => {}) {
  const token = tokenZadania(opcje);
  const aktualna = () => czyZapisany(token);
  if (!aktualna()) throw new Error('Sesja zmieniła się przed odświeżeniem tokenu');

  let proba = 0;
  let nieudane = 0;
  let ostatnia = -Infinity; // początek ostatniej próby
  let przerwanie = null; // trwa próba
  let ustawZegar = null; // trwa przerwa między próbami
  let odRazu = false;

  // Wróciła sieć albo ktoś wrócił do aplikacji: bez czekania do końca odstępu,
  // ale nie częściej niż co ODSTEP_MS. Próba sprzed powrotu sieci może wisieć;
  // Auth przyjmuje ponowienie z tym samym tokenem.
  obudz = () => {
    if (!aktualna()) {
      przerwanie?.abort();
      ustawZegar?.(0);
      return;
    }
    if (document.hidden) return;
    proba = 0;
    const minelo = performance.now() - ostatnia;
    if (przerwanie && minelo >= ODSTEP_MS) {
      odRazu = true;
      przerwanie.abort();
    }
    ustawZegar?.(Math.max(0, ODSTEP_MS - minelo));
  };
  const przerwa = (ms) => new Promise((gotowe) => {
    let zegar;
    const po = () => {
      if (document.hidden && aktualna()) return; // obudzi nas powrót do karty
      ustawZegar = null;
      gotowe();
    };
    ustawZegar = (ile) => {
      clearTimeout(zegar);
      if (ile > 0) zegar = setTimeout(po, ile);
      else po(); // po wylogowaniu nic nie może czekać, nawet na zegar
    };
    ustawZegar(ms);
  });

  const nasluch = new AbortController();
  const wybudzaj = () => obudz();
  for (const zdarzenie of ['online', 'focus', 'pageshow', 'storage']) {
    window.addEventListener(zdarzenie, wybudzaj, { signal: nasluch.signal });
  }
  document.addEventListener('visibilitychange', wybudzaj, { signal: nasluch.signal });
  window.addEventListener('offline', bezPolaczenia, { signal: nasluch.signal });

  try {
    while (aktualna()) {
      if (navigator.onLine) {
        przerwanie = new AbortController();
        ostatnia = performance.now();
        try {
          const { signal } = przerwanie;
          const odpowiedz = await pojedynczo(token, LIMIT_PROBY_MS, signal, () => wyslij(adres, { ...opcje, signal }, LIMIT_PROBY_MS));
          if (odpowiedz) return odpowiedz;
        } catch {
          // serwer nie odpowiedział: spróbujemy później
          if (!odRazu) nieudane++;
        } finally {
          przerwanie = null;
        }
      }
      if (!aktualna()) break;
      if (!navigator.onLine || nieudane > 1) bezPolaczenia();
      await przerwa(odRazu ? 0 : Math.min(ODSTEP_MS * 2 ** proba++, MAX_ODSTEP_MS));
      odRazu = false;
    }
    return porzucone();
  } finally {
    nasluch.abort();
    obudz = () => {};
  }
}

// ── Token odrzucony przez serwer jako wygasły ───────────────────────────────

const LIMIT_PO_401_MS = 15 * S;
let wymiana = null; // { stary, wynik }: trwająca albo ostatnia udana

async function wymien(stary) {
  const { error } = await auth.refreshSession();
  const sesja = zapisanaSesja(); // token mogła odświeżyć też inna karta
  if (sesja && sesja.access_token !== stary) return { token: sesja.access_token, id: sesja.user.id };
  return { odmowa: Boolean(error) && error.name !== 'AuthRetryableFetchError' };
}

/**
 * Nowy token zamiast tego, który według serwera wygasł, choć urządzenie uważa go
 * za ważny: wydano go przy zegarze spieszącym się, a potem zegar poprawiono.
 * Zwraca { token } dla tej samej osoby, { odmowa: true }, gdy Auth odrzuciło
 * sesję, albo {}, gdy nie wiadomo (brak połączenia). Żądania z tym samym tokenem
 * dzielą jedną próbę, także spóźnione; nieudaną auth-js powtórzy najwcześniej po
 * minucie.
 */
export async function wymienWygasly(stary, osoba) {
  if (!auth) return { odmowa: true }; // nie ma czym odświeżyć
  if (wymiana?.stary !== stary) {
    const nowa = { stary };
    let zegar;
    nowa.wynik = Promise.race([
      wymien(stary).catch(() => ({})),
      new Promise((ok) => { zegar = setTimeout(ok, LIMIT_PO_401_MS, {}); }),
    ]).then((wynik) => {
      clearTimeout(zegar);
      if (!wynik.token && wymiana === nowa) wymiana = null;
      return wynik;
    });
    wymiana = nowa;
  }
  const { token, id, odmowa } = await wymiana.wynik;
  if (token) return id === osoba ? { token } : {};
  return { odmowa };
}

/** Czy ten token wymieniono już na nowy (spóźnione 401 z równoległego żądania). */
export const czyWymieniony = (token) => wymiana?.stary === token;
