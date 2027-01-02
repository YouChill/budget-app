import { czyLimitCzasu, fetchZLimitem, limitZadania } from './limitCzasu';
import { naCzasZapisu } from './niezapisane';
import { czyWymieniony, odswiezToken, wymienWygasly, zWaznosciaUrzadzenia } from './odswiezanieTokenu';
import { biezacyToken, biezacyUzytkownik } from './wlasciciel';

// Funkcje bazy, które tylko czytają, choć są wołane metodą POST.
const ODCZYTY = /\/rpc\/(match_category_rules|istniejace_odciski|model_zwrotu|kandydaci_wydatku)/;
const czyZapis = (adres, { method = 'GET' } = {}) =>
  method !== 'GET' && method !== 'HEAD' && !ODCZYTY.test(String(adres));

// O transakcjach „Wyloguj” mówi osobno, a zapis logowania niczego nie gubi.
// Cały zapis, od kliknięcia, zgłaszają same funkcje zapisujące (`jakoZapis`, #321).
const BEZ_PYTANIA = /\/auth\/v1\/|\/rest\/v1\/transakcje(\?|$)/;

const tokenZadania = (opcje) =>
  new Headers(opcje?.headers).get('authorization')?.replace(/^Bearer /i, '');

const trescBledu = async (odpowiedz) => {
  const tekst = await odpowiedz.text();
  try {
    const tresc = JSON.parse(tekst);
    if (tresc && typeof tresc === 'object') return tresc;
  } catch {
    // 401 z bramki bywa puste albo nie jest JSON-em
  }
  return { message: tekst || 'Brak autoryzacji' };
};

/**
 * `fetch` klienta Supabase — jedyne miejsce, które zna status i token żądania.
 *
 * Każde 401 z danych dostaje `brakSesji` (#222): serwer niczego nie wykonał, więc
 * kolejka offline nie zużywa próby, i `odpowiedz401`: naprawdę odpowiedział. O wylogowaniu decyduje kod błędu w api.js.
 *
 * 401 z powodu wygaśnięcia najpierw raz odświeża token i ponawia żądanie (#258).
 * Serwer go nie wykonał, więc zapis się nie zdubluje. Sesję kończy dopiero odmowa.
 *
 * Przekroczony limit czasu to dla danych odpowiedź 408 z kodem LIMIT_CZASU:
 * rzucony błąd postgrest-js pozbawiłby kodu, a odczyt ponawiał jeszcze 3 razy.
 * Dla logowania musi zostać błędem sieci, bo po odpowiedzi 4xx na odświeżenie
 * tokenu auth-js wylogowuje.
 *
 * Zapis w toku wstrzymuje przejście na nową wersję aplikacji (#196). Dotyczy to
 * też odświeżania tokenu: przerwane mogłoby zakończyć sesję. Samo czekanie na
 * serwer (odswiezanieTokenu.js) już nie.
 */
export const fetchSupabase = (adres, opcje) => {
  if (String(adres).includes('/auth/v1/token?grant_type=refresh_token')) return odswiezToken(adres, opcje);
  return czyZapis(adres, opcje) ? naCzasZapisu(() => wykonaj(adres, opcje), { zapis: !BEZ_PYTANIA.test(String(adres)) })
    : wykonaj(adres, opcje);
};

const zNowymTokenem = (opcje, token) => {
  const headers = new Headers(opcje.headers);
  headers.set('authorization', `Bearer ${token}`);
  return { ...opcje, headers };
};
const czyWygasl = ({ message }) => /jwt expired|token is expired/i.test(message ?? '');

const odmowa401 = (tresc) => new Response(JSON.stringify({ ...tresc, brakSesji: true }), {
  status: 401,
  headers: { 'content-type': 'application/json' },
});

async function wykonaj(adres, opcje, ponowienie = false) {
  // Zawiadomienie serwera o wylogowaniu idzie w tle, po wyczyszczeniu urządzenia
  // (#200). `keepalive` pozwala mu wyjść także wtedy, gdy ktoś zaraz zamknie kartę.
  if (String(adres).includes('/auth/v1/logout')) return fetch(adres, { ...opcje, keepalive: true });

  const logowanie = String(adres).includes('/auth/v1/');
  let odpowiedz;
  try {
    odpowiedz = await fetchZLimitem(adres, opcje, limitZadania(adres, opcje));
  } catch (err) {
    if (logowanie || !czyLimitCzasu(err)) throw err;
    return new Response(JSON.stringify({ code: err.code, message: err.message }), {
      status: 408,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (logowanie) return zWaznosciaUrzadzenia(odpowiedz);
  if (odpowiedz.status !== 401) return odpowiedz;

  // Odpowiedź na poprzedni token nic nie mówi o obecnej sesji: z oryginalnym
  // kodem spóźnione 401 wylogowywało tuż po ponownym zalogowaniu.
  const token = tokenZadania(opcje);
  const czyStary = () => biezacyToken() !== undefined && biezacyToken() !== token;
  let tresc = await trescBledu(odpowiedz);
  const osoba = biezacyUzytkownik();
  if (!ponowienie && osoba && czyWygasl(tresc) && (!czyStary() || czyWymieniony(token))) {
    const wymiana = await wymienWygasly(token, osoba);
    if (wymiana.token && biezacyUzytkownik() === osoba) {
      return wykonaj(adres, zNowymTokenem(opcje, wymiana.token), true);
    }
    // Bez połączenia nie wiadomo, czy sesja jeszcze działa: zostaje.
    if (!wymiana.odmowa && !czyStary()) {
      return odmowa401({ code: 'TOKEN_NIEODSWIEZONY', message: 'Nie udało się odświeżyć logowania' });
    }
  }
  if (czyStary()) tresc = { code: 'STARY_TOKEN', message: 'Sesja zmieniła się w trakcie żądania' };
  return odmowa401({ ...tresc, odpowiedz401: true });
}
