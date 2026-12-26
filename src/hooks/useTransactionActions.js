import { useRef, useState } from 'react';
import { addToQueue, czekajacaWersja, zCzekajacymi, zapiszEdycje } from '../services/offlineQueue';
import * as api from '../services/api';
import { POWODY, czyWynikNieznany } from '../lib/bledyWysylki';
import { czyNieWyszlo, jestPolaczenie } from '../lib/odswiezanieTokenu';
import { czyLimitCzasu } from '../lib/limitCzasu';
import { biezacyUzytkownik, ileWylogowan } from '../lib/wlasciciel';
import { poZapisie, tresc, zmienionePola } from '../lib/zmianyTransakcji';
import { logger } from '../utils/logger';

// Bez odpowiedzi serwera nie wolno mówić „nie udało się”: zapis mógł dotrzeć.
const opisBledu = (err, zwykly, dalej) => {
  if (err.brakTransakcji) return POWODY.usunieta;
  if (czyLimitCzasu(err)) return `Serwer nie odpowiedział na czas i nie wiadomo, czy zmiana dotarła. ${dalej}`;
  if (err.httpStatus === 0) return `Połączenie się urwało i nie wiadomo, czy zmiana dotarła. ${dalej}`;
  return zwykly;
};
export const ZMIENIONO_OBOK = 'Tę transakcję zmieniono lub usunięto w innej karcie albo na innym urządzeniu. Otwórz edycję jeszcze raz.';
export const ZAPISANO_WCZESNIEJSZA = 'Twoja poprzednia zmiana tej transakcji jest już zapisana, ale ten formularz jej nie zawiera. Otwórz edycję jeszcze raz.';
const PONOW = 'Spróbuj ponownie, nic nie zapisze się dwa razy.';
const OFFLINE = {
  dodanie: 'Transakcja zapisana offline — zsynchronizuje się po połączeniu',
  edycja: 'Zmiana zapisana offline — zsynchronizuje się po połączeniu',
  usuniecie: 'Usunięcie zapisane offline — zsynchronizuje się po połączeniu',
};

/**
 * Zapis czekał na nowy token i go nie dostał (awaria albo odmowa sesji), więc
 * serwer na pewno niczego nie wykonał: żądanie nie wyszło albo wróciło z 401.
 */
const bezTokenu = (err) => czyNieWyszlo(err) || Boolean(err?.brakSesji);

