// Zdania o nieudanym pobraniu.

/**
 * Rada po 401, które nie wylogowało (api.js), albo null: wtedy przyczyną nie
 * jest połączenie (#242). „Issued at future” to różnica zegarów między
 * serwerami: mija sama, a nowe logowanie dałoby jeszcze późniejszy token.
 */
export function radaPo401(err) {
  if (!err?.brakSesji) return null;
  return /issued at future/i.test(err.message ?? '')
    ? 'Serwer chwilowo nie przyjął logowania. Odczekaj minutę i spróbuj ponownie.'
    : 'Serwer nie rozpoznał logowania. Spróbuj ponownie. Jeśli to nie pomoże, wyloguj się i zaloguj jeszcze raz.';
}

/** Jedno zdanie o wszystkim: ['osób', 'limitów'] → „Nie udało się pobrać osób i limitów.” */
export const niePobrano = (czego) =>
  `Nie udało się pobrać ${czego.length > 1 ? `${czego.slice(0, -1).join(', ')} i ` : ''}${czego.at(-1)}.`;
