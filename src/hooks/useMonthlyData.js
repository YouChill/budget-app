import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../services/api';
import { jestPolaczenie } from '../lib/odswiezanieTokenu';
import { brakPolaczenia, niePobrano, radaOLogowaniu, radaPoBledzie } from '../lib/bladPobrania';
import { biezacyUzytkownik } from '../lib/wlasciciel';
import { wczytajSlowniki, zapiszSlowniki } from '../lib/pamiecSlownikow';
import { useZmianaDanych } from './useZmianaDanych';
import { logger } from '../utils/logger';

// Czy struktura kategorii jest pusta (brak jakiejkolwiek kategorii w obu typach).
function kategorieEmpty(kategorie) {
  if (!kategorie) return true;
  return Object.values(kategorie).every(
    grupa => !grupa || Object.keys(grupa).length === 0
  );
}

const PUSTE = [];
const BRAK = []; // słowniki, których nie udało się pobrać
const CZESCI = ['transakcje', 'kategorie', 'osoby']; // nazwy jak tabele w bazie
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
  const [stan, setStan] = useState({ klucz, isLoading: true, error: null, niepobrany: false, slowniki: BRAK });
  // Czy choć raz udało się pobrać dane — bez tego słowniki są puste tylko
  // dlatego, że nie było sieci.
  const [pobrane, setPobrane] = useState({ kategorie: false, osoby: false });
  const zaladowane = pobrane.kategorie && pobrane.osoby;
  const [zapamietane] = useState(() => wczytajSlowniki(biezacyUzytkownik()));
  const slownikiRef = useRef({ kategorie: false, osoby: false });
  // Zasiew domyślnych kategorii próbujemy tylko w pierwszym wczytaniu; nieudany
  // powtarza „Spróbuj ponownie”. Pustka przy późniejszym albo cichym
  // odświeżeniu znaczy, że ktoś usunął wszystkie na innym urządzeniu (#188).
  const pierwszeWczytanieRef = useRef(false); // trwa pierwsze, ze spinnerem
  const zasiewRef = useRef(null); // obietnica trwającego zasiewu
  const zasianeDoRef = useRef(0); // ostatnie żądanie wysłane przed końcem zasiewu

  const okresRef = useRef({ month, year });
  // Numery żądań: ostatnie wysłane, ostatnie pokazane, ostatnie ze spinnerem.
  const nrRef = useRef(0);
  const pokazanyRef = useRef(0);
  const spinnerRef = useRef(0);
  // Części zamówione, a jeszcze niepokazane. Każde żądanie bierze je wszystkie,
  // bo pokazane zastępuje wcześniejsze, które mogło pobierać co innego.
  const potrzebneRef = useRef(new Set());

  // `czesci`: co pobrać; po zmianie z innego urządzenia tylko to, czego dotyczy.
  const refresh = useCallback(async (showSpinner = true, czesci = CZESCI) => {
    const autor = biezacyUzytkownik(); // zasiew niżej zapisuje po `await`
    const okres = okresRef.current;
    const kluczZadania = kluczOkresu(okres.month, okres.year);
    const nr = ++nrRef.current;
    if (showSpinner) {
      spinnerRef.current = nr;
      pierwszeWczytanieRef.current = !slownikiRef.current.kategorie;
    }
    czesci.forEach(c => potrzebneRef.current.add(c));
    const zamowione = CZESCI.filter(c => potrzebneRef.current.has(c));
    setStan(s => ({
      klucz: kluczZadania,
      isLoading: showSpinner || s.klucz !== kluczZadania || s.isLoading,
      // Ciche odświeżenie nie zdejmuje komunikatu, dopóki nie zna wyniku.
      error: showSpinner || s.klucz !== kluczZadania ? null : s.error,
      slowniki: showSpinner || s.klucz !== kluczZadania ? BRAK : s.slowniki,
      niepobrany: s.klucz === kluczZadania && s.niepobrany,
    }));
    // Zmiana miesiąca zawsze pokazuje spinner, więc żądanie starsze od
    // ostatniego spinnera nie dotyczy już tego, na co użytkownik czeka.
    const zakoncz = ({ error = null, niepobrany = false, slowniki = BRAK, powod = null }) => {
      if (nr >= spinnerRef.current) setStan({ klucz: kluczZadania, isLoading: false, error, niepobrany, slowniki, powod });
    };

    if (!jestPolaczenie()) {
      zakoncz({ error: brakPolaczenia(), niepobrany: true });
      return;
    }

    try {
      const data = await (zamowione.length === CZESCI.length
        ? api.getAllData(okres.month, okres.year)
        : api.getAllData(okres.month, okres.year, zamowione));
      if (nr < pokazanyRef.current) return;
      pokazanyRef.current = nr;
      const zamowiono = (czesc) => zamowione.includes(czesc);
      if (nr === nrRef.current) potrzebneRef.current.clear();
      if (zamowiono('transakcje')) {
        const lista = Array.isArray(data.transakcje) ? data.transakcje : [];
        setTransakcjeOkresow(p => ({ ...p, [kluczZadania]: { lista, wczytany: true } }));
      }
      // null = nie udało się pobrać: zostaje ostatnio wczytany słownik (#221),
      // a następne odświeżenie pobierze go jeszcze raz.
      for (const c of ['kategorie', 'osoby']) {
        if (zamowiono(c) && data[c] === null) potrzebneRef.current.add(c);
      }
      if (zamowiono('osoby') && data.osoby !== null) {
        setOsoby(Array.isArray(data.osoby) ? data.osoby : []);
        slownikiRef.current.osoby = true;
        setPobrane(p => ({ ...p, osoby: true }));
      }

      let kategorie = !zamowiono('kategorie') || data.kategorie === null
        ? null : data.kategorie || { Wydatek: {}, Przychód: {} };
      // Nowe/puste gospodarstwo nie ma kategorii — zasiej domyślny zestaw,
      // żeby formularz dodawania transakcji miał z czego wybierać.
      if (kategorie && kategorieEmpty(kategorie)) {
        if (!zasiewRef.current && pierwszeWczytanieRef.current && !slownikiRef.current.kategorie) {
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
        const zasiew = zasiewRef.current;
        kategorie = (await zasiew)
          // Pusta odpowiedź sprzed końca zasiewu nic nie mówi o słowniku, a bez
          // udanego zasiewu nie wiadomo, czy lista ma być pusta (#237).
          ?? (zasiew || !slownikiRef.current.kategorie || nr <= zasianeDoRef.current ? null : kategorie);
      }
      // Dalsze pobrania w tle nie są już pierwszym wczytaniem i nie zasiewają.
      if (nr === nrRef.current) pierwszeWczytanieRef.current = false;
      // W trakcie zasiewu mogła przyjść nowsza odpowiedź.
      if (nr === pokazanyRef.current) {
        if (kategorie) {
          setKategorie(kategorie);
          slownikiRef.current.kategorie = true;
          setPobrane(p => ({ ...p, kategorie: true }));
        }
      }
      const bledne = [
        (data.kategorie === null || !slownikiRef.current.kategorie) && 'kategorii',
        data.osoby === null && 'osób',
      ].filter(Boolean);
      if (bledne.includes('kategorii')) potrzebneRef.current.add('kategorie');
      zakoncz({ slowniki: bledne });
    } catch (err) {
      logger.error('useMonthlyData', err);
      // Nowsze żądanie samo ustali stan.
      if (nr === nrRef.current) {
        pierwszeWczytanieRef.current = false;
        zakoncz({
          error: `Nie udało się pobrać danych. ${radaPoBledzie(err)}`,
          niepobrany: true,
          powod: radaOLogowaniu(err),
        });
      }
    }
  }, []);

  useZmianaDanych(enabled ? CZESCI : null, (czesci) => refresh(false, czesci));

  useEffect(() => {
    okresRef.current = { month, year };
    if (!enabled) return;
    refresh();
  }, [enabled, month, year, refresh]);

  // Także po zmianach w Ustawieniach.
  useEffect(() => {
    if (zaladowane) zapiszSlowniki(biezacyUzytkownik(), { kategorie, osoby });
  }, [zaladowane, kategorie, osoby]);

  // `zmien(lista)` dostaje aktualną listę tego miesiąca, dla którego powstał ten
  // seter: wołany po `await` nie cofa innych zmian ani nie rusza miesiąca, na który
  // w międzyczasie przeszedł użytkownik.
  const setTransakcje = useCallback(
    (zmien) => setTransakcjeOkresow(p => ({
      ...p, [klucz]: { lista: zmien(p[klucz]?.lista ?? PUSTE), wczytany: !!p[klucz]?.wczytany },
    })),
    [klucz]
  );
  // Zmiana, która może dotyczyć dowolnego oglądanego miesiąca, nie tylko wybranego:
  // `zmien(lista, { month, year })` dla każdego z nich.
  const zmienOkresy = useCallback((zmien) => setTransakcjeOkresow(p => Object.fromEntries(
    Object.entries(p).map(([k, wpis]) => {
      const [rok, miesiac] = k.split('-').map(Number);
      return [k, { ...wpis, lista: zmien(wpis.lista, { month: miesiac, year: rok }) }];
    }),
  )), []);
  const ukryjBlad = useCallback(() => setStan(s => ({ ...s, error: null, slowniki: BRAK })), []);

  // Stan innego miesiąca (pierwszy render po zmianie) = jeszcze ładujemy.
  const aktualny = stan.klucz === klucz;
  const slowniki = aktualny ? stan.slowniki : BRAK;

  // Tylko dla formularza transakcji: czego nie pobrano, to z ostatniego
  // połączenia (#237). Pozostałe widoki czekają na serwer (`zaladowane`).
  const brakuje = [!pobrane.kategorie && 'kategorii', !pobrane.osoby && 'osób'].filter(Boolean);
  const listyFormularza = {
    kategorie: pobrane.kategorie ? kategorie : zapamietane?.kategorie ?? kategorie,
    osoby: pobrane.osoby ? osoby : zapamietane?.osoby ?? osoby,
    zPamieci: zapamietane ? brakuje : BRAK,
    brakuje: zapamietane ? BRAK : brakuje,
  };

  return {
    listyFormularza,
    transakcje: transakcjeOkresow[klucz]?.lista ?? PUSTE,
    // Czy `transakcje` to pełna lista miesiąca — bez tego sumy nic nie znaczą.
    wczytany: !!transakcjeOkresow[klucz]?.wczytany,
    // Ostatnie pobranie miesiąca się nie udało.
    niepobrany: aktualny && stan.niepobrany,
    kategorie,
    osoby,
    isLoading: aktualny ? stan.isLoading : true,
    zaladowane,
    powod: aktualny ? stan.powod ?? null : null, // rada, gdy to nie brak sieci
    // Słowniki, których nie udało się pobrać: 'kategorii', 'osób' (do `niePobrano`).
    niepobraneSlowniki: slowniki,
    error: (aktualny && stan.error) || (slowniki.length > 0 ? niePobrano(slowniki) : null),
    setTransakcje,
    zmienOkresy,
    setKategorie,
    setOsoby,
    ukryjBlad,
    refresh,
  };
}
