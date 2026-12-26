import { useCallback, useEffect, useRef, useState } from 'react';
import { QUEUE_KEY, getQueuedOperations, kluczTransakcji, zmienionoObok } from '../services/offlineQueue';
import * as api from '../services/api';
import { polaZapisu, wartosciGrup } from '../lib/zmianyTransakcji';
import { useZmianaDanych } from './useZmianaDanych';

// Edycja zapisuje tylko zmienione pola (#255), więc w bazie powstaje wynik
// scalenia, a nie treść formularza. Dlatego porównujemy każde pole osobno (typ,
// kategorię i podkategorię razem): czy jego wartość mogła się tam znaleźć bez
// cudzej zmiany. „Wartości” to { data, typ, kwota… }, patrz wartosciGrup().

const wartosciZapisu = (transakcja) => wartosciGrup(transakcja, polaZapisu(transakcja));
const maPole = (pole) => (wartosci) => pole in wartosci;
const pasuje = (zapis, wBazie) => Object.keys(zapis).every(pole => zapis[pole] === wBazie[pole]);
const zastepuje = (nowszy, starszy) => Object.keys(starszy).every(pole => pole in nowszy);

// Własne zapisy bez tych, które przykrył nowszy, widoczny już w bazie (`wBazie`):
// powrót do nich to czyjaś zmiana. Z `bezWidocznych` także bez tych, które już
// w niej widać, więc zostają te, które mogą jeszcze dotrzeć.
function aktualneZapisy(wlasne, wBazie, { bezWidocznych }) {
  const widoczny = wlasne.map(zapis => pasuje(zapis, wBazie));
  const ostatni = widoczny.lastIndexOf(true);
  return wlasne.filter((zapis, i) => (widoczny[i] ? !bezWidocznych
    : !(i < ostatni && zastepuje(wlasne[ostatni], zapis))));
}

// Wartości każdego pola, które baza może mieć bez cudzej zmiany, od najstarszej: ta
// z listy i każda czekająca na wysłanie. Z `wlasne` tylko te, po których powstała
// treść formularza: nowszych on nie zna. Niedodanej transakcji w bazie jeszcze nie
// ma (`bezWiersza`).
function znaneWartosci(edytowana, userId, wlasne) {
  const czekaja = getQueuedOperations(userId).filter(op => kluczTransakcji(op) === edytowana.id);
  const start = wartosciGrup(edytowana);
  const zapisy = czekaja.filter(op => op.payload.transakcja).map(op => wartosciZapisu(op.payload.transakcja));
  const przed = czekaja[0]?.przed ? wartosciGrup(czekaja[0].przed) : {};
  const zListy = wartosciGrup(edytowana.zListy);
  const pola = Object.fromEntries(Object.keys(start).map((pole) => {
    const moje = wlasne.filter(maPole(pole)).map(w => w[pole]);
    return [pole, [
      ...(pole in przed ? [przed[pole]] : []),
      ...moje.slice(0, Math.max(0, moje.lastIndexOf(start[pole]))),
      zListy[pole],
      ...zapisy.filter(maPole(pole)).map(w => w[pole]),
    ]];
  }));
  return { pola, bezWiersza: czekaja[0]?.action === 'addTransakcja' };
}

/** 'cudza' albo 'wlasna' zmiana, której formularz nie zna; null, gdy żadna. */
function nieznanaZmiana(wBazie, znane, wlasne) {
  if (!wBazie) return znane.bezWiersza ? null : 'cudza';
  const obce = Object.keys(wBazie).filter(pole => !znane.pola[pole]?.includes(wBazie[pole]));
  if (obce.length === 0) return null;
  return obce.every(pole => wlasne.some(w => w[pole] === wBazie[pole])) ? 'wlasna' : 'cudza';
}

