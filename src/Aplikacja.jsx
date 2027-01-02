import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, Suspense } from 'react';
import { Navigate, Route, Routes, useBlocker, useLocation, useMatch, useNavigate, useNavigationType } from 'react-router';
import ConfirmDialog from './components/ConfirmDialog';
import OfflineBanner from './components/OfflineBanner';
import NiewyslaneZmiany from './components/NiewyslaneZmiany';
import AppHeader from './components/AppHeader';
import SummaryCard from './components/SummaryCard';
import TransactionForm from './components/TransactionForm';
import TransactionList from './components/TransactionList';
import Pulpit from './components/pulpit/Pulpit';
import Button from './components/Button';
import { NieWczytano, Nieaktualne, Ostrzezenie } from './components/BladPobrania';
import { Icons } from './components/Icons';
import { useToast } from './contexts/ToastContext';
import { brakPolaczenia, niePobrano } from './lib/bladPobrania';
import { poZmianieNiezapisanych, trwaInnyZapis } from './lib/niezapisane';
import { sprawdzOdswiezanie } from './lib/odswiezanieTokenu';
import { ileLokalnychRegul } from './lib/lokalneReguly';
import { czekajacaWersja, getQueuedOperations, kluczTransakcji, zCzekajacymi } from './services/offlineQueue';
import { uniewaznij as uniewaznijLata } from './lib/pamiecRoku';
import { useOffline } from './hooks/useOffline';
import { useBudgets } from './hooks/useBudgets';
import { useAvailableYears } from './hooks/useAvailableYears';
import { usePendingOperations } from './hooks/usePendingOperations';
import { useMonthlyData } from './hooks/useMonthlyData';
import { useSynchronizacja } from './hooks/useSynchronizacja';
import { useZmianaDanych } from './hooks/useZmianaDanych';
import { useZmianaObok } from './hooks/useZmianaObok';
import { useZNiewyslanymi } from './hooks/useZNiewyslanymi';
import { liczone } from './lib/niewyslane';
import { ZAPISANO_WCZESNIEJSZA, ZMIENIONO_OBOK, useTransactionActions } from './hooks/useTransactionActions';
import { useTransactionFilters } from './hooks/useTransactionFilters';
import { useKolejkaLicznik } from './hooks/useKolejkaLicznik';
import {
  getCurrentMonth,
  calculateIncome,
  calculateExpenses,
  roundTo2,
  changeMonth as computeMonthChange,
} from './utils/calculations';
import {
  MODULY,
  PRZENIESIONE,
  PULPIT,
  USTAWIENIA,
  POZYCJE,
  adresPozycji,
  czytajMiesiac,
  czytajRok,
  pozycjaDlaAdresu,
  ROK_OD,
} from './nawigacja/konfiguracja';
import PasekBoczny from './nawigacja/PasekBoczny';
import PasekDolny from './nawigacja/PasekDolny';
import TylkoOnline from './nawigacja/TylkoOnline';
import { leniwy } from './nawigacja/leniwy';
import { useZwinietyPasek } from './nawigacja/useZwinietyPasek';
import { useZwinieteModuly } from './nawigacja/useZwinieteModuly';

// Ciężkie widoki (recharts, papaparse, parsery bankowe) w osobnych chunkach —
// ekran logowania i lista transakcji ładują się bez nich. Service worker
// precache'uje wszystkie chunki, więc działają też offline.
const CategoryCharts = leniwy('CategoryCharts', () => import('./components/CategoryCharts'));
const Budgets = leniwy('Budgets', () => import('./components/Budgets'));
const CSVImport = leniwy('CSVImport', () => import('./components/CSVImport'));
const YearlySummary = leniwy('YearlySummary', () => import('./components/YearlySummary'));
const Kolejka = leniwy('Kolejka', () => import('./components/kolejka/Kolejka'));
const SettingsPanel = leniwy('SettingsPanel', () => import('./components/settings/SettingsPanel'));
const Oszczednosci = leniwy('Oszczednosci', () => import('./components/oszczednosci/Oszczednosci'));
const Paliwo = leniwy('Paliwo', () => import('./components/paliwo/Paliwo'));
const Gaz = leniwy('Gaz', () => import('./components/media/Gaz'));
const Woda = leniwy('Woda', () => import('./components/media/Woda'));
const Prad = leniwy('Prad', () => import('./components/prad/Prad'));

