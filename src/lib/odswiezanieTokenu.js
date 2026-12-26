import { fetchZLimitem } from './limitCzasu';
import { naCzasZapisu } from './niezapisane';

// Odświeżanie tokenu i start bez sieci po jego wygaśnięciu (#258).
//
// auth-js przy starcie ponawia nieudane odświeżenie przez ok. 25 s, blokując
// w tym czasie getSession() i signOut(), a potem przez minutę oddaje brak sesji.
// Dlatego startowe odświeżenie czeka na serwer tutaj: dla biblioteki to jedno
// długie żądanie. Aplikacja otwiera się w tym czasie z zapisanej sesji, w stanie
// „bez tokenu”, który znaczy to samo co brak sieci.
//
// Od auth-js zależą tu trzy rzeczy: próg MARGINES_MS, odrzucanie wyniku
// odświeżenia, gdy zapisana sesja zmieniła się w trakcie (commit guard), oraz
// ponawianie tylko błędów sieci. Pilnuje ich AuthContext.startBezSieci.test.jsx
// na prawdziwej bibliotece; po jej aktualizacji to te testy mówią, czy nadal działa.

const S = 1000;
const MARGINES_MS = 90 * S; // EXPIRY_MARGIN_MS w auth-js: wcześniej odświeża
const LIMIT_PROBY_MS = 15 * S;
const LIMIT_MS = 30 * S;
const ODSTEP_MS = 2 * S; // 2 s, 4 s, 8 s… najwyżej minuta
const MAX_ODSTEP_MS = 60 * S;
const CISZA_MS = 60 * S; // po 429 niczego nie wysyłamy
const BLOKADA = 'odswiezanie_tokenu';

let klucz = null; // gdzie auth-js trzyma sesję
let start = false; // startowe odświeżenie jeszcze się nie skończyło
let obudz = () => {};
let ciszaDo = -Infinity;
let odrzucona = false;

function zapisanaSesja() {
  try {
    const s = JSON.parse(localStorage.getItem(klucz));
    return s?.user?.id && s.access_token && s.refresh_token ? s : null;
  } catch {
    return null;
  }
}

// Link z e-maila zakłada własną sesję: zapisana nie może się pokazać przed nią.
const linkZMaila = () => /[#?&](access_token|error|error_code|error_description)=/
  .test(window.location.hash + window.location.search);

/** Zaraz po utworzeniu klienta, zanim auth-js zacznie odświeżać. */
export function przygotujStart(kluczSesji) {
  klucz = kluczSesji;
  const sesja = zapisanaSesja();
  start = Boolean(sesja?.expires_at) && sesja.expires_at * S - Date.now() < MARGINES_MS && !linkZMaila();
}

/** Zapisana sesja, która od startu czeka na nowy token; null, gdy nie ma na co czekać. */
export const sesjaBezTokenu = () => (start ? zapisanaSesja() : null);

/** Sesja na urządzeniu się zmieniła albo zniknęła: czekające odświeżenie jest nieaktualne. */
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
    let zaDlugo = false;
    const zegar = setTimeout(() => { zaDlugo = true; rezygnacja.abort(); }, limit);
    const przerwij = () => rezygnacja.abort();
    sygnal?.addEventListener('abort', przerwij);
    navigator.locks.request(BLOKADA, { signal: rezygnacja.signal }, async () => {
      maBlokade = true;
      clearTimeout(zegar);
      if (!czyZapisany(token)) return ok(null);
      ok(await wykonaj());
      // auth-js zapisuje sesję dopiero po naszej odpowiedzi: następna karta ma już zobaczyć nową.
      for (let i = 0; i < 50 && czyZapisany(token); i++) await new Promise(r => setTimeout(r, 20));
      await new Promise(r => setTimeout(r, 50));
    }).catch((err) => {
      if (zaDlugo && !maBlokade) ok(wykonaj());
      else zle(err);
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
    return czyZapisany(token) ? await pojedynczo(token, LIMIT_MS, null, wykonaj) ?? porzucone() : wykonaj();
  }
  try {
    return await czekajNaSerwer(adres, opcje);
  } finally {
    start = false;
  }
}

async function czekajNaSerwer(adres, opcje) {
  const token = tokenZadania(opcje);
  const aktualna = () => czyZapisany(token);
  if (!aktualna()) throw new Error('Sesja zmieniła się przed odświeżeniem tokenu');

  let proba = 0;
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
        } finally {
          przerwanie = null;
        }
      }
      if (!aktualna()) break;
      await przerwa(odRazu ? 0 : Math.min(ODSTEP_MS * 2 ** proba++, MAX_ODSTEP_MS));
      odRazu = false;
    }
    return porzucone();
  } finally {
    nasluch.abort();
    obudz = () => {};
  }
}
