import { useCallback, useEffect, useRef, useState } from 'react';
import { logger } from '../utils/logger';

/**
 * Pobranie danych widoku. Wynik i błąd są zapisane z kluczem, którego dotyczą,
 * więc spóźniona odpowiedź nie pokaże innego okresu niż wybrany. Ten sam kontrakt
 * ma useDaneOkresu z PR #217 — po jego merge'u ten plik znika.
 */
export function usePobranie(klucz, pobierz) {
  const [wynik, setWynik] = useState(null); // { klucz, dane } | { klucz, blad }
  const biezaceRef = useRef({ klucz, pobierz });
  const nrRef = useRef(0);
  useEffect(() => { biezaceRef.current = { klucz, pobierz }; });

  const refresh = useCallback(async () => {
    const zadanie = biezaceRef.current;
    const nr = ++nrRef.current;
    let nowy;
    try {
      nowy = { klucz: zadanie.klucz, dane: await zadanie.pobierz() };
    } catch (err) {
      logger.warn('usePobranie', `Nie udało się pobrać: ${zadanie.klucz}`, err);
      nowy = { klucz: zadanie.klucz, blad: true };
    }
    if (nr === nrRef.current) setWynik(nowy);
  }, []);
  useEffect(() => { refresh(); }, [klucz, refresh]);

  const aktualny = wynik?.klucz === klucz ? wynik : null;
  return { dane: aktualny?.dane, blad: Boolean(aktualny?.blad), refresh };
}