// Dodawanie, edycja i usuwanie transakcji — online przez API, offline
// optymistycznie w stanie + kolejka do synchronizacji (usePendingOperations).
// Każda akcja zwraca true, gdy się powiodła (wywołujący zamyka wtedy formularz).
//
// Gdy na wysłanie czeka już zmiana tej samej transakcji, następna też idzie do
// kolejki, także online. Wysłana wprost wyprzedziłaby tamtą: edycja niedodanej
// transakcji „udałaby się” na zerze wierszy, a stara edycja nadpisałaby nową (#236).
// Gdy czeka usunięcie, nie ma czego zmieniać: `onUsuwana(id)` to wyjaśnia (#249).
//
// Do kolejki trafia też zapis, który nie doczekał się tokenu (#278). Autorem jest
// zawsze `userId`, osoba z chwili kliknięcia: w trakcie czekania sesja mogła się
// skończyć, a komponent zniknąć. `onZapis(id, transakcja)`: treść, która za chwilę
// może się znaleźć w bazie.
export function useTransactionActions({ isOffline, userId, transakcje, setTransakcje, refresh, refreshPendingCount, wyslijKolejke, onUsuwana, onZapis, addToast }) {
  const [isSaving, setIsSaving] = useState(false);
  // Żądania bez odpowiedzi, także czekające na token: „Wyloguj” o nich uprzedza.
  const [wToku, setWToku] = useState(0);
  const wyslij = async (zadanie) => {
    setWToku(n => n + 1);
    try {
      return await zadanie();
    } finally {
      setWToku(n => n - 1);
    }
  };

  const brakMiejsca = (err) => {
    logger.error('App', err);
    addToast('Nie udało się zapisać zmiany na tym urządzeniu. Brakuje miejsca w pamięci przeglądarki.', 'error');
  };
  // Lista miesiąca może mieć jeszcze wersję z serwera, starszą niż czekająca.
  const przedUsunieciem = (id, czeka) => {
    const zListy = transakcje.find(t => t.id === id);
    return czeka ? zCzekajacymi(userId, { ...tresc(czeka.wersja), ...zListy, id }) : zListy;
  };

  // `przed`: transakcja sprzed zmiany — do opisu na liście niewysłanych i do
  // przywrócenia, gdy użytkownik usunie z niej zmianę bez sieci.
  const enqueue = (action, payload, przed) => {
    try {
      addToQueue({ action, userId, payload: { action, ...payload }, ...(przed ? { przed } : {}) });
    } catch (err) {
      brakMiejsca(err);
      return false;
    }
    refreshPendingCount();
    return true;
  };
  const poZakolejkowaniu = (co) => {
    addToast(isOffline ? OFFLINE[co] : 'Zmiana czeka na wysłanie', isOffline ? 'success' : 'info');
    if (!isOffline) wyslijKolejke();
  };
  // Zapis bez tokenu trafił do kolejki. Gdy brakuje połączenia albo logowania,
  // wysyłka ruszy sama po ich powrocie. O czekającej zmianie mówi ekran logowania.
  const poBrakuTokenu = (co) => {
    if (biezacyUzytkownik() === null) return;
    if (!jestPolaczenie()) addToast(OFFLINE[co]);
    else {
      addToast('Zmiana czeka na wysłanie', 'info');
      wyslijKolejke();
    }
  };
  /** Do sprawdzenia po błędzie: czy zapis zaczęty teraz ma trafić do kolejki. */
  const pilnujTokenu = () => {
    const wylogowania = ileWylogowan();
    return (err) => bezTokenu(err) && wylogowania === ileWylogowan();
  };

  // Treści wysłane już pod danym id, z których któraś mogła się zapisać.
  const probyRef = useRef(new Map());
  // To samo dla edycji, dopóki otwarty jest ten sam formularz.
  const edycjaRef = useRef({ edytowana: null, proby: [] });

  const addTransaction = async (transakcja) => {
    const { id = crypto.randomUUID(), ...dane } = transakcja;
    const wczesniejsze = probyRef.current.get(id) ?? [];
    // Pod tym id mogła się zapisać inna treść niż teraz w formularzu.
    const zmienione = zmienionePola(wczesniejsze, dane);
    const poprawiona = zmienione.length > 0;
    const poprawka = { ...dane, zmienione };
    const doKolejki = () => {
      // Optimistic update + queue. Docelowe UUID jest już teraz: ponowienie
      // po zgubionej odpowiedzi nie zrobi duplikatu, a edycja/usunięcie tej
      // transakcji przed synchronizacją trafi w ten sam rekord.
      if (!enqueue('addTransakcja', { transakcja: { ...dane, id } })) return false;
      if (poprawiona) enqueue('updateTransakcja', { id, transakcja: poprawka });
      setTransakcje(lista => [...lista.filter(t => t.id !== id), { ...dane, id, _offline: true }]);
      return true;
    };
    if (isOffline) {
      if (!doKolejki()) return false;
      addToast(OFFLINE.dodanie);
      return true;
    }

    const nieDostal = pilnujTokenu();
    setIsSaving(true);
    try {
      probyRef.current.set(id, [...wczesniejsze, dane]);
      const result = await wyslij(() => api.addTransakcja({ ...dane, id }, userId));
      if (result.success) {
        if (result.duplicate && poprawiona) await wyslij(() => api.updateTransakcja(id, poprawka, userId));
        probyRef.current.delete(id);
        await refresh();
        addToast('Transakcja została dodana');
        return true;
      }
      addToast('Nie udało się dodać transakcji', 'error');
    } catch (err) {
      if (nieDostal(err)) {
        if (!doKolejki()) return false;
        poBrakuTokenu('dodanie');
        return true;
      }
      logger.error('App', err);
      addToast(opisBledu(err, 'Błąd podczas zapisywania', PONOW), 'error');
    } finally {
      setIsSaving(false);
    }
    return false;
  };

  // Edycja czekającej transakcji albo bez sieci (`zawsze`). Zwraca null, gdy ma iść wprost do bazy.
  const edytujWKolejce = async (id, transakcja, podstawa, zawsze) => {
    const przed = transakcje.find(t => t.id === id);
    const naLiscie = () => setTransakcje(lista => lista.map(t => (t.id === id ? { ...poZapisie(t, transakcja), _offline: true } : t)));
    setIsSaving(true);
    try {
      const wynik = await zapiszEdycje({ userId, id, transakcja, podstawa, przed });
      if (wynik === 'usuwana') {
        onUsuwana(id);
        return false;
      }
      if (wynik === 'inna') {
        addToast(ZMIENIONO_OBOK, 'error');
        return false;
      }
      if (wynik === 'zapisana') {
        refreshPendingCount();
        naLiscie();
        return true;
      }
      if (!zawsze) return null;
      if (!enqueue('updateTransakcja', { id, transakcja }, przed)) return false;
      naLiscie();
      return true;
    } catch (err) {
      brakMiejsca(err);
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * `edytowana`: transakcja, z którą otwarto formularz, a w niej `podstawa`, czyli
   * czekająca zmiana (null = żadna). Zapisują się pola, którymi `dane` się od niej
   * różnią, i te, które mogła zmienić wcześniejsza próba z tego formularza.
   */
  const editTransaction = async (edytowana, dane) => {
    const { id, podstawa = null } = edytowana;
    if (edycjaRef.current.edytowana !== edytowana) edycjaRef.current = { edytowana, proby: [] };
    const { proby } = edycjaRef.current;
    const zmienione = zmienionePola([edytowana, ...proby], dane);
    if (zmienione.length === 0) {
      addToast('Nic nie zmieniono', 'info');
      return true;
    }
    const transakcja = { ...dane, zmienione };
    onZapis?.(id, transakcja);

    const zakolejkowana = isOffline || czekajacaWersja(userId, id)
      ? await edytujWKolejce(id, transakcja, podstawa, isOffline) : null;
    if (zakolejkowana === false) return false;
    if (zakolejkowana) {
      poZakolejkowaniu('edycja');
      return true;
    }

    const nieDostal = pilnujTokenu();
    setIsSaving(true);
    try {
      const result = await wyslij(() => api.updateTransakcja(id, transakcja, userId));
      if (result.success) {
        await refresh();
        addToast('Transakcja została zaktualizowana');
        return true;
      }
      addToast('Nie udało się zaktualizować transakcji', 'error');
    } catch (err) {
      if (nieDostal(err)) {
        if (!await edytujWKolejce(id, transakcja, podstawa, true)) return false;
        poBrakuTokenu('edycja');
        return true;
      }
      if (czyWynikNieznany(err)) proby.push(dane);
      logger.error('App', err);
      addToast(opisBledu(err, 'Błąd podczas aktualizacji', PONOW), 'error');
      if (err.brakTransakcji) await refresh(false);
    } finally {
      setIsSaving(false);
    }
    return false;
  };

  const deleteTransaction = async (id) => {
    const czeka = czekajacaWersja(userId, id);
    if (czeka?.usuwana) {
      onUsuwana(id);
      return false;
    }
    const doKolejki = (czekajaca) => {
      // Także dla transakcji dodanej offline: kolejka wykona add, potem delete.
      if (!enqueue('deleteTransakcja', { id }, przedUsunieciem(id, czekajaca))) return false;
      setTransakcje(lista => lista.filter(t => t.id !== id));
      return true;
    };
    if (isOffline || czeka) {
      if (!doKolejki(czeka)) return false;
      poZakolejkowaniu('usuniecie');
      return true;
    }

    const nieDostal = pilnujTokenu();
    try {
      const result = await wyslij(() => api.deleteTransakcja(id, userId));
      if (result.success !== false) {
        await refresh();
        addToast('Transakcja została usunięta');
        return true;
      }
      addToast('Nie udało się usunąć transakcji', 'error');
    } catch (err) {
      if (nieDostal(err)) {
        // W trakcie czekania mogło już trafić tam drugie kliknięcie albo zmiana z innej karty.
        const czekajaca = czekajacaWersja(userId, id);
        if (czekajaca?.usuwana) return true;
        if (!doKolejki(czekajaca)) return false;
        poBrakuTokenu('usuniecie');
        return true;
      }
      logger.error('App', err);
      addToast(opisBledu(err, 'Błąd podczas usuwania', 'Jeśli transakcja została na liście, usuń ją ponownie.'), 'error');
    }
    return false;
  };

  return { isSaving, wToku, addTransaction, editTransaction, deleteTransaction };
}

/**
 * Lista miesiąca po usunięciu niewysłanych zmian bez sieci, gdy nie da się jej
 * pobrać od nowa. `czekaja` to operacje, które zostały w kolejce: dopóki jest
 * wśród nich późniejsza zmiana tej transakcji, na liście widać jej skutek, ale już
 * bez usuniętej (#255).
 */
export function cofnijUsuniete(transakcje, usuniete, czekaja, { month, year }) {
  const okres = `${year}-${String(month).padStart(2, '0')}`;
  return usuniete.reduce((lista, op) => {
    if (op.action === 'addTransakcja') return lista.filter(t => t.id !== op.payload.transakcja?.id);
    const { przed, payload: { id } } = op;
    const nastepna = czekaja.findLast(o => o.payload.id === id && o.timestamp >= op.timestamp);
    if (nastepna?.payload.transakcja) {
      return lista.map(t => (t.id === id ? { ...t, ...tresc(nastepna.payload.transakcja), id } : t));
    }
    if (!przed || nastepna) return lista;
    if (op.action === 'updateTransakcja') return lista.map(t => (t.id === id ? przed : t));
    return przed.data?.startsWith(okres) && !lista.some(t => t.id === id) ? [...lista, przed] : lista;
  }, transakcje);
}
