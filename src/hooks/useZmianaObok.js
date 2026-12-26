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
// Z `wlasne` tylko te, po których powstała treść formularza: nowszych on nie zna.
function znaneWersje({ id, podstawa, zListy }, userId, wlasne) {
  const czekaja = getQueuedOperations(userId).filter(op => kluczTransakcji(op) === id);
  return [
    ...(czekaja[0]?.action === 'addTransakcja' ? [BRAK] : []),
    ...(czekaja[0]?.przed ? [trescTransakcji(czekaja[0].przed)] : []),
    ...wlasne.slice(0, Math.max(0, wlasne.lastIndexOf(trescTransakcji(podstawa ?? zListy)))),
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
 *
 * Zgłoszone treści pamiętamy także po zamknięciu formularza, dopóki nie pokaże
 * ich lista miesiąca (`transakcje`), a przy otwartym do jego zamknięcia: zapis przerwany limitem czasu mógł dotrzeć
 * (#257). Formularz ma wtedy starszą treść, więc też nie wolno zapisać, ale to
 * zmiana użytkownika (`wlasna`), nie cudza. `niepewna(id)`: czy jest taka treść.
 */
export function useZmianaObok({ edytowana, userId, isOffline, transakcje }) {
  const [zmieniona, setZmieniona] = useState(null); // { edytowana, wlasna }
  const wlasneRef = useRef(new Map()); // id → zgłoszone treści, od najstarszej
  const wersjeRef = useRef([]);
  const sprawdzRef = useRef(null);

  useEffect(() => {
    if (!edytowana) return;
    const { id, podstawa } = edytowana;
    const sprawdz = (zapis) => { if (zmienionoObok(userId, id, podstawa, zapis)) setZmieniona({ edytowana, wlasna: false }); };
    const poZmianie = (e) => { if (e.key === QUEUE_KEY) sprawdz(e.newValue); };
    window.addEventListener('storage', poZmianie);
    sprawdz(); // zmiana między otwarciem formularza a tym nasłuchem
    return () => window.removeEventListener('storage', poZmianie);
  }, [edytowana, userId]);

  useEffect(() => {
    if (!edytowana) return;
    wersjeRef.current = znaneWersje(edytowana, userId, wlasneRef.current.get(edytowana.id) ?? []);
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
      const tresc = trescTransakcji(wBazie);
      const ktora = wersjeRef.current.indexOf(tresc);
      const wlasne = wlasneRef.current.get(edytowana.id) ?? [];
      const wlasna = wlasne.lastIndexOf(tresc);
      if (wlasna > 0) wlasneRef.current.set(edytowana.id, wlasne.slice(wlasna));
      // Zgłoszona cudza zmiana zostaje, także gdy nadpisze ją spóźniony własny zapis.
      if (ktora < 0) setZmieniona(z => (z?.edytowana === edytowana && !z.wlasna ? z : { edytowana, wlasna: wlasna >= 0 }));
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

  const otwartaId = edytowana?.id;
  useEffect(() => {
    const wlasne = wlasneRef.current;
    if (wlasne.size === 0) return;
    for (const t of transakcje) {
      // Wersja z kolejki, nie z bazy, albo formularz otwarty jeszcze ze starszą.
      if (t._offline || t.id === otwartaId || !wlasne.has(t.id)) continue;
      const nowsze = wlasne.get(t.id).slice(wlasne.get(t.id).lastIndexOf(trescTransakcji(t)) + 1);
      if (nowsze.length > 0) wlasne.set(t.id, nowsze);
      else wlasne.delete(t.id);
    }
  }, [transakcje, otwartaId]);

  const zapisywana = useCallback((id, transakcja) => {
    const tresc = trescTransakcji(transakcja);
    wersjeRef.current.push(tresc);
    wlasneRef.current.set(id, [...(wlasneRef.current.get(id) ?? []), tresc]);
  }, []);
  const niepewna = useCallback((id) => wlasneRef.current.has(id), []);

  const zmienionaObok = edytowana !== null && zmieniona?.edytowana === edytowana;
  return { zmienionaObok, wlasna: zmienionaObok && zmieniona.wlasna, zapisywana, niepewna };
}
