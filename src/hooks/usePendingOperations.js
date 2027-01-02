import { useCallback, useEffect, useRef, useState } from 'react';
import { QUEUE_KEY, ZAJETA, getQueuedOperations, processQueue, saDoWyslania, usunZmiane } from '../services/offlineQueue';
import { useNiezapisane } from './useNiezapisane';
import { odmiana } from '../utils/format';
import { logger } from '../utils/logger';

// Odstępy ponowień po błędzie przejściowym: 15 s, 30 s, 1 min… najwyżej 5 min.
const ODSTEP_MS = 15_000;
const MAX_ODSTEP_MS = 5 * 60_000;
const PO_INNEJ_KARCIE_MS = 1000; // jej kolejne operacje to jedno odświeżenie
const odstepPo = (nieudane) => Math.min(ODSTEP_MS * 2 ** (nieudane - 1), MAX_ODSTEP_MS);

const BRAK = [];

const zmian = (n) => `${n} ${odmiana(n, 'zmianę', 'zmiany', 'zmian')}`;

// Niewysłane zmiany użytkownika `userId`: lista, wysyłka i jej ponawianie.
// Wysyłka rusza po powrocie sieci i po zalogowaniu (kolejka leży w localStorage
// i przeżywa sesję), a po błędzie przejściowym sama się powtarza — tylko gdy
// jest sieć i karta jest widoczna. `onSynced` odświeża dane z serwera: po udanej
// wysyłce i po powrocie sieci, nawet gdy nie było czego wysłać. Callbacki są
// trzymane w refach, więc zmiana ich tożsamości nie uruchamia wysyłki.
export function usePendingOperations({ isOffline, userId, onSynced, addToast }) {
  const [operacje, setOperacje] = useState(() => getQueuedOperations(userId));
  const [wyslane, setWyslane] = useState(BRAK); // wysłane w tej sesji strony, po kolei (useZNiewyslanymi)
  const [isSyncing, setIsSyncing] = useState(false);
  useNiezapisane(isSyncing);
  const wasOfflineRef = useRef(isOffline);
  const syncedUserRef = useRef(null);

  const onSyncedRef = useRef(onSynced);
  const addToastRef = useRef(addToast);
  const isOfflineRef = useRef(isOffline);
  useEffect(() => { onSyncedRef.current = onSynced; }, [onSynced]);
  useEffect(() => { addToastRef.current = addToast; }, [addToast]);
  useEffect(() => { isOfflineRef.current = isOffline; }, [isOffline]);

  const trwaRef = useRef(false);
  const zegarRef = useRef(null);
  const nieudaneRef = useRef(0); // wysyłki pod rząd bez żadnego sukcesu
  const odlozonaRef = useRef(null); // czeka, aż karta będzie widoczna
  const wyslijRef = useRef(null);

  // `dotarly`: to, co zniknęło z kolejki, wysłano, a nie usunięto.
  const wKolejceRef = useRef(operacje);
  const odczytaj = useCallback((dotarly) => {
    const teraz = getQueuedOperations(userId);
    const zostaly = new Set(teraz.map(op => op.id));
    const znikly = wKolejceRef.current.filter(op => !zostaly.has(op.id));
    wKolejceRef.current = teraz;
    setOperacje(teraz);
    const czas = performance.now();
    if (dotarly && znikly.length > 0) setWyslane(w => [...w, ...znikly.map(op => ({ op, czas }))]);
    return znikly.length > 0;
  }, [userId]);
  const refreshPendingCount = useCallback(() => { odczytaj(false); }, [odczytaj]);

  const zaplanuj = useCallback((ms) => {
    clearTimeout(zegarRef.current);
    zegarRef.current = null;
    if (isOfflineRef.current || !saDoWyslania(userId)) return;
    zegarRef.current = setTimeout(() => {
      zegarRef.current = null;
      wyslijRef.current();
    }, ms);
  }, [userId]);

  // Wylogowanie odmontowuje aplikację — rozpoczęta wysyłka ma się zatrzymać.
  const odmontowanyRef = useRef(false);
  useEffect(() => {
    odmontowanyRef.current = false;
    return () => {
      odmontowanyRef.current = true;
      clearTimeout(zegarRef.current);
    };
  }, []);

  // `reczna`: „Wyślij ponownie", próbuje też odrzuconych. Tylko ona powiadamia
  // o błędzie; o tym, co czeka, i tak stale mówi pasek. `odswiez`: dane mogły
  // się zestarzeć offline, więc pobierz je bez względu na wynik.
  const wyslij = useCallback(async ({ reczna = false, odswiez = false } = {}) => {
    if (trwaRef.current || !saDoWyslania(userId, { wszystkie: reczna })) {
      if (odswiez) await onSyncedRef.current?.();
      return;
    }
    if (!reczna && document.hidden) {
      odlozonaRef.current = { odswiez: odswiez || Boolean(odlozonaRef.current?.odswiez) };
      return;
    }
    odlozonaRef.current = null;
    clearTimeout(zegarRef.current);
    zegarRef.current = null;
    trwaRef.current = true;
    setIsSyncing(true);
    refreshPendingCount();
    let wynik;
    try {
      wynik = await processQueue(userId, {
        przerwij: () => odmontowanyRef.current,
        wszystkie: reczna,
        poKazdej: () => { if (!odmontowanyRef.current) odczytaj(true); },
      });
    } catch (err) {
      // Bez tego kolejka stałaby do następnego otwarcia aplikacji.
      logger.error('usePendingOperations', 'wysyłka przerwana:', err);
      wynik = { succeeded: 0, ponowic: true, zajeta: false };
    } finally {
      trwaRef.current = false;
      if (!odmontowanyRef.current) {
        setIsSyncing(false);
        refreshPendingCount();
      }
    }
    if (odmontowanyRef.current) return;

    if (wynik.succeeded > 0) addToastRef.current?.(`Wysłano ${zmian(wynik.succeeded)}`);
    const zostalo = getQueuedOperations(userId).length;
    if (reczna && wynik.zajeta) {
      addToastRef.current?.('Zmiany wysyła teraz inna karta', 'info');
    } else if (reczna && zostalo > 0) {
      addToastRef.current?.(`Nie udało się wysłać ${odmiana(zostalo, 'zmiany', 'zmian', 'zmian')} (${zostalo})`, 'error');
    }

    if (wynik.succeeded > 0) nieudaneRef.current = 0;
    if (wynik.ponowic) zaplanuj(odstepPo(++nieudaneRef.current));
    // Bez błędu zostają tylko zmiany dopisane w trakcie — te od razu.
    else zaplanuj(wynik.zajeta ? ODSTEP_MS : 1000);

    if (wynik.succeeded > 0 || odswiez) await onSyncedRef.current?.();
  }, [userId, refreshPendingCount, odczytaj, zaplanuj]);
  useEffect(() => { wyslijRef.current = wyslij; }, [wyslij]);

  useEffect(() => {
    const backOnline = wasOfflineRef.current && !isOffline;
    const newUserOnline = !isOffline && userId && syncedUserRef.current !== userId;
    wasOfflineRef.current = isOffline;
    if (isOffline) {
      clearTimeout(zegarRef.current);
      zegarRef.current = null; // inaczej wyglądałby na ustawiony
    }
    if (!backOnline && !newUserOnline) return;
    if (userId) syncedUserRef.current = userId;
    nieudaneRef.current = 0;
    refreshPendingCount();
    wyslij({ odswiez: backOnline });
  }, [isOffline, userId, wyslij, refreshPendingCount]);

  useEffect(() => {
    const poPowrocieDoKarty = () => {
      const odlozona = odlozonaRef.current;
      if (document.hidden || !odlozona || isOfflineRef.current) return;
      odlozonaRef.current = null;
      wyslijRef.current(odlozona);
    };
    // Kolejkę zmieniła inna karta; mogła się też zamknąć przed ponowieniem.
    const poZmianieWInnejKarcie = (e) => {
      if (e.key !== null && e.key !== QUEUE_KEY) return;
      // Przy sieci tamta karta zwykle wysyła: wpis zostaje na liście, aż przyjdzie nowa (#243).
      if (odczytaj(!isOfflineRef.current) && !isOfflineRef.current) {
        clearTimeout(pobranie);
        pobranie = setTimeout(() => onSyncedRef.current?.(), PO_INNEJ_KARCIE_MS);
      }
      if (!trwaRef.current && !zegarRef.current) zaplanuj(ODSTEP_MS);
    };
    let pobranie;
    document.addEventListener('visibilitychange', poPowrocieDoKarty);
    window.addEventListener('storage', poZmianieWInnejKarcie);
    return () => {
      document.removeEventListener('visibilitychange', poPowrocieDoKarty);
      window.removeEventListener('storage', poZmianieWInnejKarcie);
      clearTimeout(pobranie);
    };
  }, [odczytaj, zaplanuj]);

  /** Usuwa zmianę z listy; zwraca usunięte operacje (pusta tablica = nic nie usunięto). */
  const usun = useCallback(async (id) => {
    let usuniete;
    try {
      usuniete = await usunZmiane(id, userId);
    } catch {
      addToastRef.current?.('Nie udało się usunąć zmiany z tego urządzenia', 'error');
      return [];
    }
    if (usuniete === ZAJETA) {
      addToastRef.current?.('Trwa wysyłanie. Spróbuj usunąć za chwilę.', 'error');
      return [];
    }
    refreshPendingCount();
    if (usuniete.length === 0) return usuniete;
    addToastRef.current?.(`Usunięto ${zmian(usuniete.length)}`);
    if (!isOfflineRef.current) {
      // Za usuniętą mogła czekać następna zmiana tej transakcji.
      if (!zegarRef.current) zaplanuj(0);
      await onSyncedRef.current?.();
    }
    return usuniete;
  }, [userId, refreshPendingCount, zaplanuj]);

  return { operacje, wyslane, pendingCount: operacje.length, isSyncing, refreshPendingCount, wyslij, usun };
}
