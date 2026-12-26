import { useState, useEffect, useSyncExternalStore } from 'react';
import { czyBezTokenu, poZmianieTokenu } from '../lib/odswiezanieTokenu';

// Bez sieci albo bez tokenu (#258): w obu przypadkach nic nie jest wysyłane.
export function useOffline() {
  const [brakSieci, setBrakSieci] = useState(!navigator.onLine);
  const bezTokenu = useSyncExternalStore(poZmianieTokenu, czyBezTokenu);

  useEffect(() => {
    const handleOffline = () => setBrakSieci(true);
    const handleOnline = () => setBrakSieci(false);

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  return { isOffline: brakSieci || bezTokenu };
}
