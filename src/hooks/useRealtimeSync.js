import { useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { TABELE } from '../lib/zmianyDanych';
import * as api from '../services/api';
import { logger } from '../utils/logger';

// Odstępy ponowień: 2 s, 4 s, 8 s… najwyżej 5 min.
const ODSTEP_MS = 2000;
const MAX_ODSTEP_MS = 5 * 60_000;
// Krótsze połączenie nie zeruje odstępów: kanał zrywany zaraz po zestawieniu
// nie może w kółko pobierać danych i pisać do logu.
const STABILNE_MS = 30_000;

/**
 * Zmiany z innych urządzeń i kart: jeden kanał na wszystkie tabele gospodarstwa.
 * `onZmiana(tabela)` — zdarzenie; treści nie używamy, bo DELETE przy RLS niesie
 * tylko klucz główny. `onPolaczono()` — kanał działa: od poprzedniego połączenia
 * coś mogło umknąć, więc trzeba pobrać dane.
 *
 * Ponawiamy sami, od nowego kanału. Po zamknięciu przez serwer (wygasły token)
 * realtime-js tego nie robi, a przy trwałym błędzie próbowałby co 10 s bez końca.
 * `userId`, nie obiekt: ten zmienia się przy każdym odświeżeniu tokenu, a nowy
 * token przekazuje kanałowi supabase-js.
 */
export function useRealtimeSync({ userId, isOffline, onZmiana, onPolaczono }) {
  const callbacki = useRef({ onZmiana, onPolaczono });
  useEffect(() => { callbacki.current = { onZmiana, onPolaczono }; });

  useEffect(() => {
    if (isOffline || !userId) return;

    let koniec = false;
    let kanal = null;
    let zegar = null;
    let proba = 0;
    let nieudane = 0;
    let polaczonoO = null;

    const zamknij = () => {
      const stary = kanal;
      kanal = null; // jego statusy (CLOSED) nic już nie znaczą
      if (stary) Promise.resolve(supabase.removeChannel(stary)).catch(() => {});
    };

    const ponow = (powod) => {
      zamknij();
      if (polaczonoO !== null && Date.now() - polaczonoO >= STABILNE_MS) nieudane = 0;
      polaczonoO = null;
      if (nieudane === 0) logger.warn('Realtime', 'Brak zmian na żywo, próbuję ponownie', powod);
      zegar = setTimeout(polacz, Math.min(ODSTEP_MS * 2 ** nieudane, MAX_ODSTEP_MS));
      nieudane++;
    };

    const polacz = async () => {
      clearTimeout(zegar);
      zegar = null;
      const nr = ++proba;
      const nieaktualna = () => koniec || nr !== proba;
      try {
        const { household_id: gospodarstwo } = await api.getUserProfile();
        // Świeży token przed dołączeniem: z cudzym albo wygasłym RLS po cichu
        // odcina wszystkie zdarzenia.
        await supabase.realtime.setAuth();
        if (nieaktualna()) return;
        // Nazwa z numerem: poprzedni kanał może się jeszcze zamykać.
        const nowy = supabase.channel(`budzet:${gospodarstwo}:${nr}`, {
          config: { postgres_changes_options: { wait: true } }, // SUBSCRIBED dopiero, gdy zdarzenia płyną
        });
        kanal = nowy;
        for (const table of TABELE) {
          nowy.on(
            'postgres_changes',
            { event: '*', schema: 'budzet', table, filter: `household_id=eq.${gospodarstwo}` },
            () => { if (kanal === nowy) callbacki.current.onZmiana(table); }
          );
        }
        nowy.subscribe((status, err) => {
          if (kanal !== nowy) return;
          if (status === 'SUBSCRIBED') {
            polaczonoO = Date.now();
            callbacki.current.onPolaczono();
          } else {
            ponow(err ?? status);
          }
        });
      } catch (err) {
        if (!nieaktualna()) ponow(err);
      }
    };

    // Po powrocie do aplikacji nie czekamy do końca odstępu.
    const poPowrocie = () => { if (zegar !== null && !document.hidden) polacz(); };
    document.addEventListener('visibilitychange', poPowrocie);
    window.addEventListener('pageshow', poPowrocie);
    polacz();

    return () => {
      koniec = true;
      clearTimeout(zegar);
      document.removeEventListener('visibilitychange', poPowrocie);
      window.removeEventListener('pageshow', poPowrocie);
      zamknij();
    };
  }, [userId, isOffline]);
}
