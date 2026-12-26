// Wpisy modali w historii przeglądarki — systemowy „wstecz" (istotny w PWA na
// telefonie) zamyka modal zamiast zmieniać widok. Współpracuje z React
// Routerem: wpis modala ma ten sam adres i kolejny numer (idx), więc router
// widzi cofnięcie modala jako przejście na tę samą stronę.

// Stos otwartych modali współdzielony przez wszystkie instancje — na popstate
// reaguje wyłącznie modal na szczycie stosu (np. dialog potwierdzenia nad
// formularzem zamyka się jako pierwszy).
const stos = [];
// Licznik popstate'ów do „skonsumowania" — history.back() wywołany przy
// zamknięciu modala nad innym modalem nie może zamknąć tego pod spodem.
let doSkonsumowania = 0;

let oczekujace = [];

// Nasłuch trwa też po zamknięciu ostatniego modala, dopóki nie dotrą cofnięcia
// do skonsumowania. Bez tego dwa modale zamknięte naraz zostawiały licznik,
// który połykał „wstecz" w następnym oknie.
function wylaczNasluch() {
  if (stos.length === 0 && doSkonsumowania === 0) window.removeEventListener('popstate', onPopState);
}

function onPopState() {
  if (doSkonsumowania > 0) {
    doSkonsumowania--;
    wylaczNasluch();
    return;
  }
  const szczyt = stos[stos.length - 1];
  if (szczyt) {
    szczyt.zamknietyWstecz = true;
    szczyt.zamknij();
  }
}

// history.back() jest asynchroniczne: dopóki bieżący wpis należy do modala,
// cofnięcie jeszcze trwa i zmiana widoku zostałaby cofnięta razem z nim.
const LIMIT_MS = 500;
let bezpiecznik;

function sprawdzOczekujace(wymus = false) {
  if (oczekujace.length === 0) return;
  if (!wymus && (stos.length > 0 || window.history.state?.modal)) return;
  window.removeEventListener('popstate', poPopstate);
  // Bezpiecznik należy do tych akcji — nieodwołany wymusiłby następne, zanim
  // ich modal zniknie z historii.
  clearTimeout(bezpiecznik);
  const doWykonania = oczekujace;
  oczekujace = [];
  doWykonania.forEach(fn => fn());
}

// setTimeout: najpierw router musi obsłużyć ten sam popstate.
function poPopstate() {
  setTimeout(() => sprawdzOczekujace(), 0);
}

/** Odkłada wpis modala; zwraca funkcję sprzątającą przy odmontowaniu. */
export function otworzWpisModala(zamknij) {
  const idx = (window.history.state?.idx ?? 0) + 1;
  const wpis = { zamknij, zamknietyWstecz: false };
  stos.push(wpis);
  if (stos.length === 1) window.addEventListener('popstate', onPopState);
  window.history.pushState({ ...window.history.state, idx, modal: true }, '');

  return () => {
    stos.splice(stos.indexOf(wpis), 1);
    wylaczNasluch();
    // Skok o kilka wpisów mógł już opuścić wpis modala, zanim modal się o tym
    // dowiedział — kolejne back() zmieniłoby cel tego skoku (#204).
    const opuszczony = (window.history.state?.idx ?? 0) < idx;
    if (!wpis.zamknietyWstecz && !opuszczony) {
      // Tłumienie potrzebne tylko, gdy pod spodem został inny modal —
      // przy pustym stosie popstate i tak nic nie zamknie.
      if (stos.length > 0) doSkonsumowania++;
      window.history.back();
    }
  };
}

/**
 * Wykonuje `fn`, gdy zamkną się wszystkie modale i ich wpisy znikną
 * z historii. Do zmiany widoku z wnętrza modala.
 */
export function poZamknieciuModali(fn) {
  if (oczekujace.length === 0) {
    window.addEventListener('popstate', poPopstate);
    // Bezpiecznik: gdyby popstate nie nadszedł, nawigacja i tak ma zadziałać.
    bezpiecznik = setTimeout(() => sprawdzOczekujace(true), LIMIT_MS);
  }
  oczekujace.push(fn);
  setTimeout(() => sprawdzOczekujace(), 0);
}
