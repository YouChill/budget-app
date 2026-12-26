import { useCallback, useEffect, useRef, useState } from 'react';
import { QUEUE_KEY, getQueuedOperations, kluczTransakcji, zmienionoObok } from '../services/offlineQueue';
import * as api from '../services/api';
import { useZmianaDanych } from './useZmianaDanych';

const BRAK = 'brak';

/** Treść transakcji do porównania: formularz, kolejka i baza zapisują ją trochę inaczej. */
export const trescTransakcji = (t) => (t
  ? JSON.stringify([
    String(t.data ?? '').slice(0, 10), t.typ, Math.abs(Number(t.kwota)), t.kategoria,
    t.podkategoria || null, t.osoba || null, t.komentarz || null,
  ])
  : BRAK);

// Treści, które baza może mieć bez cudzej zmiany, od najstarszej: ta z listy
// i każda czekająca na wysłanie. Niedodanej transakcji w bazie jeszcze nie ma.
function znaneWersje({ id, zListy }, userId) {
  const czekaja = getQueuedOperations(userId).filter(op => kluczTransakcji(op) === id);
  return [
    ...(czekaja[0]?.action === 'addTransakcja' ? [BRAK] : []),
    ...(czekaja[0]?.przed ? [trescTransakcji(czekaja[0].przed)] : []),
    trescTransakcji(zListy),
    ...czekaja.map(op => trescTransakcji(op.payload.transakcja)),
  ];
}

/**
 * Czy edytowaną transakcję zmieniono albo usunięto poza tym formularzem: w innej
 * karcie (kolejka offline, #249) albo na innym urządzeniu (#188). Pamiętane do
 * zamknięcia formularza. `edytowana` = { id, podstawa, zListy } albo null.
 *
 * O innym urządzeniu decyduje treść w bazie, a nie samo zdarzenie: własny zapis
 * też je wywołuje, a zmiana mogła przyjść, gdy aplikacja spała. Dlatego
 * formularz przed wysłaniem zgłasza swoją treść przez `zapisywana`.
 */
export function useZmianaObok({ edytowana, userId, isOffline }) {
  const [zmieniona, setZmieniona] = useState(null);
  const wersjeRef = useRef([]);
  const sprawdzRef = useRef(null);

  useEffect(() => {
    if (!edytowana) return;
    const { id, podstawa } = edytowana;
    const sprawdz = (zapis) => { if (zmienionoObok(userId, id, podstawa, zapis)) setZmieniona(edytowana); };
    const poZmianie = (e) => { if (e.key === QUEUE_KEY) sprawdz(e.newValue); };
    window.addEventListener('storage', poZmianie);
    sprawdz(); // zmiana między otwarciem formularza a tym nasłuchem
    return () => window.removeEventListener('storage', poZmianie);
  }, [edytowana, userId]);

  useEffect(() => {
    if (!edytowana) return;
    wersjeRef.current = znaneWersje(edytowana, userId);
    let zamkniety = false;
    let nrWyslanego = 0;
    let nrOdebranego = 0;
    sprawdzRef.current = async () => {
      const nr = ++nrWyslanego;
      let wBazie;
      try {
        wBazie = await api.getTransakcja(edytowana.id);
      } catch {
        return; // sprawdzi następne odświeżenie
      }
      if (zamkniety || nr < nrOdebranego) return;
      nrOdebranego = nr;
      const ktora = wersjeRef.current.indexOf(trescTransakcji(wBazie));
      if (ktora < 0) setZmieniona(edytowana);
      // Starsze już nie wrócą same: powrót do nich to czyjaś zmiana.
      else wersjeRef.current = wersjeRef.current.slice(ktora);
    };
    return () => {
      zamkniety = true;
      sprawdzRef.current = null;
    };
  }, [edytowana, userId]);

  // Także przy otwarciu: lista mogła być nieaktualna.
  useEffect(() => {
    if (edytowana && !isOffline) sprawdzRef.current?.();
  }, [edytowana, isOffline]);
  useZmianaDanych(edytowana && !isOffline ? ['transakcje'] : null, () => sprawdzRef.current?.());

  const zapisywana = useCallback((transakcja) => { wersjeRef.current.push(trescTransakcji(transakcja)); }, []);

  return { zmienionaObok: edytowana !== null && zmieniona === edytowana, zapisywana };
}
