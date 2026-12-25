import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Pobieranie danych zależnych od wybranego okresu, odporne na kolejność
 * odpowiedzi (#213):
 *  - wynik jest zapisany razem z kluczem okresu, więc `dane` nigdy nie należą
 *    do innego okresu niż wybrany (undefined = jeszcze ich nie ma);
 *  - odpowiedź starsza niż już pokazana jest pomijana;
 *  - `refresh` ma stałą tożsamość i zawsze pobiera okres wybrany teraz, także
 *    wywołany z akcji rozpoczętej przed zmianą okresu.
 * `ostatnie` to ostatnia odpowiedź bez względu na okres.
 */
export function useDaneOkresu({ klucz, pobierz, onError, enabled = true }) {
  const [wynik, setWynik] = useState(null); // { klucz, dane }
  const [ostatnie, setOstatnie] = useState();
  const [bladDla, setBladDla] = useState(null);
  const [trwa, setTrwa] = useState(false);
  const biezaceRef = useRef({ klucz, pobierz, onError });
  const nrRef = useRef(0);
  const pokazanyRef = useRef(0);

  useEffect(() => { biezaceRef.current = { klucz, pobierz, onError }; });

  const refresh = useCallback(async () => {
    const zadanie = biezaceRef.current;
    const nr = ++nrRef.current;
    setTrwa(true);
    try {
      const dane = await zadanie.pobierz();
      if (nr < pokazanyRef.current) return;
      pokazanyRef.current = nr;
      setOstatnie(dane);
      // Odpowiedź dla okresu, który nie jest już wybrany, nie rusza ani danych,
      // ani błędu wybranego.
      if (zadanie.klucz !== biezaceRef.current.klucz) return;
      setWynik({ klucz: zadanie.klucz, dane });
      setBladDla(null);
    } catch (err) {
      zadanie.onError?.(err);
      if (nr === nrRef.current) setBladDla(zadanie.klucz);
    } finally {
      if (nr === nrRef.current) setTrwa(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    refresh();
  }, [enabled, klucz, refresh]);

  const saDane = wynik !== null && wynik.klucz === klucz;
  const blad = bladDla === klucz;
  return {
    dane: saDane ? wynik.dane : undefined,
    ostatnie,
    isLoading: trwa || (!saDane && !blad),
    blad,
    refresh,
  };
}
