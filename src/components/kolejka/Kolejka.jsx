import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as api from '../../services/api';
import * as categoryAI from '../../services/categoryAI';
import { useToast } from '../../contexts/ToastContext';
import { radaPoBledzie } from '../../lib/bladPobrania';
import { czyLimitCzasu } from '../../lib/limitCzasu';
import { odmiana } from '../../utils/format';
import { biezacyUzytkownik } from '../../lib/wlasciciel';
import { logger } from '../../utils/logger';
import { bezKategorii, edytujPole, liczStatusy, przesunDate } from '../../lib/csvImport/przygotowanie';
import {
  domyslnieWybrana,
  nalozRegule,
  wierszeZKolejki,
  zastosujPropozycje,
  ustawUdzial,
  uwzglednijFaktury,
  pasujeDoFiltrow,
  pozycjeZatwierdzenia,
  miesiaceKolejki,
  zrodlaKolejki,
} from '../../lib/csvImport/rozliczenie';
import { MIN_KEYWORD } from '../../lib/lokalneReguly';
import { useRecognitionRules } from './useRecognitionRules';
import { useAiCategorization } from './useAiCategorization';
import { useNiezapisane } from '../../hooks/useNiezapisane';
import { useZmianaDanych } from '../../hooks/useZmianaDanych';
import { trescTransakcji } from '../../lib/zmianyTransakcji';
import { TRESC_NIEZNANA, polaczKarty } from './wyslaneObok';
import LocalRulesMigrationDialog from './LocalRulesMigrationDialog';
import KolejkaLista from './KolejkaLista';
import PaskiZmian from './PaskiZmian';

