import { useSyncExternalStore } from 'react';
import { czyBezTokenu, poZmianieTokenu } from '../lib/odswiezanieTokenu';

const poZmianieSieci = (fn) => {
  window.addEventListener('offline', fn);
  window.addEventListener('online', fn);
  return () => {
    window.removeEventListener('offline', fn);
    window.removeEventListener('online', fn);
  };
};
const brakSieci = () => !navigator.onLine;

// Bez sieci albo bez tokenu (#258): w obu przypadkach nic nie jest wysyłane.
// useSyncExternalStore sprawdza stan także tuż po rozpoczęciu nasłuchu, więc
// zmiana sieci między narysowaniem a nasłuchem nie przepada.
export function useOffline() {
  const bezSieci = useSyncExternalStore(poZmianieSieci, brakSieci);
  const bezTokenu = useSyncExternalStore(poZmianieTokenu, czyBezTokenu);
  return { isOffline: bezSieci || bezTokenu };
}
