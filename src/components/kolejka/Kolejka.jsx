import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as api from '../../services/api';
import * as categoryAI from '../../services/categoryAI';
import { useToast } from '../../contexts/ToastContext';
import { czyLimitCzasu } from '../../lib/limitCzasu';
import { odmiana } from '../../utils/format';
import { biezacyUzytkownik } from '../../lib/wlasciciel';
import { logger } from '../../utils/logger';
import { zastosujRegule } from '../../lib/csvImport/kategoryzacja';
import { bezKategorii, edytujPole, liczStatusy, przesunDate } from '../../lib/csvImport/przygotowanie';
import {
  wierszeZKolejki,
  zastosujPropozycje,
  ustawUdzial,
  pasujeDoFiltrow,
  pozycjeZatwierdzenia,
  miesiaceKolejki,
  zrodlaKolejki,
} from '../../lib/csvImport/rozliczenie';
import { MIN_KEYWORD } from '../../lib/lokalneReguly';
import { useRecognitionRules } from './useRecognitionRules';
import { useAiCategorization } from './useAiCategorization';
import LocalRulesMigrationDialog from './LocalRulesMigrationDialog';
import KolejkaLista from './KolejkaLista';

const formatZl = (n) =>
  `${Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;

// Reguła na bieżącej liście: trafione wiersze są zmienione i zaznaczone.
// Wiersza w trakcie zapisu nie rusza — do bazy idzie jego poprzednia treść.
const nalozRegule = (regula, lista) => {
  const { updated } = zastosujRegule(regula, lista);
  return updated.map((tx, i) => (tx === lista[i] || lista[i]._zapis
    ? lista[i]
    : { ...tx, _zmieniony: true, _dedup: { ...tx._dedup, wybrana: true } }));
};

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

const BLAD_KOLEJKI = 'Nie udało się wczytać kolejki. Sprawdź połączenie i spróbuj ponownie.';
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
 * niezatwierdzone zmiany (#194), `_zapis` — trwa jego zapis, zablokowany.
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
  const saZmiany = lista.some(tx => tx._zmieniony);
  // Id operacji, których przywrócenie jest w toku.
  const [przywracane, setPrzywracane] = useState(() => new Set());
  // Każda zmiana ponawia pobranie wykluczonych i unieważnia trwające.
  const [wersjaWykluczonych, setWersjaWykluczonych] = useState(0);
  const [ladowania, setLadowania] = useState(0);
  const [ruleNotification, setRuleNotification] = useState(null);
  // Kontekst parowania z ostatniego załadowania — dla przywróconych wierszy.
  const kontekstRef = useRef(null);
  // Trwające pobrania kolejki: każde zbiera operacje przywrócone po jego
  // starcie, bo jego odpowiedź może ich jeszcze nie zawierać.
  const pobraniaRef = useRef(new Set());

  const { aiLoading, aiMatchCount } = useAiCategorization({
    uruchom: ladowania, aiEnabled, transactions: lista, setTransactions: setLista, kategorie,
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
  const nowaProba = () => setError(prev => (prev === BLAD_KOLEJKI ? prev : null));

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

  const zaladuj = useCallback(async () => {
    const przywrocone = new Map();
    pobraniaRef.current.add(przywrocone);
    try {
      const dowody = await api.getKolejka();
      kontekstRef.current = null;
      if (dowody.length > 0) {
        const daty = dowody.map(d => d.data).sort();
        kontekstRef.current = await api.getKontekstParowania(
          przesunDate(daty[0], -2), przesunDate(daty[daty.length - 1], 2), { hmacAliasow: true }
        );
      }
      const wczytane = new Set(dowody.map(d => d.id));
      const brakujace = [...przywrocone.values()].filter(d => !wczytane.has(d.id));
      setLista(propozycjeRef.current([...dowody, ...brakujace].sort(wgDaty)));
      setError(null);
      setLadowania(n => n + 1);
    } catch (err) {
      logger.error('Kolejka', 'ładowanie kolejki nie powiodło się:', err);
      setError(err.brakMigracji
        ? 'Baza nie ma migracji kolejki importu.'
        : BLAD_KOLEJKI);
    } finally {
      pobraniaRef.current.delete(przywrocone);
      setIsLoading(false);
    }
  }, []);

  // Propozycje liczymy raz, po wczytaniu reguł — późniejsza zmiana reguł
  // nie przelicza listy (nadpisałaby ręczne edycje).
  const pierwszeLadowanie = useRef(false);
  useEffect(() => {
    if (!regulyGotowe || pierwszeLadowanie.current) return;
    pierwszeLadowanie.current = true;
    zaladuj();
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
    (tx.dowodId === id && !tx._zapis ? { ...fn(tx), _zmieniony: true } : tx)));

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
      next = { ...next, _dedup: { ...next._dedup, wybrana: !bezKategorii(next) } };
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
  const doZatwierdzenia = widoczne.filter(tx => tx._dedup?.wybrana !== false && !tx._zapis);

  const usunZListy = (ids) => {
    const usuniete = new Set(ids);
    setLista(prev => prev.filter(tx => !usuniete.has(tx.dowodId)));
  };

  // Usuwa wiersze, których nie ma już w kolejce (zatwierdzone/wykluczone na
  // innym urządzeniu) — bez gubienia edycji reszty. Zwraca id z bazy albo null.
  const odswiez = async () => {
    const przywrocone = new Map();
    pobraniaRef.current.add(przywrocone);
    try {
      const wBazie = new Set((await api.getKolejka()).map(d => d.id));
      setLista(prev => prev.filter(tx => wBazie.has(tx.dowodId) || przywrocone.has(tx.dowodId)));
      return wBazie;
    } catch (err) {
      logger.error('Kolejka', 'odświeżenie kolejki nie powiodło się:', err);
      return null;
    } finally {
      pobraniaRef.current.delete(przywrocone);
    }
  };

  // Operacje z nieudanego zapisu, o których nie wiadomo, czy dotarły.
  const niepewneRef = useRef([]);

  // Powrót po zalogowaniu (#214): błąd z czasu bez sesji nic już nie znaczy.
  // Sprawdzamy, co jest w bazie, i odzywamy się tylko, gdy coś zostało do zrobienia.
  const poPowrocieRef = useRef(null);
  useLayoutEffect(() => {
    poPowrocieRef.current = async () => {
      setError(null);
      const wBazie = await odswiez();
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
    nowaProba();
    const autor = biezacyUzytkownik();
    setIsSaving(true);
    ustawZapis(ids, 'zatwierdzanie');
    let wynik;
    try {
      wynik = await api.zatwierdzKolejke(pozycjeZatwierdzenia(doZatwierdzenia), autor);
    } catch (err) {
      logger.error('Kolejka', 'zatwierdzanie nie powiodło się:', err);
      setError(opisBledu(err));
      niepewneRef.current = ids;
      // Błąd nie znaczy, że nic nie zapisano: odpowiedź mogła zginąć albo padła
      // dopiero kolejna partia. Wiersze odblokujemy, gdy znikną już zapisane.
      const wBazie = await odswiez();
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
    const zapisane = wynik.zatwierdzone + wynik.dolaczone;
    if (zapisane > 0) addToast(`Zatwierdzono ${zapisane} ${odmiana(zapisane, 'operację', 'operacje', 'operacji')}`);
    if (wynik.pominiete > 0) {
      addToast(`${wynik.pominiete} ${odmiana(wynik.pominiete, 'operacja była już rozliczona', 'operacje były już rozliczone', 'operacji było już rozliczonych')} na innym urządzeniu — lista odświeżona`, 'info');
    }
    if (aiEnabled) {
      categoryAI.saveCategoryRulesBatch(doZatwierdzenia.filter(tx => tx._dedup?.akcja !== 'dolacz'), autor)
        .catch(err => logger.error('Kolejka', 'saveCategoryRulesBatch failed:', err));
    }
    await odswiez();
    if (czySesjaTrwa()) onZmiana?.();
  };

  const handleWyklucz = async (id) => {
    nowaProba();
    ustawZapis([id], 'wykluczanie');
    let n;
    try {
      n = await api.ustawStatusKolejki([id], 'wykluczony');
    } catch (err) {
      logger.error('Kolejka', 'wykluczenie nie powiodło się:', err);
      const blad = 'Nie udało się wykluczyć operacji';
      setError(blad);
      const wBazie = await odswiez();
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
    if (n === 0) addToast('Operacja była już rozliczona na innym urządzeniu — lista odświeżona', 'info');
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
        pobraniaRef.current.forEach(przywrocone => przywrocone.set(dowod.id, nowy));
        const [wiersz] = propozycjeRef.current([nowy]);
        setLista(prev => (prev.some(tx => tx.dowodId === dowod.id) ? prev : [...prev, wiersz].sort(wgDaty)));
      }
      if (czySesjaTrwa()) onZmiana?.();
    } catch (err) {
      logger.error('Kolejka', 'przywrócenie nie powiodło się:', err);
      setError('Nie udało się przywrócić operacji');
    } finally {
      setPrzywracane(prev => new Set([...prev].filter(id => id !== dowod.id)));
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <section className="space-y-4 min-w-0" aria-labelledby="kolejka-title">
      <div className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm p-4 sm:p-6 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="kolejka-title" className="text-lg font-semibold text-gray-800">
            Do rozliczenia
            <span className="ml-2 text-sm font-normal text-gray-400">({lista.length})</span>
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
            widoczne={widoczne}
            liczbaWszystkich={lista.length}
            kategorie={kategorie}
            osoby={osoby}
            filtry={filtry}
            setFiltry={setFiltry}
            liczbyStatusow={liczStatusy(lista)}
            miesiace={miesiaceKolejki(lista)}
            zrodla={zrodlaKolejki(lista)}
            aiEnabled={aiEnabled}
            aiLoading={aiLoading}
            aiMatchCount={aiMatchCount}
            unmappedCount={lista.filter(bezKategorii).length}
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
