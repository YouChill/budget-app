import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../services/api';
import { biezacyUzytkownik } from '../lib/wlasciciel';
import { logger } from '../utils/logger';

// Czy struktura kategorii jest pusta (brak jakiejkolwiek kategorii w obu typach).
function kategorieEmpty(kategorie) {
  if (!kategorie) return true;
  return Object.values(kategorie).every(
    grupa => !grupa || Object.keys(grupa).length === 0
  );
}

const PUSTE = [];
const kluczOkresu = (month, year) => `${year}-${month}`;

// Owns state for transakcje + kategorie + osoby + isLoading + error and
// fetches them for the given period. Setters are exposed so callers can
// perform optimistic updates (CRUD) and settings panels can push changes
// back into state without a round-trip.
//
// Kolejność odpowiedzi (#213): transakcje, ładowanie i błąd są przypisane do
// miesiąca, którego dotyczą, a `refresh` zawsze pobiera miesiąc wybrany teraz
// (także wywołany po zapisie rozpoczętym w innym). Spóźniona odpowiedź nie może
// więc pokazać danych innego miesiąca niż wybrany.
export function useMonthlyData({ month, year, enabled = true }) {
  const klucz = kluczOkresu(month, year);
  // Transakcje miesięcy oglądanych w tej sesji. Przy zmianie miesiąca i tak są
  // pobierane od nowa; zostają widoczne, gdy nie ma sieci. `wczytany` jest
  // fałszem, gdy lista ma tylko transakcje dopisane offline.
  const [transakcjeOkresow, setTransakcjeOkresow] = useState({});
  const [kategorie, setKategorie] = useState({ Wydatek: {}, Przychód: {} });
  const [osoby, setOsoby] = useState([]);
  const [stan, setStan] = useState({ klucz, isLoading: true, error: null, niepobrany: false });
  // Czy choć raz udało się pobrać dane — bez tego słowniki są puste tylko
  // dlatego, że nie było sieci.
  const [zaladowane, setZaladowane] = useState(false);
  const slownikiRef = useRef({ kategorie: false, osoby: false });
  // Zasiew domyślnych kategorii próbujemy tylko raz na sesję, by uniknąć pętli.
  const seedAttemptedRef = useRef(false);
  const zasiewRef = useRef(null); // obietnica trwającego zasiewu
  const zasianeDoRef = useRef(0); // ostatnie żądanie wysłane przed końcem zasiewu

  const okresRef = useRef({ month, year });
  // Numery żądań: ostatnie wysłane, ostatnie pokazane, ostatnie ze spinnerem.
  const nrRef = useRef(0);
  const pokazanyRef = useRef(0);
  const spinnerRef = useRef(0);

  const refresh = useCallback(async (showSpinner = true) => {
    const autor = biezacyUzytkownik(); // zasiew niżej zapisuje po `await`
    const okres = okresRef.current;
    const kluczZadania = kluczOkresu(okres.month, okres.year);
    const nr = ++nrRef.current;
    if (showSpinner) spinnerRef.current = nr;
    setStan(s => ({
      klucz: kluczZadania,
      isLoading: showSpinner || s.klucz !== kluczZadania || s.isLoading,
      error: null,
      niepobrany: s.klucz === kluczZadania && s.niepobrany,
    }));
    // Zmiana miesiąca zawsze pokazuje spinner, więc żądanie starsze od
    // ostatniego spinnera nie dotyczy już tego, na co użytkownik czeka.
    const zakoncz = (error, niepobrany) => {
      if (nr >= spinnerRef.current) setStan({ klucz: kluczZadania, isLoading: false, error, niepobrany });
    };

    if (!navigator.onLine) {
      zakoncz('Brak połączenia z internetem.', true);
      return;
    }

    try {
      const data = await api.getAllData(okres.month, okres.year);
      if (nr < pokazanyRef.current) return;
      pokazanyRef.current = nr;
      const lista = Array.isArray(data.transakcje) ? data.transakcje : [];
      setTransakcjeOkresow(p => ({ ...p, [kluczZadania]: { lista, wczytany: true } }));
      // null = nie udało się pobrać: zostaje ostatnio wczytany słownik (#221).
      if (data.osoby !== null) {
        setOsoby(Array.isArray(data.osoby) ? data.osoby : []);
        slownikiRef.current.osoby = true;
      }

      let kategorie = data.kategorie === null ? null : data.kategorie || { Wydatek: {}, Przychód: {} };
      // Nowe/puste gospodarstwo nie ma kategorii — zasiej domyślny zestaw,
      // żeby formularz dodawania transakcji miał z czego wybierać.
      if (kategorie && kategorieEmpty(kategorie)) {
        if (!seedAttemptedRef.current) {
          seedAttemptedRef.current = true;
          // Pobranie także gdy nic nie zasiano: kategorie mogło w międzyczasie
          // dodać inne urządzenie.
          zasiewRef.current = api.seedDefaultKategorie(autor)
            .then(() => {
              zasianeDoRef.current = nrRef.current;
              return api.getKategorie();
            })
            .catch(seedErr => { logger.error('useMonthlyData:seed', seedErr); })
            .finally(() => { zasiewRef.current = null; });
        }
        // Zmiana miesiąca w trakcie zasiewu czeka na ten sam wynik.
        kategorie = (await zasiewRef.current)
          // Pusta odpowiedź sprzed końca zasiewu nic nie mówi o słowniku.
          ?? (nr <= zasianeDoRef.current ? null : kategorie);
      }
      // W trakcie zasiewu mogła przyjść nowsza odpowiedź.
      if (nr === pokazanyRef.current) {
        if (kategorie) {
          setKategorie(kategorie);
          slownikiRef.current.kategorie = true;
        }
        if (slownikiRef.current.kategorie && slownikiRef.current.osoby) setZaladowane(true);
      }
      const bladSlownikow = data.kategorie === null || data.osoby === null || !slownikiRef.current.kategorie;
      zakoncz(bladSlownikow ? 'Nie udało się pobrać listy kategorii lub osób. Może być niepełna.' : null, false);
    } catch (err) {
      logger.error('useMonthlyData', err);
      // Nowsze żądanie samo ustali stan.
      if (nr === nrRef.current) {
        zakoncz('Nie udało się pobrać danych. Sprawdź połączenie i odśwież stronę.', true);
      }
    }
  }, []);

  useEffect(() => {
    okresRef.current = { month, year };
    if (!enabled) return;
    refresh();
  }, [enabled, month, year, refresh]);

  const setTransakcje = useCallback(
    (lista) => setTransakcjeOkresow(p => ({ ...p, [klucz]: { lista, wczytany: !!p[klucz]?.wczytany } })),
    [klucz]
  );
  const setError = useCallback((error) => setStan(s => ({ ...s, error })), []);

  // Stan innego miesiąca (pierwszy render po zmianie) = jeszcze ładujemy.
  const aktualny = stan.klucz === klucz;

  return {
    transakcje: transakcjeOkresow[klucz]?.lista ?? PUSTE,
    // Czy `transakcje` to pełna lista miesiąca — bez tego sumy nic nie znaczą.
    wczytany: !!transakcjeOkresow[klucz]?.wczytany,
    // Ostatnie pobranie miesiąca się nie udało.
    niepobrany: aktualny && stan.niepobrany,
    kategorie,
    osoby,
    isLoading: aktualny ? stan.isLoading : true,
    zaladowane,
    error: aktualny ? stan.error : null,
    setTransakcje,
    setKategorie,
    setOsoby,
    setError,
    refresh,
  };
}