const formatZl = (n) =>
  `${Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;

// Treść pozycji do porównania z tym, co jest w bazie. „Dołącz" nie niesie treści.
const trescPozycji = (p) => (p.transakcja ? trescTransakcji(p.transakcja) : `dołącz ${p.transakcja_id}`);

// Ile operacji zapisała wcześniejsza próba w innej wersji niż ostatnio wysłana.
// Pytamy bazę tylko o te, które między próbami się zmieniły.
async function zapisaneInaczej(wyniki, pozycje, wyslanePrzedtem) {
  const roznice = await Promise.all(wyniki.map(async ({ dowod_id: id, transakcja_id: transakcjaId }) => {
    const teraz = trescPozycji(pozycje.find(p => p.dowod_id === id));
    if (!transakcjaId || wyslanePrzedtem.get(id).every(t => t === teraz || t === TRESC_NIEZNANA)) return false;
    try {
      return trescTransakcji(await api.getTransakcja(transakcjaId)) !== teraz;
    } catch (err) {
      logger.warn('Kolejka', 'nie udało się porównać zapisanej operacji:', err);
      return false;
    }
  }));
  return roznice.filter(Boolean).length;
}

const wgDaty = (a, b) => a.data.localeCompare(b.data);

const zawsze = () => true;

// Tekst serwera („internal error", „Failed to fetch") nic nie mówi — szczegóły
// są w logu.
const zerwane = (err) => /failed to fetch|networkerror|load failed/i.test(err.message ?? '');
const opisBledu = (err) => {
  if (err.brakMigracji) return 'Baza nie ma migracji kolejki importu.';
  if (czyLimitCzasu(err)) return 'Serwer nie odpowiedział na czas. Sprawdzamy, co się zapisało…';
  if (zerwane(err)) return 'Nie udało się połączyć z serwerem. Spróbuj ponownie.';
  if (err.code === '23503') return 'Wpis, do którego dołączasz dowód, już nie istnieje. Wybierz „Dodaj jako nową”.';
  return 'Nie udało się zatwierdzić operacji. Spróbuj ponownie.';
};

const BLAD_KOLEJKI = 'Nie udało się wczytać kolejki.'; // dalej rada zależna od przyczyny
const BLAD_WYKLUCZONYCH = 'Nie udało się wczytać wykluczonych operacji.';

const FILTRY_POCZATKOWE = { status: 'wszystkie', miesiac: '', zrodlo: '' };

/**
 * Widok „Do rozliczenia" (#132): operacje z kolejki importu kategoryzowane
 * ręcznie, partiami, z dowolnego urządzenia. Propozycje (reguły, słownik,
 * AI, parowanie z zobowiązaniami) liczone są w przeglądarce przy otwarciu
 * i żyją tylko w pamięci — do bazy trafia dopiero zatwierdzenie
 * (kolejka_zatwierdz) albo wykluczenie (UPDATE status przez RLS).
 *
 * Odpowiedź serwera może przyjść, gdy lista jest już inna niż przy wysłaniu
 * (#203), więc po każdym `await` zmieniamy bieżącą listę (`setLista(prev => …)`),
 * nigdy tę sprzed zapisu. Stan wiersza jest w nim samym: `_zmieniony` — ma
 * niezatwierdzone zmiany (#194), `_zapis` — trwa jego zapis, zablokowany,
 * `_rozliczony` — nie ma go już w kolejce, choć nie rozliczyła go ta lista.
 *
 * Zmiany z innych urządzeń (#188) nie przesuwają wierszy: rozliczony gdzie
 * indziej zostaje wyszarzony na swoim miejscu, a nowe operacje czekają na
 * „Pokaż". Propozycji w widocznych wierszach nie przeliczamy.
 */
export default function Kolejka({ kategorie = {}, osoby = [], bezSesji = false, czySesjaTrwa = zawsze, onZmiana, onDirtyChange }) {
  const { addToast } = useToast();
  const aiEnabled = categoryAI.isAIEnabled();
  const {
    rules, zaladowane: regulyGotowe, addRule, deleteRule,
    lokalne, przeniesLokalne, odrzucLokalne, pozniejLokalne,
  } = useRecognitionRules();

  const [zakladka, setZakladka] = useState('nowy');
  const [lista, setLista] = useState([]);
  const [wykluczone, setWykluczone] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState(null);
  const [filtry, setFiltry] = useState(FILTRY_POCZATKOWE);
  // Poprawek w rozliczonym gdzie indziej nie da się już zapisać.
  const saZmiany = lista.some(tx => tx._zmieniony && !tx._rozliczony);
  // Operacje, które doszły do kolejki po wczytaniu listy.
  const [doszly, setDoszly] = useState([]);
  const [pokazywanie, setPokazywanie] = useState(false);
  // Id operacji, których przywrócenie jest w toku.
  const [przywracane, setPrzywracane] = useState(() => new Set());
  // Każda zmiana ponawia pobranie wykluczonych i unieważnia trwające.
  const [wersjaWykluczonych, setWersjaWykluczonych] = useState(0);
  const [doAi, setDoAi] = useState(null); // { ids }: wiersze, które właśnie doszły na listę
  const [ruleNotification, setRuleNotification] = useState(null);
  // Kontekst parowania z ostatniego załadowania — dla przywróconych wierszy.
  const kontekstRef = useRef(null);
  // Trwające pobrania kolejki: każde zbiera operacje przywrócone i rozliczone
  // stąd po jego starcie, bo jego odpowiedź może mieć jeszcze stan sprzed.
  const pobraniaRef = useRef(new Set());
  const pobierzKolejke = async () => {
    const pobranie = { przywrocone: new Map(), rozliczone: new Set() };
    pobraniaRef.current.add(pobranie);
    try {
      return { dowody: await api.getKolejka(), ...pobranie };
    } finally {
      pobraniaRef.current.delete(pobranie);
    }
  };
  // Co wysłano stąd (zatwierdzenie, wykluczenie), także bez odpowiedzi: id →
  // wysłane treści. Takiej operacji nie przypisujemy innemu urządzeniu (#254).
  const wyslaneRef = useRef(new Map());
  const zapamietajWyslane = (id, tresc) =>
    wyslaneRef.current.set(id, [...(wyslaneRef.current.get(id) ?? []), tresc]);
  const kartyRef = useRef(null);
  useEffect(() => {
    const karty = polaczKarty(ids => ids.forEach(id => zapamietajWyslane(id, TRESC_NIEZNANA)));
    kartyRef.current = karty;
    return () => karty.zamknij();
  }, []);

  const { aiLoading, aiMatchCount } = useAiCategorization({
    doAi, aiEnabled, transactions: lista, setTransactions: setLista, kategorie,
  });

  // Komunikat jest nad listą, a „Zatwierdź" pod nią — na telefonie przy długiej
  // liście byłby poza ekranem.
  const bladRef = useRef(null);
  useEffect(() => {
    const ramka = error && bladRef.current?.getBoundingClientRect();
    if (ramka && (ramka.top < 80 || ramka.bottom > window.innerHeight)) {
      bladRef.current.scrollIntoView?.({ block: 'center' });
    }
  }, [error]);

  // Nowa próba zdejmuje komunikat po poprzedniej (#216). Błąd wczytania
  // kolejki zostaje: pusta lista bez niego wyglądałaby na rozliczoną.
  const nowaProba = () => setError(prev => (prev?.startsWith(BLAD_KOLEJKI) ? prev : null));

  // ── Ładowanie ────────────────────────────────────────────────────────────────

  const zPropozycjami = useCallback((dowody) => {
    const wiersze = wierszeZKolejki(dowody, { rules, kategorie });
    return zastosujPropozycje(wiersze, kontekstRef.current, kategorie);
  }, [rules, kategorie]);

  // Najnowsze wartości dla kodu po `await`. Layout effect: gotowe razem
  // z ekranem, zanim przyjdzie następna odpowiedź.
  const propozycjeRef = useRef(zPropozycjami);
  const listaRef = useRef(lista);
  useLayoutEffect(() => { propozycjeRef.current = zPropozycjami; }, [zPropozycjami]);
  useLayoutEffect(() => { listaRef.current = lista; }, [lista]);

  const pobierzKontekst = async (wszystkieDaty) => {
    const daty = [...wszystkieDaty].sort();
    kontekstRef.current = await api.getKontekstParowania(
      przesunDate(daty[0], -2), przesunDate(daty[daty.length - 1], 2), { hmacAliasow: true }
    );
  };

  const wczytanaRef = useRef(false);
  const zaladuj = useCallback(async () => {
    const przywrocone = new Map();
    const pobranie = { przywrocone, rozliczone: new Set() };
    pobraniaRef.current.add(pobranie);
    try {
      const dowody = await api.getKolejka();
      kontekstRef.current = null;
      if (dowody.length > 0) await pobierzKontekst(dowody.map(d => d.data));
      const wczytane = new Set(dowody.map(d => d.id));
      const brakujace = [...przywrocone.values()].filter(d => !wczytane.has(d.id));
      setLista(propozycjeRef.current([...dowody, ...brakujace].sort(wgDaty)));
      setError(null);
      setDoAi({ ids: null });
      wczytanaRef.current = true;
    } catch (err) {
      logger.error('Kolejka', 'ładowanie kolejki nie powiodło się:', err);
      setError(err.brakMigracji
        ? 'Baza nie ma migracji kolejki importu.'
        : `${BLAD_KOLEJKI} ${radaPoBledzie(err)}`);
    } finally {
      pobraniaRef.current.delete(pobranie);
      setIsLoading(false);
    }
  }, []);

  // Propozycje liczymy raz, po wczytaniu reguł — późniejsza zmiana reguł
  // nie przelicza listy (nadpisałaby ręczne edycje).
  const ladowanieRef = useRef(null); // obietnica ostatniego ładowania całej listy
  useEffect(() => {
    if (!regulyGotowe || ladowanieRef.current) return;
    ladowanieRef.current = zaladuj();
  }, [regulyGotowe, zaladuj]);

  useEffect(() => {
    if (zakladka !== 'wykluczony') return;
    let anulowane = false;
    api.getKolejka({ status: 'wykluczony' }).then(
      d => {
        if (anulowane) return;
        setWykluczone(d);
        setError(prev => (prev === BLAD_WYKLUCZONYCH ? null : prev));
      },
      err => {
        logger.error('Kolejka', 'ładowanie wykluczonych nie powiodło się:', err);
        if (!anulowane) setError(BLAD_WYKLUCZONYCH);
      }
    );
    return () => { anulowane = true; };
  }, [zakladka, wersjaWykluczonych]);

  // ── Niezapisane edycje ──────────────────────────────────────────────────────

  useNiezapisane(saZmiany || isSaving);
  useNiezapisane(filtry.miesiac, { filtr: true });
  useEffect(() => { onDirtyChange?.(saZmiany); }, [saZmiany, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!saZmiany) return;
    const ostrzez = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ostrzez);
    return () => window.removeEventListener('beforeunload', ostrzez);
  }, [saZmiany]);

  useEffect(() => {
    if (!ruleNotification) return;
    const t = setTimeout(() => setRuleNotification(null), 4000);
    return () => clearTimeout(t);
  }, [ruleNotification]);

  // ── Edycja (tylko w pamięci) ─────────────────────────────────────────────────

  const zmien = (id, fn) => setLista(prev => prev.map(tx =>
    (tx.dowodId === id && !tx._zapis && !tx._rozliczony ? { ...fn(tx), _zmieniony: true } : tx)));

  // Blokada wierszy na czas zapisu ('zatwierdzanie' | 'wykluczanie'; null zdejmuje).
  const ustawZapis = (ids, zapis) => {
    const wybrane = new Set(ids);
    setLista(prev => prev.map(tx => (wybrane.has(tx.dowodId) ? { ...tx, _zapis: zapis } : tx)));
  };

  const handleEdit = (id, field, value) => zmien(id, tx => {
    let next = edytujPole(tx, field, value);
    if (field === 'kategoria') {
      const podkategorie = kategorie?.[tx.typ]?.[value] || [];
      next = { ...next, podkategoria: podkategorie.includes(tx.podkategoria) ? tx.podkategoria : (podkategorie[0] ?? '') };
    }
    if (field === 'kategoria' || field === 'podkategoria') {
      next = { ...next, _dedup: { ...next._dedup, wybrana: domyslnieWybrana(next) } };
    }
    return next;
  });

  const handleUdzial = (id, udzial) => zmien(id, tx => ustawUdzial(tx, udzial));

  const handleDedupChange = (id, zmiany) => zmien(id, tx => ({ ...tx, _dedup: { ...tx._dedup, ...zmiany } }));

  // ── Reguły ───────────────────────────────────────────────────────────────────

  const handleAddRule = async ({ keyword, kategoria, podkategoria, typ }) => {
    if (keyword.trim().length < MIN_KEYWORD) { setError(`Warunek musi mieć co najmniej ${MIN_KEYWORD} znaki`); return false; }
    if (!kategoria) { setError('Wybierz kategorię'); return false; }
    const autor = biezacyUzytkownik();
    const regula = { keyword: keyword.trim(), kategoria, podkategoria: podkategoria || '', typ };
    nowaProba();
    try {
      const wynik = await addRule(regula);
      if (wynik.duplikat) { setError(`Reguła „${regula.keyword}” już istnieje`); return false; }
    } catch (err) {
      logger.error('Kolejka', 'addRule failed:', err);
      setError('Nie udało się zapisać reguły');
      return false;
    }
    if (aiEnabled && czySesjaTrwa()) {
      categoryAI.saveCategoryRule(regula.keyword, kategoria, podkategoria, 'manual', autor)
        .catch(err => logger.error('Kolejka', 'saveCategoryRule failed:', err));
    }
    const biezaca = listaRef.current;
    const matchCount = nalozRegule(regula, biezaca).filter((tx, i) => tx !== biezaca[i]).length;
    setLista(prev => nalozRegule(regula, prev));
    setRuleNotification({ keyword: regula.keyword, kategoria, podkategoria, matchCount });
    return true;
  };

  const handleDeleteRule = (id) => {
    nowaProba();
    return deleteRule(id).catch(err => {
      logger.error('Kolejka', 'deleteRule failed:', err);
      setError('Nie udało się usunąć reguły');
    });
  };

  // ── Zatwierdzanie i wykluczanie ─────────────────────────────────────────────

  const widoczne = useMemo(() => lista.filter(tx => pasujeDoFiltrow(tx, filtry)), [lista, filtry]);
  const doZatwierdzenia = widoczne.filter(tx => tx._dedup?.wybrana !== false && !tx._zapis && !tx._rozliczony);

  const usunZListy = (ids) => {
    const usuniete = new Set(ids);
    pobraniaRef.current.forEach(p => ids.forEach(id => p.rozliczone.add(id)));
    setLista(prev => prev.filter(tx => !usuniete.has(tx.dowodId)));
  };

  // Dostawia operacje, które doszły, z propozycjami liczonymi na świeżych danych.
  const pokazDoszle = async (nowe) => {
    const uzgodnione = uzgodnioneRef.current;
    setPokazywanie(true);
    try {
      await pobierzKontekst([...listaRef.current, ...nowe].map(w => w.data));
      const wiersze = propozycjeRef.current(nowe);
      const dodane = new Set(wiersze.map(tx => tx.dowodId));
      setLista(prev => [
        ...prev, ...wiersze.filter(w => !prev.some(tx => tx.dowodId === w.dowodId)),
      ].sort(wgDaty));
      setDoszly(prev => prev.filter(d => !dodane.has(d.id)));
      setDoAi({ ids: dodane });
      // W trakcie przyszedł nowszy stan kolejki, a tych wierszy jeszcze nie było.
      if (uzgodnioneRef.current !== uzgodnione) odswiezRef.current();
    } catch (err) {
      logger.error('Kolejka', 'wczytanie nowych operacji nie powiodło się:', err);
      setDoszly(nowe);
      setError('Nie udało się wczytać nowych operacji. Spróbuj ponownie.');
    } finally {
      setPokazywanie(false);
    }
  };

  const nrOdswiezeniaRef = useRef(0);
  const uzgodnioneRef = useRef(0);
  const odswiezRef = useRef(null);
  // Rozliczone czy wykluczone? Wiersz jest już wyszarzony, więc nic na to nie czeka.
  const doprecyzujPodpisy = async (nr, ids) => {
    if (ids.length === 0) return;
    try {
      const wykluczone = await api.getWykluczoneSposrod(ids);
      if (nr !== uzgodnioneRef.current) return; // zapyta nowsze odświeżenie
      const sprawdzone = new Set(ids);
      setLista(prev => prev.map(tx => {
        if (!sprawdzone.has(tx.dowodId) || !['obok', 'wykluczony'].includes(tx._rozliczony)) return tx;
        const podpis = wykluczone.has(tx.dowodId) ? 'wykluczony' : 'obok';
        return podpis === tx._rozliczony ? tx : { ...tx, _rozliczony: podpis };
      }));
    } catch (err) {
      logger.warn('Kolejka', 'nie udało się sprawdzić wykluczonych:', err);
    }
  };
  // Uzgadnia listę z bazą bez gubienia edycji i bez przesuwania wierszy.
  // `wlasne`: operacje z zapisu, na którego wynik czeka użytkownik — te, których
  // nie ma już w kolejce, znikają. Wiersze w trakcie innego zapisu zostają.
  // Zwraca id z bazy albo null.
  const odswiez = async (wlasne = []) => {
    const nr = ++nrOdswiezeniaRef.current;
    let pobrane;
    try {
      pobrane = await pobierzKolejke();
    } catch (err) {
      logger.error('Kolejka', 'odświeżenie kolejki nie powiodło się:', err);
      return null;
    }
    const { dowody, przywrocone, rozliczone } = pobrane;
    const wBazie = new Set(dowody.map(d => d.id));
    const jest = (id) => wBazie.has(id) || przywrocone.has(id);
    const zniknie = new Set(wlasne);
    // Starsza odpowiedź nie cofa nowszej; własny zapis i tak trzeba domknąć.
    const nieaktualna = nr < uzgodnioneRef.current;
    if (!nieaktualna) uzgodnioneRef.current = nr;
    setLista(prev => prev.flatMap(tx => {
      if (zniknie.has(tx.dowodId)) return jest(tx.dowodId) ? [tx] : [];
      if (nieaktualna || tx._zapis) return [tx];
      const rozliczony = jest(tx.dowodId) ? null
        : wyslaneRef.current.has(tx.dowodId) ? 'niepewne'
          : tx._rozliczony === 'wykluczony' ? 'wykluczony' : 'obok';
      return [(tx._rozliczony ?? null) === rozliczony ? tx : { ...tx, _rozliczony: rozliczony }];
    }));
    if (!nieaktualna) {
      doprecyzujPodpisy(nr, listaRef.current.map(tx => tx.dowodId)
        .filter(id => !jest(id) && !zniknie.has(id) && !wyslaneRef.current.has(id)));
      const naLiscie = new Set(listaRef.current.map(tx => tx.dowodId));
      const nowe = dowody.filter(d => !naLiscie.has(d.id) && !rozliczone.has(d.id));
      // Na pustej liście nie ma czego przesunąć.
      if (nowe.length > 0 && naLiscie.size === 0) await pokazDoszle(nowe);
      else setDoszly(nowe);
    }
    return wBazie;
  };
  useLayoutEffect(() => { odswiezRef.current = odswiez; });

  // Zmiana na innym urządzeniu albo powrót do aplikacji.
  useZmianaDanych(['transakcje_dowody'], async () => {
    if (!ladowanieRef.current) return; // kolejka dopiero się wczyta
    await ladowanieRef.current;
    if (wczytanaRef.current) odswiez();
    else ladowanieRef.current = zaladuj();
  });

  // Faktura dodana na innym urządzeniu ma już wydatek: otwarta lista nie może zrobić drugiego.
  useZmianaDanych(['zobowiazania'], async () => {
    if (!wczytanaRef.current || listaRef.current.length === 0) return;
    try {
      await pobierzKontekst(listaRef.current.map(tx => tx._dowod.data));
      if (kontekstRef.current) setLista(prev => uwzglednijFaktury(prev, kontekstRef.current, kategorie));
    } catch (err) {
      logger.warn('Kolejka', 'nie udało się odświeżyć faktur:', err);
    }
  });

  // Po kliknięciu przycisk znika razem z paskiem.
  const tytulRef = useRef(null);
  const naTytul = () => tytulRef.current?.focus({ preventScroll: true });

  // Operacje z nieudanego zapisu, o których nie wiadomo, czy dotarły.
  const niepewneRef = useRef([]);

  // Powrót po zalogowaniu (#214): błąd z czasu bez sesji nic już nie znaczy.
  // Sprawdzamy, co jest w bazie, i odzywamy się tylko, gdy coś zostało do zrobienia.
  const poPowrocieRef = useRef(null);
  useLayoutEffect(() => {
    poPowrocieRef.current = async () => {
      setError(null);
      const wBazie = await odswiez(niepewneRef.current);
      const zostaly = niepewneRef.current.filter(id => !wBazie || wBazie.has(id));
      if (wBazie) niepewneRef.current = [];
      if (zostaly.length === 0) return;
      setError(wBazie
        ? `Ostatni zapis się nie powiódł. Do zatwierdzenia ${odmiana(zostaly.length, 'została', 'zostały', 'zostało')} ${zostaly.length} ${odmiana(zostaly.length, 'operacja', 'operacje', 'operacji')}.`
        : 'Ostatni zapis się nie powiódł i nie udało się sprawdzić, co zapisano. Spróbuj ponownie.');
    };
  });
  const bylaBezSesjiRef = useRef(bezSesji);
  useEffect(() => {
    const powrot = bylaBezSesjiRef.current && !bezSesji;
    bylaBezSesjiRef.current = bezSesji;
    if (powrot) poPowrocieRef.current();
  }, [bezSesji]);

  const handleZatwierdz = async () => {
    if (doZatwierdzenia.length === 0) return;
    if (doZatwierdzenia.some(tx => !tx.osoba)) { setError('Każda zatwierdzana operacja musi mieć osobę'); return; }
    if (doZatwierdzenia.some(tx => !tx.kategoria)) { setError('Każda zatwierdzana operacja musi mieć kategorię'); return; }

    const ids = doZatwierdzenia.map(tx => tx.dowodId);
    const pozycje = pozycjeZatwierdzenia(doZatwierdzenia);
    const wyslanePrzedtem = new Map(wyslaneRef.current);
    pozycje.forEach(p => zapamietajWyslane(p.dowod_id, trescPozycji(p)));
    kartyRef.current?.powiadom(ids);
    nowaProba();
    const autor = biezacyUzytkownik();
    setIsSaving(true);
    ustawZapis(ids, 'zatwierdzanie');
    let wynik;
    try {
      wynik = await api.zatwierdzKolejke(pozycje, autor);
    } catch (err) {
      logger.error('Kolejka', 'zatwierdzanie nie powiodło się:', err);
      setError(opisBledu(err));
      niepewneRef.current = ids;
      // Błąd nie znaczy, że nic nie zapisano: odpowiedź mogła zginąć albo padła
      // dopiero kolejna partia. Wiersze odblokujemy, gdy znikną już zapisane.
      const wBazie = await odswiez(ids);
      if (wBazie) niepewneRef.current = [];
      const zapisane = wBazie ? ids.filter(id => !wBazie.has(id)).length : 0;
      if (zapisane > 0) {
        setError(zapisane === ids.length
          ? 'Odpowiedź serwera nie dotarła, ale wszystkie wysłane operacje są już rozliczone.'
          : `Zapis przerwał błąd, ale część operacji jest już rozliczona (${zapisane} z ${ids.length}) i zniknęła z listy.`);
        if (czySesjaTrwa()) onZmiana?.();
      } else if (!wBazie && (czyLimitCzasu(err) || zerwane(err))) {
        // Baza pomija operacje już rozliczone, więc ponowienie jest bezpieczne.
        setError('Serwer nie odpowiada i nie wiadomo, czy operacje się zapisały. Zatwierdź je ponownie za chwilę, nic nie zapisze się dwa razy.');
      } else if (czyLimitCzasu(err)) {
        setError('Serwer nie odpowiedział na czas, a operacje nadal czekają. Zatwierdź je ponownie, nic nie zapisze się dwa razy.');
      }
      return;
    } finally {
      ustawZapis(ids, null);
      setIsSaving(false);
    }
    usunZListy(wynik.wyniki.map(w => w.dowod_id));

    // Od tego miejsca tylko w tej samej sesji: następna osoba nie może zobaczyć
    // powiadomień poprzedniej ani zapisać jej opisów u siebie.
    if (!czySesjaTrwa()) return;
    // Od razu po zatwierdzeniu, bez odczytu po drodze: „Wyloguj” ma o tym wiedzieć (#321).
    if (aiEnabled) {
      categoryAI.saveCategoryRulesBatch(doZatwierdzenia.filter(tx => tx._dedup?.akcja !== 'dolacz'), autor)
        .catch(err => logger.error('Kolejka', 'saveCategoryRulesBatch failed:', err));
    }
    const zapisane = wynik.zatwierdzone + wynik.dolaczone;
    if (zapisane > 0) addToast(`Zatwierdzono ${zapisane} ${odmiana(zapisane, 'operację', 'operacje', 'operacji')}`);
    if (wynik.pominiete > 0) {
      const pominiete = wynik.wyniki.filter(w => w.status === 'pominieta');
      // Po limicie czasu mogła je rozliczyć poprzednia próba stąd (#254).
      const stad = pominiete.filter(w => wyslanePrzedtem.has(w.dowod_id));
      addToast(`${wynik.pominiete} ${odmiana(wynik.pominiete, 'operacja była już rozliczona', 'operacje były już rozliczone', 'operacji było już rozliczonych')}${stad.length > 0 ? '' : ' na innym urządzeniu'} — lista odświeżona`, 'info');
      const inaczej = await zapisaneInaczej(stad, pozycje, wyslanePrzedtem);
      if (!czySesjaTrwa()) return;
      if (inaczej > 0) {
        addToast(`${inaczej} ${odmiana(inaczej, 'operacja zapisała się', 'operacje zapisały się', 'operacji zapisało się')} wcześniej, bez Twoich ostatnich poprawek. Popraw ${odmiana(inaczej, 'ją', 'je', 'je')} na liście transakcji miesiąca.`, 'error');
      }
    }
    await odswiez();
    if (czySesjaTrwa()) onZmiana?.();
  };

  const handleWyklucz = async (id) => {
    const wyslanaPrzedtem = wyslaneRef.current.has(id);
    zapamietajWyslane(id, 'wykluczenie');
    kartyRef.current?.powiadom([id]);
    nowaProba();
    ustawZapis([id], 'wykluczanie');
    let n;
    try {
      n = await api.ustawStatusKolejki([id], 'wykluczony');
    } catch (err) {
      logger.error('Kolejka', 'wykluczenie nie powiodło się:', err);
      const blad = 'Nie udało się wykluczyć operacji';
      setError(blad);
      const wBazie = await odswiez([id]);
      if (wBazie && !wBazie.has(id)) { // zapisane, zginęła tylko odpowiedź
        setError(prev => (prev === blad ? null : prev));
        setWersjaWykluczonych(v => v + 1);
        if (czySesjaTrwa()) onZmiana?.();
        return;
      }
      ustawZapis([id], null);
      return;
    }
    usunZListy([id]);
    setWersjaWykluczonych(v => v + 1);
    if (!czySesjaTrwa()) return;
    if (n === 0) addToast(`Operacja była już rozliczona${wyslanaPrzedtem ? '' : ' na innym urządzeniu'} — lista odświeżona`, 'info');
    await odswiez();
    if (czySesjaTrwa()) onZmiana?.();
  };

  const handlePrzywroc = async (dowod) => {
    const nowy = { ...dowod, status: 'nowy' };
    nowaProba();
    setPrzywracane(prev => new Set(prev).add(dowod.id));
    try {
      const n = await api.ustawStatusKolejki([dowod.id], 'nowy');
      setWykluczone(prev => (prev ?? []).filter(d => d.id !== dowod.id));
      setWersjaWykluczonych(v => v + 1);
      if (n > 0) {
        pobraniaRef.current.forEach(p => {
          p.przywrocone.set(dowod.id, nowy);
          p.rozliczone.delete(dowod.id);
        });
        wyslaneRef.current.delete(dowod.id);
        const [wiersz] = propozycjeRef.current([nowy]);
        setDoszly(prev => prev.filter(d => d.id !== dowod.id));
        setLista(prev => (prev.some(tx => tx.dowodId === dowod.id)
          ? prev.map(tx => (tx.dowodId === dowod.id ? { ...tx, _rozliczony: null } : tx))
          : [...prev, wiersz].sort(wgDaty)));
      }
      if (czySesjaTrwa()) onZmiana?.();
    } catch (err) {
      logger.error('Kolejka', 'przywrócenie nie powiodło się:', err);
      setError('Nie udało się przywrócić operacji');
    } finally {
      setPrzywracane(prev => new Set([...prev].filter(id => id !== dowod.id)));
    }
  };

  const handleUsunRozliczone = () => {
    usunZListy(rozliczone.map(tx => tx.dowodId));
    // Lista robi się pusta, więc nowe nie mają czego przesunąć.
    if (czekajace.length === 0 && doszly.length > 0) pokazDoszle(doszly);
    naTytul();
  };

  // ── Render ───────────────────────────────────────────────────────────────────

  const czekajace = lista.filter(tx => !tx._rozliczony);
  const rozliczone = lista.filter(tx => tx._rozliczony);

  return (
    <section className="space-y-4 min-w-0" aria-labelledby="kolejka-title">
      <div className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm p-4 sm:p-6 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="kolejka-title" ref={tytulRef} tabIndex={-1} className="text-lg font-semibold text-gray-800 outline-none">
            Do rozliczenia
            <span className="ml-2 text-sm font-normal text-gray-400">({czekajace.length})</span>
          </h2>
          <div className="flex gap-1 bg-gray-50 rounded-2xl border border-gray-100 p-1" role="tablist" aria-label="Kolejka">
            {[['nowy', 'Do rozliczenia'], ['wykluczony', 'Wykluczone']].map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={zakladka === id}
                onClick={() => setZakladka(id)}
                className={`rounded-xl px-3 py-1.5 text-sm font-medium transition-all ${
                  zakladka === id ? 'bg-indigo-500 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div ref={bladRef} role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700 flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)} aria-label="Zamknij komunikat błędu" className="text-rose-400 hover:text-rose-600 ml-2 font-bold">&#10005;</button>
          </div>
        )}

        {zakladka === 'nowy' && (isLoading ? (
          <p className="text-sm text-gray-500 text-center py-10">Ładowanie kolejki…</p>
        ) : (
          <KolejkaLista
            paski={(
              <PaskiZmian
                rozliczone={rozliczone}
                doszlo={doszly.length}
                pokazywanie={pokazywanie}
                onUsun={handleUsunRozliczone}
                onPokaz={() => { pokazDoszle(doszly); naTytul(); }}
              />
            )}
            widoczne={widoczne}
            liczbaWszystkich={lista.length}
            kategorie={kategorie}
            osoby={osoby}
            filtry={filtry}
            setFiltry={setFiltry}
            liczbyStatusow={liczStatusy(czekajace)}
            miesiace={miesiaceKolejki(lista)}
            zrodla={zrodlaKolejki(lista)}
            aiEnabled={aiEnabled}
            aiLoading={aiLoading}
            aiMatchCount={aiMatchCount}
            unmappedCount={czekajace.filter(bezKategorii).length}
            ruleNotification={ruleNotification}
            onDismissRuleNotification={() => setRuleNotification(null)}
            rules={rules}
            onAddRule={handleAddRule}
            onDeleteRule={handleDeleteRule}
            liczbaDoZatwierdzenia={doZatwierdzenia.length}
            isSaving={isSaving}
            onEdit={handleEdit}
            onUdzial={handleUdzial}
            onDedupChange={handleDedupChange}
            onWyklucz={handleWyklucz}
            onZatwierdz={handleZatwierdz}
          />
        ))}

        {zakladka === 'wykluczony' && (wykluczone === null ? (
          <p className="text-sm text-gray-500 text-center py-10">Ładowanie…</p>
        ) : wykluczone.length === 0 ? (
          <p className="text-sm text-gray-500 text-center py-10">Brak wykluczonych operacji.</p>
        ) : (
          <ul className="divide-y divide-gray-100 border border-gray-200 rounded-xl">
            {wykluczone.map(d => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm min-w-0">
                <div className="min-w-0">
                  <div className="text-gray-800 truncate">{d.opis || '—'}</div>
                  <div className="text-xs text-gray-400">{d.data} · {d.zrodlo} · {formatZl(d.kwota_pelna)}</div>
                </div>
                <button
                  onClick={() => handlePrzywroc(d)}
                  disabled={przywracane.has(d.id)}
                  aria-label={`Przywróć operację z ${d.data}`}
                  className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-indigo-200 text-indigo-600 hover:bg-indigo-50 disabled:opacity-50 disabled:cursor-wait"
                >
                  {przywracane.has(d.id) ? 'Przywracanie…' : 'Przywróć'}
                </button>
              </li>
            ))}
          </ul>
        ))}
      </div>

      <LocalRulesMigrationDialog
        lokalne={lokalne}
        onPrzenies={() => przeniesLokalne().catch(err => {
          logger.error('Kolejka', 'przeniesLokalne failed:', err);
          setError('Nie udało się przenieść reguł — spróbuj ponownie');
        })}
        onOdrzuc={odrzucLokalne}
        onPozniej={pozniejLokalne}
      />
    </section>
  );
}