const POZYCJA = Object.fromEntries(POZYCJE.map(p => [p.id, p]));
const MIESIAC = POZYCJA.miesiac.sciezka;
const ROK = POZYCJA.rok.sciezka;

// Co przepadnie przy wylogowaniu: zmiany offline (#200) i reguły z tego
// urządzenia nieprzeniesione do bazy (#215), a także zapisy, które właśnie trwają
// albo czekają na token (`wToku`, #278). Liczone na bieżąco: przy otwartym
// pytaniu może wrócić sieć i zmiany zostaną wysłane.
const ileDoUtraty = (user, wToku) => ({
  niewyslane: getQueuedOperations(user?.id).length + wToku, reguly: ileLokalnychRegul(), innyZapis: trwaInnyZapis(),
});

const pytanieOWylogowanie = ({ niewyslane, reguly, innyZapis, bylInnyZapis, wysylanie, kolejkaDirty }) => {
  if (niewyslane + reguly === 0 && !innyZapis) {
    return kolejkaDirty ? {} : {
      title: 'Wylogować się?',
      // Inny zapis skończył się, ale nie wiadomo jak: niczego nie obiecujemy.
      message: bylInnyZapis ? null : 'Zmiany zapisane offline nie czekają już na wysłanie. Nic nie przepadnie.',
      confirmLabel: 'Wyloguj',
    };
  }
  const jedna = niewyslane === 1;
  const przepadnie = [
    niewyslane > 0 && (wysylanie
      ? `${jedna ? 'Zmiana transakcji jest właśnie wysyłana i mogła' : `Zmiany transakcji (${niewyslane}) są właśnie wysyłane i mogły`} jeszcze nie dotrzeć.`
      : `${jedna ? 'Zmiana transakcji zapisana offline nie została jeszcze wysłana' : `Zmiany transakcji zapisane offline (${niewyslane}) nie zostały jeszcze wysłane`}.`),
    innyZapis && 'Trwa zapis, który mógł jeszcze nie dotrzeć.',
    reguly > 0 && `Reguły rozpoznawania z tego urządzenia (${reguly}) nie zostały przeniesione do bazy — możesz to zrobić w „Do rozliczenia”.`,
    kolejkaDirty && 'W kolejce „Do rozliczenia” są niezatwierdzone zmiany.',
  ].filter(Boolean);
  const usuwa = niewyslane + reguly > 0;
  return {
    title: !usuwa && !kolejkaDirty ? 'Wylogować się?' : reguly > 0 ? 'Wylogować się i usunąć dane z tego urządzenia?' : 'Wylogować się i usunąć niewysłane zmiany?',
    message: `${przepadnie.join(' ')} ${innyZapis || (wysylanie && niewyslane > 0)
      ? 'Wylogowanie przerwie wysyłanie, a tego, co nie dotarło, nie da się odzyskać.'
      : 'Wylogowanie usunie to bezpowrotnie.'}`,
    confirmLabel: usuwa || kolejkaDirty ? 'Wyloguj i usuń' : 'Wyloguj',
  };
};

const Wczytywanie = () => (
  <div className="flex items-center justify-center gap-3 py-20 text-gray-500">
    <Icons.Loader />
    <span>Ładowanie danych...</span>
  </div>
);

