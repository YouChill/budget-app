import { useCallback, useEffect, useRef, useState } from 'react';
import { jestPolaczenie } from '../lib/odswiezanieTokenu';
import { useZmianaDanych } from './useZmianaDanych';

/**
 * Pobieranie danych zależnych od wybranego okresu, odporne na kolejność
 * odpowiedzi (#213):
 *  - wynik jest zapisany razem z kluczem okresu, więc `dane` nigdy nie należą
 *    do innego okresu niż wybrany (undefined = jeszcze ich nie ma);
 *  - odpowiedź starsza niż już pokazana jest pomijana;
 *  - `popraw(zmien)` nanosi na pokazane dane to, co właśnie zapisano, i pobiera
 *    od nowa; odpowiedzi na wcześniejsze pytania już tej zmiany nie cofną (#269);
 *  - `refresh` ma stałą tożsamość i zawsze pobiera okres wybrany teraz, także
 *    wywołany z akcji rozpoczętej przed zmianą okresu.
 * `ostatnie` to ostatnia odpowiedź bez względu na okres. Bez sieci od razu
 * zgłasza błąd, zamiast czekać na ponowienia klienta (#238).
 *
 * `tabele`: po ich zmianie (inne urządzenie, powrót do aplikacji) pobiera od nowa
 * po cichu, bez `isLoading`. `zPamieci()`: dane do pokazania, zanim odpowie serwer.
 */
export function useDaneOkresu({ klucz, pobierz, onError, enabled = true, tabele, zPamieci }) {
  const [wynik, setWynik] = useState(null); // { klucz, dane }
  const [ostatnie, setOstatnie] = useState();
  const [bladDla, setBladDla] = useState(null); // { klucz, err }
  const [trwa, setTrwa] = useState(false);
  const biezaceRef = useRef({ klucz, pobierz, onError, zPamieci });
  const nrRef = useRef(0);
  const pokazanyRef = useRef(0);

  useEffect(() => { biezaceRef.current = { klucz, pobierz, onError, zPamieci }; });

  const pobierzTeraz = useCallback(async (cicho) => {
    const zadanie = biezaceRef.current;
    const nr = ++nrRef.current;
    if (!cicho) setTrwa(true);
    try {
      if (!jestPolaczenie()) throw new Error('Brak połączenia albo ważnego tokenu');
      const dane = await zadanie.pobierz();
      if (nr < pokazanyRef.current) return;
      pokazanyRef.current = nr;
      setOstatnie(dane);
      // Odpowiedź dla okresu, który nie jest już wybrany, nie rusza ani danych,
      // ani błędu wybranego.
      if (zadanie.klucz !== biezaceRef.current.klucz) return;
      setWynik(w => ({ klucz: zadanie.klucz, dane, bylZPamieci: w?.klucz === zadanie.klucz && w.bylZPamieci }));
      setBladDla(null);
    } catch (err) {
      zadanie.onError?.(err);
      if (nr === nrRef.current) setBladDla({ klucz: zadanie.klucz, err });
    } finally {
      if (nr === nrRef.current) setTrwa(false);
    }
  }, []);
  const refresh = useCallback(() => pobierzTeraz(false), [pobierzTeraz]);
  const popraw = useCallback((zmien) => {
    pokazanyRef.current = nrRef.current + 1; // numer, który zaraz dostanie refresh
    setWynik(w => (w && w.klucz === biezaceRef.current.klucz ? { ...w, dane: zmien(w.dane) } : w));
    return refresh();
  }, [refresh]);
  useZmianaDanych(enabled ? tabele : null, () => pobierzTeraz(true));

  useEffect(() => {
    if (!enabled) return;
    const zapamietane = biezaceRef.current.zPamieci?.();
    if (zapamietane) setWynik({ klucz, dane: zapamietane, bylZPamieci: true });
    refresh();
  }, [enabled, klucz, refresh]);

  const saDane = wynik !== null && wynik.klucz === klucz;
  const blad = bladDla !== null && bladDla.klucz === klucz;
  return {
    dane: saDane ? wynik.dane : undefined,
    ostatnie,
    isLoading: trwa || (!saDane && !blad),
    blad,
    przyczyna: blad ? bladDla.err : null,
    // Okres pokazano z pamięci, zanim odpowiedział serwer.
    bylZPamieci: saDane && !!wynik.bylZPamieci,
    refresh,
    popraw,
  };
}
