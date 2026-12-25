import { biezacyToken } from './wlasciciel';

// 401 na żądanie wysłane z poprzednim tokenem nic nie mówi o obecnej sesji
// (#222). Bez tego spóźniona odpowiedź wylogowywała tuż po ponownym zalogowaniu.
export const KOD_STAREGO_TOKENU = 'STARY_TOKEN';

const tokenZadania = (opcje) =>
  new Headers(opcje?.headers).get('authorization')?.replace(/^Bearer /i, '');

/** `fetch` klienta Supabase — jedyne miejsce, które zna token żądania. */
export async function fetchSupabase(adres, opcje) {
  // Zawiadomienie serwera o wylogowaniu idzie w tle, po wyczyszczeniu urządzenia
  // (#200). `keepalive` pozwala mu wyjść także wtedy, gdy ktoś zaraz zamknie kartę.
  if (String(adres).includes('/auth/v1/logout')) return fetch(adres, { ...opcje, keepalive: true });

  const odpowiedz = await fetch(adres, opcje);
  if (odpowiedz.status !== 401 || String(adres).includes('/auth/v1/')) return odpowiedz;
  const token = biezacyToken();
  if (token === undefined || token === tokenZadania(opcje)) return odpowiedz;
  return new Response(
    JSON.stringify({ code: KOD_STAREGO_TOKENU, message: 'Sesja zmieniła się w trakcie żądania' }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
}