// ============================================
// GŁÓWNA APLIKACJA
// ============================================
export default function Aplikacja({ user, onLogout, zablokowana: bezSesji = false, onNiezapisane }) {
  const { addToast } = useToast();
  // Bez sesji (okno logowania nad aplikacją, #214) działamy jak bez sieci: nic
  // nie jest wysyłane, a po zalogowaniu dane i zaległe zmiany się odświeżają.
  const brakSieci = useOffline().isOffline;
  const isOffline = brakSieci || bezSesji;
  // Dla kodu po `await`: czy sesja, w której go zaczęto, nadal trwa. Inne konto
  // montuje aplikację od nowa, więc stara odpowiada wtedy „nie".
  const sesjaTrwaRef = useRef(false);
  useLayoutEffect(() => {
    sesjaTrwaRef.current = !bezSesji;
    return () => { sesjaTrwaRef.current = false; };
  }, [bezSesji]);
  const czySesjaTrwa = useCallback(() => sesjaTrwaRef.current, []);

  // Widok i okres wynikają z adresu. Poza widokami Miesiąc/Rok zostaje okres
  // oglądany ostatnio — do niego wraca pasek i z niego korzystają budżety.
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const widok = pozycjaDlaAdresu(pathname);
  const miesiacZAdresu = czytajMiesiac(useMatch(`${MIESIAC}/:okres`)?.params.okres);
  const rokZAdresu = czytajRok(useMatch(`${ROK}/:okres`)?.params.okres);
  // Dopóki nikt nie otworzył Miesiąca, jest nim bieżący, także po północy.
  const [ogladanyMiesiac, setOgladanyMiesiac] = useState(miesiacZAdresu);
  const [selectedYear, setSelectedYear] = useState(() => rokZAdresu ?? new Date().getFullYear());
  if (miesiacZAdresu && (miesiacZAdresu.month !== ogladanyMiesiac?.month || miesiacZAdresu.year !== ogladanyMiesiac?.year)) {
    setOgladanyMiesiac(miesiacZAdresu);
  }
  const currentPeriod = ogladanyMiesiac ?? getCurrentMonth();
  if (rokZAdresu && rokZAdresu !== selectedYear) setSelectedYear(rokZAdresu);
  const okresy = { miesiac: currentPeriod, rok: selectedYear };
  // Pulpit pokazuje bieżący miesiąc z tych samych danych co Miesiąc. Okres
  // oglądany w Miesiącu zostaje i wraca razem z tym widokiem.
  const naPulpicie = widok?.id === PULPIT.id;
  const okresDanych = naPulpicie ? getCurrentMonth() : currentPeriod;
  const przejdzDo = (id) => navigate(adresPozycji(POZYCJA[id], okresy));

  const [zwiniety, przelaczPasek] = useZwinietyPasek();
  const [zwinieteModuly, przelaczModul] = useZwinieteModuly();
  const [showForm, setShowForm] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  // Dane miesiąca — transakcje, kategorie, osoby + fetch z isLoading/error.
  // Setery zwracane do optymistycznych aktualizacji i callbacków ustawień.
  const {
    transakcje: pobraneTransakcje,
    kategorie,
    osoby,
    isLoading,
    zaladowane: slownikiGotowe,
    wczytany: miesiacWczytany,
    niepobrany: miesiacNiepobrany,
    error,
    powod,
    niepobraneSlowniki,
    listyFormularza,
    setKategorie,
    setOsoby,
    ukryjBlad,
    refresh: fetchData,
  } = useMonthlyData({
    month: okresDanych.month,
    year: okresDanych.year,
  });

  // Widok kolejki z niezatwierdzonymi edycjami — wyjście wymaga potwierdzenia
  // (edycje żyją tylko w pamięci, bez localStorage).
  const [kolejkaDirty, setKolejkaDirty] = useState(false);
  useEffect(() => {
    onNiezapisane?.(kolejkaDirty);
    return () => onNiezapisane?.(false);
  }, [kolejkaDirty, onNiezapisane]);
  // Blokada routera obejmuje pasek, przyciski i „wstecz"/„dalej" przeglądarki;
  // odświeżenie i wpisanie innego adresu łapie beforeunload w Kolejka.jsx.
  const blokada = useBlocker(({ currentLocation, nextLocation }) =>
    kolejkaDirty && currentLocation.pathname !== nextLocation.pathname);
  // Wylogowanie nie zmienia adresu, więc blokada routera go nie widzi (#193).
  // Usuwa też zmiany offline i stare reguły z tego urządzenia (#200, #215).
  const [pytaOWylogowanie, setPytaOWylogowanie] = useState(false); // false, 'zapis' (trwa tylko inny zapis) albo 'zmiany'
  useSyncExternalStore(poZmianieNiezapisanych, trwaInnyZapis); // otwarte pytanie ma wiedzieć, że zapis się skończył
  const wyloguj = () => {
    const { niewyslane, reguly, innyZapis } = ileDoUtraty(user, wToku);
    if (kolejkaDirty || innyZapis || niewyslane + reguly > 0) setPytaOWylogowanie(innyZapis && niewyslane === 0 ? 'zapis' : 'zmiany');
    else onLogout();
  };

  // Budżety dla bieżącego okresu — własny hook, niezależny od fetchData
  const budzety = useBudgets({
    month: okresDanych.month,
    year: okresDanych.year,
    enabled: !isOffline,
  });

  const { budgets, blad: bladBudzetow, refresh: refreshBudgets } = budzety;

  const kolejka = useKolejkaLicznik({
    month: okresDanych.month,
    year: okresDanych.year,
    enabled: !isOffline,
  });

  const availableYears = useAvailableYears({ enabled: !isOffline });

  // Niewysłane zmiany: pasek, lista i wysyłka (sama po powrocie sieci).
  // null = lista zamknięta; `usuwanaId` = otwarta, bo ta transakcja czeka na usunięcie.
  const [listaNiewyslanych, setListaNiewyslanych] = useState(null);
  const pokazNiewyslane = listaNiewyslanych !== null;
  const pokazUsuwana = (usuwanaId) => setListaNiewyslanych({ usuwanaId });
  const { operacje: niewyslane, wyslane, pendingCount, isSyncing, refreshPendingCount, wyslij, usun } = usePendingOperations({
    isOffline,
    userId: user?.id,
    onSynced: () => {
      uniewaznijLata();
      return fetchData(!slownikiGotowe);
    },
    addToast,
  });
  // Niewysłane zmiany stoją na liście i liczą się do sum miesiąca i roku (#243).
  const zmiany = useMemo(() => ({ operacje: niewyslane, wyslane }), [niewyslane, wyslane]);
  const { zSerwera, lista } = useZNiewyslanymi(pobraneTransakcje, zmiany, okresDanych);
  const transakcje = useMemo(() => liczone(lista), [lista]);

  // Zmiany z innych urządzeń i powrót do aplikacji. Każdy widok sam odświeża
  // to, co pokazuje; unieważnienie lat odświeża otwarty Rok.
  useSynchronizacja({ userId: user?.id, isOffline, wstrzymane: isSyncing });
  useZmianaDanych(['transakcje'], uniewaznijLata);

  const { zmienionaObok, wlasna, zapisywana, niepewna } = useZmianaObok({
    edytowana: editingTransaction, userId: user?.id, isOffline, transakcje: zSerwera,
  });
  const { isSaving, wToku, addTransaction, editTransaction, deleteTransaction } = useTransactionActions({
    isOffline,
    userId: user?.id,
    transakcje: zSerwera,
    refresh: fetchData,
    refreshPendingCount,
    wyslijKolejke: wyslij,
    onUsuwana: pokazUsuwana,
    onZapis: zapisywana,
    addToast,
  });

  const filters = useTransactionFilters(lista, { widoczne: widok?.id === 'miesiac' });
  const { selectedCategory, toggleCategory, clearFilters } = filters;

  // Otwórz formularz edycji — razem z czekającymi zmianami, jeśli są (#249). Zapis
  // obejmie to, co zmieniło się względem tego stanu (#255).
  const handleOpenEdit = (transaction) => {
    const czeka = czekajacaWersja(user?.id, transaction.id);
    if (czeka?.usuwana) {
      pokazUsuwana(transaction.id);
      return;
    }
    const { niewyslana: _niewyslana, ...wiersz } = transaction;
    setEditingTransaction({
      ...zCzekajacymi(user?.id, wiersz), podstawa: czeka?.wersja ?? null,
      zListy: zSerwera.find(t => t.id === wiersz.id) ?? wiersz,
    });
    setShowForm(true);
  };
  const przeszkoda = !zmienionaObok ? null : wlasna ? ZAPISANO_WCZESNIEJSZA : ZMIENIONO_OBOK;
  // Na bieżąco: zmiana może się wysłać przy otwartym formularzu.
  const czekajaceEdytowanej = editingTransaction
    ? niewyslane.filter(op => kluczTransakcji(op) === editingTransaction.id) : [];
  const oNiewyslanej = zmienionaObok || czekajaceEdytowanej.length === 0 ? null
    : czekajaceEdytowanej.at(-1).action === 'addTransakcja'
      ? 'Ta transakcja nie jest jeszcze wysłana.'
      : 'Wcześniejsza zmiana tej transakcji nie jest jeszcze wysłana. Formularz już ją zawiera.';
  const handleDelete = (id) => {
    if (czekajacaWersja(user?.id, id)?.usuwana) pokazUsuwana(id);
    else setConfirmDeleteId(id);
  };

  // Numer otwartego formularza: zapis zamyka tylko ten, z którego wyszedł.
  const nrFormularzaRef = useRef(0);
  const zamknijFormularz = () => {
    nrFormularzaRef.current++;
    setShowForm(false);
    setEditingTransaction(null);
  };
  const handleCloseForm = () => {
    zamknijFormularz();
    // Lista może mieć jeszcze wersję sprzed tamtej zmiany, także własnej, której
    // zapis nie dostał odpowiedzi (#257). Ze spinnerem, żeby nie dało się z niej
    // otworzyć edycji, zanim przyjdzie aktualna.
    if ((zmienionaObok || (editingTransaction && niepewna(editingTransaction.id))) && !isOffline) fetchData();
  };

  const handleSubmitForm = async (transakcja) => {
    if (przeszkoda) {
      addToast(przeszkoda, 'error');
      return;
    }
    const nr = nrFormularzaRef.current;
    const ok = editingTransaction
      ? await editTransaction(editingTransaction, transakcja)
      : await addTransaction(transakcja);
    if (ok && nr === nrFormularzaRef.current) zamknijFormularz();
  };

  // Zmiana okresu podmienia adres (replace) — „wstecz" wraca do poprzedniego
  // widoku, a nie przez kolejne przeglądane miesiące.
  const pokazMiesiac = (miesiac) => navigate(adresPozycji(POZYCJA.miesiac, { miesiac }), { replace: true });
  const pokazRok = (rok) => navigate(adresPozycji(POZYCJA.rok, { rok }), { replace: true });
  // Strzałki liczą od adresu, nie od stanu: na wolnym telefonie render nie
  // nadąża za dotknięciami, a adres zmienia się od razu.
  const zAdresu = (czytaj) => czytaj(window.location.pathname.split('/')[3]);
  const przesunMiesiac = (delta) => {
    const { month, year } = zAdresu(czytajMiesiac) ?? currentPeriod;
    pokazMiesiac(computeMonthChange(month, year, delta));
  };
  const przesunRok = (delta) => {
    const rok = (zAdresu(czytajRok) ?? selectedYear) + delta;
    if (delta < 0 ? rok >= minYear : rok <= maxYear) pokazRok(rok);
  };

  // Nowy miesiąc czyści wyszukiwanie, żeby filtr z poprzedniego nie ukrywał
  // danych — także gdy miesiąc zmienił się przez historię przeglądarki.
  useEffect(() => {
    clearFilters();
  }, [currentPeriod.month, currentPeriod.year, clearFilters]);

  // Tytuł karty, przewinięcie na górę i focus po zmianie widoku. Przy „wstecz"
  // przewinięcie przywraca przeglądarka.
  const tytulRef = useRef(null);
  const wstecz = useNavigationType() === 'POP';
  const modul = MODULY.find(m => m.pozycje.some(p => p.id === widok?.id));
  const tytul = widok?.etykieta ?? 'Budżet Domowy';
  useEffect(() => {
    document.title = widok ? `${widok.etykieta} · Budżet Domowy` : 'Budżet Domowy';
  }, [widok]);
  // Lista niewysłanych oddaje focus paskowi, a ten znika po wysłaniu wszystkiego.
  const bylaListaRef = useRef(false);
  useEffect(() => {
    if (bylaListaRef.current && !pokazNiewyslane && document.activeElement === document.body) {
      tytulRef.current?.focus({ preventScroll: true });
    }
    bylaListaRef.current = pokazNiewyslane;
  }, [pokazNiewyslane]);
  const poprzedniWidok = useRef(widok?.id);
  useEffect(() => {
    if (poprzedniWidok.current === widok?.id) return;
    poprzedniWidok.current = widok?.id;
    if (!wstecz) window.scrollTo(0, 0);
    // Element, który miał focus, zniknął razem z widokiem (np. „Rozlicz").
    if (document.activeElement === document.body) tytulRef.current?.focus({ preventScroll: true });
  }, [widok, wstecz]);

  // Obliczenia — memoizowane, korzystają z pure helperów z utils/calculations.
  const przychody = useMemo(() => calculateIncome(transakcje), [transakcje]);
  const wydatki = useMemo(() => calculateExpenses(transakcje), [transakcje]);
  const bilans = roundTo2(przychody - wydatki);

  // Stan nawigacji okresu — wspólny dla widoku miesięcznego i rocznego
  const isCurrentMonth =
    currentPeriod.month === getCurrentMonth().month &&
    currentPeriod.year === getCurrentMonth().year;
  const currentYear = new Date().getFullYear();
  const minYear = availableYears ? Math.min(...availableYears) : ROK_OD;
  const maxYear = availableYears ? Math.max(...availableYears) : currentYear;

  // Jedno zdanie o tym, czego brakuje w Miesiącu (#239). Bez sieci i gdy nie ma
  // samego miesiąca, mówią o tym inne komunikaty.
  const brakuje = [
    ...niepobraneSlowniki,
    bladBudzetow && 'limitów budżetów',
    kolejka.blad && 'liczby operacji do rozliczenia',
  ].filter(Boolean);
  const ponowBrakujace = () => {
    sprawdzOdswiezanie();
    if (niepobraneSlowniki.length > 0 || miesiacNiepobrany) fetchData();
    if (bladBudzetow) refreshBudgets();
    if (kolejka.blad) kolejka.refresh();
  };

  const widokMiesiaca = isLoading ? <Wczytywanie /> : !miesiacWczytany ? (
    <NieWczytano czego="tego miesiąca" powod={isOffline ? brakPolaczenia() : powod} onPonow={ponowBrakujace}>
      <Button variant="secondary" onClick={() => setShowForm(true)}>Dodaj</Button>
    </NieWczytano>
  ) : (
    <>
      {isOffline || miesiacNiepobrany ? <Nieaktualne isOffline={isOffline} powod={powod} onPonow={ponowBrakujace} />
        : brakuje.length > 0 && (
          <Ostrzezenie onPonow={ponowBrakujace}>
            {niePobrano(brakuje)}{kolejka.blad && ' Sumy mogą być niepełne.'}
          </Ostrzezenie>
        )}
      {kolejka.wMiesiacu > 0 && (
        <div role="status" className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800 flex flex-wrap items-center justify-between gap-2">
          <span>
            {kolejka.wMiesiacu} {kolejka.wMiesiacu === 1 ? 'operacja' : 'operacji'} z tego miesiąca czeka na rozliczenie — sumy są niepełne
          </span>
          <button onClick={() => przejdzDo('kolejka')} className="font-medium text-amber-900 hover:underline">
            Rozlicz
          </button>
        </div>
      )}

      {/* Karty podsumowania */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <SummaryCard
          title="Przychody"
          amount={przychody}
          icon={Icons.TrendingUp}
          type="income"
        />
        <SummaryCard
          title="Wydatki"
          amount={wydatki}
          icon={Icons.TrendingDown}
          type="expense"
        />
        <SummaryCard
          title="Bilans"
          amount={bilans}
          icon={Icons.Wallet}
          type="balance"
        />
      </div>

      {/* Wykresy kategorii */}
      <Suspense fallback={<div className="h-72 rounded-3xl bg-white/50 border border-gray-100 animate-pulse" />}>
        <CategoryCharts
          transakcje={transakcje}
          budgets={budgets}
          currentPeriod={currentPeriod}
          selectedCategory={selectedCategory}
          onSelectCategory={toggleCategory}
        />
      </Suspense>

      <TransactionList
        totalCount={transakcje.length}
        {...filters}
        onAdd={() => setShowForm(true)}
        onEdit={handleOpenEdit}
        onDelete={handleDelete}
      />
    </>
  );

  // Widok wymagający sieci i słowników (kategorie, osoby) już przy montowaniu:
  // propozycje kategorii, wartości początkowe. Po pierwszym udanym pobraniu
  // zostaje na ekranie — późniejsze odświeżenia go nie odmontowują.
  const zeSlownikami = (element) => (
    <TylkoOnline isOffline={isOffline}>
      {slownikiGotowe ? element : isLoading ? <Wczytywanie /> : (
        <NieWczytano czego="kategorii i osób" powod={powod} onPonow={fetchData} />
      )}
    </TylkoOnline>
  );

  const nawigacja = { user, onLogout: wyloguj, isOffline, kolejkaLiczba: kolejka.wszystkie, aktywnaId: widok?.id, okresy, zwinieteModuly, onZwinModul: przelaczModul };
  // Jedno okno dla zmiany widoku i wylogowania. Przy zablokowanej nawigacji
  // historię przestawia router, więc okno nie dokłada wtedy własnego wpisu.
  // Skok o kilka wpisów wstecz przy pytaniu o wylogowanie zatrzymuje blokada,
  // więc oba pytania są wtedy otwarte i każda decyzja zamyka oba (#204).
  const zablokowana = blokada.state === 'blocked';
  const porzucenie = (zablokowana || pytaOWylogowanie) && {
    historia: !zablokowana,
    ...(!zablokowana && pytanieOWylogowanie({ ...ileDoUtraty(user, wToku), bylInnyZapis: pytaOWylogowanie === 'zapis', wysylanie: isSyncing || wToku > 0, kolejkaDirty })),
    onConfirm: () => {
      setPytaOWylogowanie(false);
      if (zablokowana) blokada.proceed();
      else onLogout();
    },
    onCancel: () => {
      setPytaOWylogowanie(false);
      if (zablokowana) blokada.reset();
    },
  };
  const doMiesiaca = <Navigate to={adresPozycji(POZYCJA.miesiac, okresy)} replace />;

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 via-gray-100 to-indigo-50">
      <PasekBoczny {...nawigacja} zwiniety={zwiniety} onZwin={przelaczPasek} />

      <div className={`pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] ${zwiniety ? 'lg:pl-18' : 'lg:pl-60'}`}>
        {/* Baner i nagłówek przyklejone razem — bezpieczny obszar u góry
            (wcięcie iPhone'a) należy do tego, co jest najwyżej. */}
        <div className="sticky top-0 z-30">
          <OfflineBanner
            isOffline={isOffline}
            pendingCount={pendingCount}
            isSyncing={isSyncing}
            onPokaz={() => setListaNiewyslanych({})}
            onWyslij={() => wyslij({ reczna: true })}
          />
          <AppHeader
            tytul={tytul}
            modul={modul?.etykieta}
            widok={widok?.id}
            tytulRef={tytulRef}
            podBanerem={isOffline || pendingCount > 0}
            currentPeriod={currentPeriod}
            isCurrentMonth={isCurrentMonth}
            onChangeMonth={przesunMiesiac}
            onCurrentMonth={() => pokazMiesiac(getCurrentMonth())}
            selectedYear={selectedYear}
            onChangeYear={przesunRok}
            onCurrentYear={() => pokazRok(currentYear)}
            currentYear={currentYear}
            minYear={minYear}
            maxYear={maxYear}
          />
        </div>

        <main className="max-w-4xl mx-auto px-4 pt-6 pb-[calc(8rem+env(safe-area-inset-bottom))] lg:pb-20 space-y-6">
          {/* Komunikat błędu; Pulpit, Miesiąc, widoki czekające na słowniki i baner braku sieci mówią o nim same */}
          {error && !naPulpicie && widok?.id !== 'miesiac' && slownikiGotowe && !isOffline && (
            <div role="alert" className="rounded-2xl bg-rose-50 border border-rose-200 p-4 text-rose-700 text-sm">
              {error}
              <button
                onClick={() => fetchData()}
                className="ml-2 font-medium hover:underline"
              >
                Spróbuj ponownie
              </button>
              <button
                onClick={ukryjBlad}
                className="ml-4 font-medium hover:underline"
              >
                Zamknij
              </button>
            </div>
          )}

          <Suspense key={widok?.id} fallback={<Wczytywanie />}>
            <Routes>
              <Route
                path={PULPIT.sciezka}
                element={(
                  <Pulpit
                    okres={okresDanych}
                    isOffline={isOffline}
                    miesiac={{ transakcje, isLoading, wczytany: miesiacWczytany, niepobrany: miesiacNiepobrany, powod, refresh: fetchData }}
                    budzety={budzety}
                    kolejka={kolejka}
                  />
                )}
              />
              <Route path={`${MIESIAC}/:okres?`} element={miesiacZAdresu ? widokMiesiaca : doMiesiaca} />
              <Route
                path={`${ROK}/:okres?`}
                element={rokZAdresu
                  ? <YearlySummary year={selectedYear} zmiany={zmiany} />
                  : <Navigate to={adresPozycji(POZYCJA.rok, okresy)} replace />}
              />
              <Route
                path={POZYCJA.kolejka.sciezka}
                element={zeSlownikami(
                  <Kolejka
                    kategorie={kategorie}
                    osoby={osoby}
                    bezSesji={bezSesji}
                    czySesjaTrwa={czySesjaTrwa}
                    onDirtyChange={setKolejkaDirty}
                    onZmiana={() => {
                      kolejka.refresh();
                      fetchData(false);
                    }}
                  />
                )}
              />
              <Route
                path={POZYCJA.budzety.sciezka}
                element={zeSlownikami(
                  <Budgets
                    kategorie={kategorie}
                    month={currentPeriod.month}
                    year={currentPeriod.year}
                    osoby={osoby}
                    onSaved={refreshBudgets}
                  />
                )}
              />
              <Route
                path={POZYCJA.import.sciezka}
                element={zeSlownikami(
                  <CSVImport osoby={osoby} onSaved={kolejka.refresh} onOpenKolejka={() => przejdzDo('kolejka')} />
                )}
              />
              <Route
                path={POZYCJA.oszczednosci.sciezka}
                element={<TylkoOnline isOffline={isOffline}><Oszczednosci /></TylkoOnline>}
              />
              <Route
                path={POZYCJA.gaz.sciezka}
                element={<TylkoOnline isOffline={isOffline}><Gaz /></TylkoOnline>}
              />
              <Route
                path={POZYCJA.woda.sciezka}
                element={<TylkoOnline isOffline={isOffline}><Woda /></TylkoOnline>}
              />
              <Route
                path={POZYCJA.paliwo.sciezka}
                element={<TylkoOnline isOffline={isOffline}><Paliwo /></TylkoOnline>}
              />
              <Route
                path={USTAWIENIA.sciezka}
                element={zeSlownikami(
                  <SettingsPanel
                    kategorie={kategorie}
                    osoby={osoby}
                    transakcje={transakcje}
                    onKategorieChange={setKategorie}
                    onOsobyChange={setOsoby}
                  />
                )}
              />
              {Object.entries(PRZENIESIONE).map(([stary, nowy]) => (
                <Route key={stary} path={stary} element={<Navigate to={nowy} replace />} />
              ))}
              {modul?.id === 'prad' && <Route path="/prad/*" element={<TylkoOnline isOffline={isOffline}><Prad widok={widok.id} /></TylkoOnline>} />}
              {/* „/" (start PWA, link z e-maila) i nieznane adresy */}
              <Route path="*" element={<Navigate to={PULPIT.sciezka} replace />} />
            </Routes>
          </Suspense>
        </main>
      </div>

      <PasekDolny {...nawigacja} />

      {/* Formularz */}
      {showForm && (
        <TransactionForm
          onSubmit={handleSubmitForm}
          onClose={handleCloseForm}
          {...listyFormularza}
          wczytywanie={isLoading}
          isOffline={isOffline}
          onPonow={fetchData}
          isLoading={isSaving}
          editData={editingTransaction}
          niewyslana={oNiewyslanej}
          przeszkoda={przeszkoda}
        />
      )}

      {/* Potwierdzenie usunięcia transakcji */}
      {confirmDeleteId !== null && (
        <ConfirmDialog
          title="Usunąć transakcję?"
          message="Tej operacji nie można cofnąć."
          onConfirm={() => {
            const id = confirmDeleteId;
            setConfirmDeleteId(null);
            deleteTransaction(id);
          }}
          onCancel={() => setConfirmDeleteId(null)}
        />
      )}

      {pokazNiewyslane && (
        <NiewyslaneZmiany
          operacje={niewyslane}
          usuwanaId={listaNiewyslanych.usuwanaId}
          isOffline={isOffline}
          isSyncing={isSyncing}
          onWyslij={() => wyslij({ reczna: true })}
          onUsun={usun}
          onClose={() => setListaNiewyslanych(null)}
        />
      )}

      {/* Wyjście z kolejki albo wylogowanie z niezatwierdzonymi zmianami */}
      {porzucenie && (
        <ConfirmDialog
          title="Porzucić niezatwierdzone zmiany?"
          message="Kategorie i inne zmiany w kolejce, których nie zatwierdzono, nie są nigdzie zapisywane."
          confirmLabel="Porzuć"
          cancelLabel="Zostań"
          isWarning
          {...porzucenie}
        />
      )}

      {/* FAB dla mobile */}
      {!showForm && !isLoading && widok?.id === 'miesiac' && (
        <button
          onClick={() => setShowForm(true)}
          aria-label="Dodaj transakcję"
          className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 md:hidden rounded-full bg-gradient-to-r from-indigo-500 to-purple-600 p-4 text-white shadow-2xl shadow-indigo-400 hover:scale-110 transition-transform"
        >
          <Icons.Plus />
        </button>
      )}
    </div>
  );
}
