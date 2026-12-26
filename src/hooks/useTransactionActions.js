import { useRef, useState } from 'react';
import { addToQueue, czekaZmiana } from '../services/offlineQueue';
import * as api from '../services/api';
import { POWODY } from '../lib/bledyWysylki';
import { czyLimitCzasu } from '../lib/limitCzasu';
import { logger } from '../utils/logger';

// Bez odpowiedzi serwera nie wolno mówić „nie udało się”: zapis mógł dotrzeć.
const opisBledu = (err, zwykly, dalej) => {
  if (err.brakTransakcji) return POWODY.usunieta;
  if (czyLimitCzasu(err)) return `Serwer nie odpowiedział na czas i nie wiadomo, czy zmiana dotarła. ${dalej}`;
  if (err.httpStatus === 0) return `Połączenie się urwało i nie wiadomo, czy zmiana dotarła. ${dalej}`;
  return zwykly;
};
const PONOW = 'Spróbuj ponownie, nic nie zapisze się dwa razy.';

// Dodawanie, edycja i usuwanie transakcji — online przez API, offline
// optymistycznie w stanie + kolejka do synchronizacji (usePendingOperations).
// Każda akcja zwraca true, gdy się powiodła (wywołujący zamyka wtedy formularz).
//
// Gdy na wysłanie czeka już zmiana tej samej transakcji, następna też idzie do
// kolejki, także online. Wysłana wprost wyprzedziłaby tamtą: edycja niedodanej
// transakcji „udałaby się” na zerze wierszy, a stara edycja nadpisałaby nową (#236).
export function useTransactionActions({ isOffline, userId, transakcje, setTransakcje, refresh, refreshPendingCount, wyslijKolejke, addToast }) {
  const [isSaving, setIsSaving] = useState(false);

  // `przed`: transakcja sprzed zmiany — do opisu na liście niewysłanych i do
  // przywrócenia, gdy użytkownik usunie z niej zmianę bez sieci.
  const enqueue = (action, payload, przed) => {
    try {
      addToQueue({ action, userId, payload: { action, ...payload }, ...(przed ? { przed } : {}) });
    } catch (err) {
      logger.error('App', err);
      addToast('Nie udało się zapisać zmiany na tym urządzeniu. Brakuje miejsca w pamięci przeglądarki.', 'error');
      return false;
    }
    refreshPendingCount();
    return true;
  };
  const doKolejki = (id) => isOffline || czekaZmiana(userId, id);
  const poZakolejkowaniu = (offline) => {
    addToast(isOffline ? offline : 'Zmiana czeka na wysłanie po wcześniejszej zmianie tej transakcji', isOffline ? 'success' : 'info');
    if (!isOffline) wyslijKolejke();
  };

  // Treści wysłane już pod danym id, z których któraś mogła się zapisać.
  const probyRef = useRef(new Map());

  const addTransaction = async (transakcja) => {
    const { id = crypto.randomUUID(), ...dane } = transakcja;
    const tresc = JSON.stringify(dane);
    const wczesniejsze = probyRef.current.get(id) ?? [];
    // Pod tym id mogła się zapisać inna treść niż teraz w formularzu.
    const poprawiona = wczesniejsze.some(t => t !== tresc);
    if (isOffline) {
      // Optimistic update + queue. Docelowe UUID jest już teraz: ponowienie
      // po zgubionej odpowiedzi nie zrobi duplikatu, a edycja/usunięcie tej
      // transakcji przed synchronizacją trafi w ten sam rekord.
      if (!enqueue('addTransakcja', { transakcja: { ...dane, id } })) return false;
      if (poprawiona) enqueue('updateTransakcja', { id, transakcja: dane });
      setTransakcje([...transakcje.filter(t => t.id !== id), { ...dane, id, _offline: true }]);
      addToast('Transakcja zapisana offline — zsynchronizuje się po połączeniu');
      return true;
    }

    setIsSaving(true);
    try {
      probyRef.current.set(id, [...wczesniejsze, tresc]);
      const result = await api.addTransakcja({ ...dane, id });
      if (result.success) {
        if (result.duplicate && poprawiona) await api.updateTransakcja(id, dane);
        probyRef.current.delete(id);
        await refresh();
        addToast('Transakcja została dodana');
        return true;
      }
      addToast('Nie udało się dodać transakcji', 'error');
    } catch (err) {
      logger.error('App', err);
      addToast(opisBledu(err, 'Błąd podczas zapisywania', PONOW), 'error');
    } finally {
      setIsSaving(false);
    }
    return false;
  };

  const editTransaction = async (id, transakcja) => {
    if (doKolejki(id)) {
      if (!enqueue('updateTransakcja', { id, transakcja }, transakcje.find(t => t.id === id))) return false;
      setTransakcje(transakcje.map(t => (t.id === id ? { ...t, ...transakcja, _offline: true } : t)));
      poZakolejkowaniu('Zmiana zapisana offline — zsynchronizuje się po połączeniu');
      return true;
    }

    setIsSaving(true);
    try {
      const result = await api.updateTransakcja(id, transakcja);
      if (result.success) {
        await refresh();
        addToast('Transakcja została zaktualizowana');
        return true;
      }
      addToast('Nie udało się zaktualizować transakcji', 'error');
    } catch (err) {
      logger.error('App', err);
      addToast(opisBledu(err, 'Błąd podczas aktualizacji', PONOW), 'error');
      if (err.brakTransakcji) await refresh(false);
    } finally {
      setIsSaving(false);
    }
    return false;
  };

  const deleteTransaction = async (id) => {
    if (doKolejki(id)) {
      // Także dla transakcji dodanej offline: kolejka wykona add, potem delete.
      if (!enqueue('deleteTransakcja', { id }, transakcje.find(t => t.id === id))) return false;
      setTransakcje(transakcje.filter(t => t.id !== id));
      poZakolejkowaniu('Usunięcie zapisane offline — zsynchronizuje się po połączeniu');
      return true;
    }

    try {
      const result = await api.deleteTransakcja(id);
      if (result.success !== false) {
        await refresh();
        addToast('Transakcja została usunięta');
        return true;
      }
      addToast('Nie udało się usunąć transakcji', 'error');
    } catch (err) {
      logger.error('App', err);
      addToast(opisBledu(err, 'Błąd podczas usuwania', 'Jeśli transakcja została na liście, usuń ją ponownie.'), 'error');
    }
    return false;
  };

  return { isSaving, addTransaction, editTransaction, deleteTransaction };
}

/**
 * Lista miesiąca po usunięciu niewysłanych zmian bez sieci, gdy nie da się jej
 * pobrać od nowa. `czekaja` to operacje, które zostały w kolejce: dopóki jest
 * wśród nich późniejsza zmiana tej transakcji, na liście widać jej skutek.
 */
export function cofnijUsuniete(transakcje, usuniete, czekaja, { month, year }) {
  const okres = `${year}-${String(month).padStart(2, '0')}`;
  return usuniete.reduce((lista, op) => {
    if (op.action === 'addTransakcja') return lista.filter(t => t.id !== op.payload.transakcja?.id);
    const { przed, payload: { id } } = op;
    const kolejne = czekaja.filter(o => o.payload.id === id);
    if (!przed || kolejne.some(o => o.timestamp >= op.timestamp)) return lista;
    if (op.action === 'updateTransakcja') return lista.map(t => (t.id === id ? przed : t));
    return przed.data?.startsWith(okres) && !lista.some(t => t.id === id) ? [...lista, przed] : lista;
  }, transakcje);
}
