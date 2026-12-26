import { czyLimitCzasu, fetchZLimitem, limitZadania } from './limitCzasu';
import { naCzasZapisu } from './niezapisane';
import { odswiezToken, zWaznosciaUrzadzenia } from './odswiezanieTokenu';
import { biezacyToken } from './wlasciciel';

// Funkcje bazy, które tylko czytają, choć są wołane metodą POST.
const ODCZYTY = /\/rpc\/(match_category_rules|istniejace_odciski|model_zwrotu)/;
const czyZapis = (adres, { method = 'GET' } = {}) =>
  method !== 'GET' && method !== 'HEAD' && !ODCZYTY.test(String(adres));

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
  return czyZapis(adres, opcje) ? naCzasZapisu(() => wykonaj(adres, opcje)) : wykonaj(adres, opcje);
};

async function wykonaj(adres, opcje) {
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
  const token = biezacyToken();
  const stary = token !== undefined && token !== tokenZadania(opcje);
  const tresc = stary
    ? { code: 'STARY_TOKEN', message: 'Sesja zmieniła się w trakcie żądania' }
    : await trescBledu(odpowiedz);
  return new Response(JSON.stringify({ ...tresc, brakSesji: true, odpowiedz401: true }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });
}
