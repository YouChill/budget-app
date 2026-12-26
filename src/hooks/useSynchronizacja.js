import { useCallback, useEffect, useRef } from 'react';
import { utworzPlan } from '../lib/planOdswiezania';
import { oglosZmiany } from '../lib/zmianyDanych';
import { useRealtimeSync } from './useRealtimeSync';

// Po powrocie sieci miesiąc pobiera usePendingOperations (po wysłaniu zmian),
// a resztę zestawiony kanał. To termin na wypadek, gdyby się nie zestawił.
const BEZ_KANALU_MS = 3000;

/**
 * Dane zgodne z innymi urządzeniami (#188): ogłasza zmienione tabele po
 * zdarzeniach z bazy, a wszystkie po zestawieniu kanału, powrocie do aplikacji
 * i powrocie sieci. W ukrytej karcie, bez sieci i gdy `wstrzymane` (trwa
 * wysyłanie zmian offline — lista bez nich mignęłaby stanem sprzed) czeka.
 */
export function useSynchronizacja({ userId, isOffline, wstrzymane }) {
  const wolnoRef = useRef(false);
  const planRef = useRef(null);

  useEffect(() => {
    const plan = utworzPlan({ oglos: oglosZmiany, czyWolno: () => wolnoRef.current && !document.hidden });
    planRef.current = plan;
    const powrot = () => { if (!document.hidden) plan.wszystko(); };
    document.addEventListener('visibilitychange', powrot);
    window.addEventListener('pageshow', powrot);
    window.addEventListener('focus', powrot); // iOS w trybie PWA nie zawsze zgłasza pozostałe
    return () => {
      plan.zamknij();
      document.removeEventListener('visibilitychange', powrot);
      window.removeEventListener('pageshow', powrot);
      window.removeEventListener('focus', powrot);
    };
  }, []);

  const bezSieciRef = useRef(isOffline);
  useEffect(() => {
    wolnoRef.current = !isOffline && !wstrzymane;
    if (bezSieciRef.current && !isOffline) planRef.current.wszystko(BEZ_KANALU_MS);
    bezSieciRef.current = isOffline;
    if (wolnoRef.current) planRef.current.wznow();
  }, [isOffline, wstrzymane]);

  useRealtimeSync({
    userId,
    isOffline,
    onZmiana: useCallback((tabela) => planRef.current.zmiana(tabela), []),
    onPolaczono: useCallback(() => planRef.current.wszystko(0), []),
  });
}
