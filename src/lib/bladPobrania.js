// Zdania o nieudanym pobraniu.

const SPRAWDZ_POLACZENIE = 'Sprawdź połączenie i spróbuj ponownie.';

/**
 * Dlaczego nic nie pobieramy. Przy działającej sieci czekamy na nowy token (#258),
 * a wtedy wiadomo tylko tyle, że nie odpowiada serwer logowania.
 */
export const brakPolaczenia = () => (navigator.onLine
  ? 'Serwer logowania nie odpowiada.' : 'Brak połączenia z internetem.');

/**
 * Rada, gdy pobranie nie udało się przez logowanie (#242); null przy innym
 * błędzie. O serwerze mówi tylko po jego odpowiedzi 401 (fetchSupabase). Samo
 * `brakSesji` nadaje też api.js, gdy wygasłego tokenu nie dało się odświeżyć,
 * a wtedy przyczyną jest połączenie. „Issued at future” to różnica zegarów
 * między serwerami: mija sama, a nowe logowanie dałoby jeszcze późniejszy
 * token. Nie radzimy wylogowania: usuwa niewysłane zmiany.
 */
export function radaOLogowaniu(err) {
  if (!err?.brakSesji) return null;
  if (!err.odpowiedz401) return SPRAWDZ_POLACZENIE;
  return /issued at future/i.test(err.message ?? '')
    ? 'Serwer chwilowo nie przyjął logowania. Odczekaj minutę i spróbuj ponownie.'
    : 'Serwer nie rozpoznał logowania. Spróbuj ponownie. Jeśli to nie pomoże, odśwież stronę.';
}

/** Rada tam, gdzie dotąd zawsze było „Sprawdź połączenie”. */
export const radaPoBledzie = (err) => radaOLogowaniu(err) ?? SPRAWDZ_POLACZENIE;

/** Jedno zdanie o wszystkim: ['osób', 'limitów'] → „Nie udało się pobrać osób i limitów.” */
export const niePobrano = (czego) =>
  `Nie udało się pobrać ${czego.length > 1 ? `${czego.slice(0, -1).join(', ')} i ` : ''}${czego.at(-1)}.`;