/**
 * Czy edytowaną transakcję zmieniono albo usunięto poza tym formularzem: w innej
 * karcie (kolejka offline, #249) albo na innym urządzeniu (#188). Pamiętane do
 * zamknięcia formularza. `edytowana` to transakcja z otwarcia formularza, a w niej
 * `podstawa` (czekająca zmiana) i `zListy` (sam wiersz z listy), albo null.
 *
 * O innym urządzeniu decyduje treść w bazie, a nie samo zdarzenie: własny zapis
 * też je wywołuje, a zmiana mogła przyjść, gdy aplikacja spała. Dlatego
 * formularz przed wysłaniem zgłasza swoje zmiany przez `zapisywana`.
 *
 * Zgłoszone pamiętamy także po zamknięciu formularza, dopóki nie pokaże ich lista
 * miesiąca (`transakcje`), a przy otwartym do jego zamknięcia: zapis przerwany
 * limitem czasu mógł dotrzeć (#257). Formularz ma wtedy starszą treść, więc też nie
 * wolno zapisać, ale to zmiana użytkownika (`wlasna`), nie cudza. `niepewna(id)`:
 * czy jest taki zapis.
 */
export function useZmianaObok({ edytowana, userId, isOffline, transakcje }) {
  const [zmieniona, setZmieniona] = useState(null); // { edytowana, wlasna }
  const wlasneRef = useRef(new Map()); // id → wartości ze zgłoszonych zapisów, od najstarszego
  const znaneRef = useRef({ pola: {}, bezWiersza: false });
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
    znaneRef.current = znaneWartosci(edytowana, userId, wlasneRef.current.get(edytowana.id) ?? []);
    let zamkniety = false;
    let nrWyslanego = 0;
    let nrOdebranego = 0;
    sprawdzRef.current = async () => {
      const nr = ++nrWyslanego;
      let wiersz;
      try {
        wiersz = await api.getTransakcja(edytowana.id);
      } catch {
        return; // sprawdzi następne odświeżenie
      }
      if (zamkniety || nr < nrOdebranego) return;
      nrOdebranego = nr;
      const wBazie = wiersz && wartosciGrup(wiersz);
      const wlasne = wlasneRef.current.get(edytowana.id) ?? [];
      const zmiana = nieznanaZmiana(wBazie, znaneRef.current, wlasne);
      if (wBazie && wlasne.length > 0) {
        wlasneRef.current.set(edytowana.id, aktualneZapisy(wlasne, wBazie, { bezWidocznych: false }));
      }
      // Zgłoszona cudza zmiana zostaje, także gdy nadpisze ją spóźniony własny zapis.
      if (zmiana) {
        setZmieniona(z => (z?.edytowana === edytowana && !z.wlasna ? z : { edytowana, wlasna: zmiana === 'wlasna' }));
      } else if (wBazie) {
        // Starsze już nie wrócą same: powrót do nich to czyjaś zmiana.
        const { pola } = znaneRef.current;
        znaneRef.current = {
          pola: Object.fromEntries(Object.entries(pola).map(([pole, znane]) => [pole, znane.slice(znane.indexOf(wBazie[pole]))])),
          bezWiersza: false,
        };
      }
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
      const czekajace = aktualneZapisy(wlasne.get(t.id), wartosciGrup(t), { bezWidocznych: true });
      if (czekajace.length > 0) wlasne.set(t.id, czekajace);
      else wlasne.delete(t.id);
    }
  }, [transakcje, otwartaId]);

  const zapisywana = useCallback((id, transakcja) => {
    const zapis = wartosciZapisu(transakcja);
    for (const pole of Object.keys(zapis)) znaneRef.current.pola[pole]?.push(zapis[pole]);
    wlasneRef.current.set(id, [...(wlasneRef.current.get(id) ?? []), zapis]);
  }, []);
  const niepewna = useCallback((id) => wlasneRef.current.has(id), []);

  const zmienionaObok = edytowana !== null && zmieniona?.edytowana === edytowana;
  return { zmienionaObok, wlasna: zmienionaObok && zmieniona.wlasna, zapisywana, niepewna };
}
