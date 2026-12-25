import { createBrowserRouter } from 'react-router';

// React Router numeruje wpisy historii (history.state.idx) i z różnicy numerów
// wie, o ile cofnąć zablokowane „wstecz". Wpis dodany poza routerem — np. gdy
// supabase-js czyści token z fragmentu adresu (location.hash = '') — nie ma
// numeru i strażnik kolejki by go przepuścił. Nadajemy numer, zanim router
// zobaczy zdarzenie (nasz listener jest zarejestrowany wcześniej).
export function utworzRouter(trasy) {
  // Odświeżenie przy otwartym modalu: wpis zostaje, modala już nie ma.
  if (window.history.state?.modal) {
    window.history.replaceState({ ...window.history.state, modal: undefined }, '');
  }

  let ostatni = window.history.state?.idx ?? 0;
  const numeruj = () => {
    const stan = window.history.state;
    if (stan?.idx == null) window.history.replaceState({ ...stan, idx: ostatni + 1 }, '');
    ostatni = window.history.state.idx;
  };
  window.addEventListener('popstate', numeruj);

  const router = createBrowserRouter(trasy);
  const { dispose } = router;
  router.dispose = () => {
    window.removeEventListener('popstate', numeruj);
    dispose();
  };
  router.subscribe(() => { ostatni = window.history.state?.idx ?? ostatni; });
  return router;
}
