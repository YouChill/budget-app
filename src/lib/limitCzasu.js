// Limit czasu pojedynczego żądania (#226, #248). Bez niego zawieszone połączenie
// trzyma kolejkę i formularze, aż przerwie je przeglądarka. Każda strona roku
// i każda partia importu to osobne żądanie z własnym limitem.

export const LIMIT_CZASU = 'LIMIT_CZASU';

/** Limit minął: zapis mógł dotrzeć albo nie. */
export const czyLimitCzasu = (err) => err?.code === LIMIT_CZASU;

/** Zapis mógł dotrzeć albo nie: limit czasu, a zerwane połączenie i odpowiedź bramki nie mają kodu. */
export const wynikNieznany = (err) =>
  czyLimitCzasu(err) || (!err?.code && !err?.brakSesji && !(err instanceof RangeError));

const S = 1000;
export const LIMIT_AI_MS = 60 * S; // do 100 opisów naraz przez zewnętrzne API
export const LIMIT_HMAC_MS = 30 * S;

/**
 * Limit dla żądania do Supabase. Baza sama przerywa zapytanie po 8 s
 * (statement_timeout), więc 15 s zostawia zapas na sieć.
 */
export function limitZadania(adres, { method = 'GET', body } = {}) {
  const sciezka = String(adres);
  if (sciezka.includes('/auth/v1/')) return 30 * S;
  if (sciezka.includes('/rpc/')) return 60 * S; // partie do 1000 pozycji
  if (method === 'GET' || method === 'HEAD') return 15 * S;
  // Partia reguł AI ma kilkaset KB: przy wolnym łączu samo wysyłanie trwa.
  return 15 * S + Math.floor((body?.length ?? 0) / 50_000) * S;
}

/**
 * `fetch`, który po `ms` rzuca błąd z kodem LIMIT_CZASU. Limit obejmuje całą
 * odpowiedź, nie same nagłówki. Przerwanie przez `opcje.signal` zostaje sobą.
 */
export async function fetchZLimitem(adres, opcje, ms) {
  const przerwanie = new AbortController();
  const zewnetrzny = opcje?.signal;
  const przekaz = () => przerwanie.abort(zewnetrzny.reason);
  if (zewnetrzny?.aborted) przekaz();
  zewnetrzny?.addEventListener('abort', przekaz);

  let zegar;
  const limit = new Promise((_, odrzuc) => {
    zegar = setTimeout(() => {
      odrzuc(Object.assign(new Error('Serwer nie odpowiedział na czas'), { code: LIMIT_CZASU }));
      przerwanie.abort();
    }, ms);
  });
  const pobierz = async () => {
    const odpowiedz = await fetch(adres, { ...opcje, signal: przerwanie.signal });
    await odpowiedz.clone().arrayBuffer();
    return odpowiedz;
  };
  try {
    return await Promise.race([pobierz(), limit]);
  } finally {
    clearTimeout(zegar);
    zewnetrzny?.removeEventListener('abort', przekaz);
  }
}
