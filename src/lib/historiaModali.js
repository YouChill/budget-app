// Wpisy modali w historii przeglądarki — systemowy „wstecz" (istotny w PWA na
// telefonie) zamyka modal zamiast zmieniać widok. Współpracuje z React
// Routerem: wpis modala ma ten sam adres i kolejny numer (idx), więc router
// widzi cofnięcie modala jako przejście na tę samą stronę.

// O tym, co zamknąć, decyduje położenie w historii, a nie liczenie zdarzeń:
// wpisy modali są zamienne, więc wystarczy porównać, ile ich jest pod nami,
// z liczbą otwartych modali. Liczniki gubiły się przy szybkim otwieraniu
// i zamykaniu (#234).

// Otwarte modale, od dołu. `wstecz`: „wstecz" zabrało już wpis modala, więc nie
// dostaje nowego, nawet jeśli sam się jeszcze nie zamknął.
const stos = [];
// Numer (idx) wpisu, na którym otwarto pierwszy modal.
let baza = null;
// Ile wpisów modali ma być w historii po zakończeniu trwającego cofania.
let wpisy = 0;
// Nasze cofnięcie trwa (go() jest asynchroniczne). Do jego końca nie dokładamy
// wpisów, bo cofnęłoby nowy zamiast starego.
let cofanie = null;

const LIMIT_MS = 500;

// Ile wpisów modali zostało pod nami. Wpis modala niesie swój numer; wpis bez
// numeru powyżej bazy to widok otwarty przez router znad modala — nic nie zabrano.
function zostalo() {
  const stan = window.history.state;
  return (stan?.idx ?? 0) <= baza ? 0 : stan.modal ?? wpisy;
}

function koniecCofania() {
  clearTimeout(cofanie);
  cofanie = null;
}

// Doprowadza historię do stanu „jeden wpis na otwarty modal".
function uzgodnij() {
  if (cofanie !== null || baza === null) return;
  const potrzebne = stos.filter(m => !m.wstecz).length;
  while (wpisy < potrzebne) {
    const idx = (window.history.state?.idx ?? 0) + 1;
    wpisy++;
    window.history.pushState({ ...window.history.state, idx, modal: wpisy }, '');
  }
  if (wpisy > potrzebne) {
    wpisy = potrzebne;
    // Poza wpisem modala nie cofamy. Skok o kilka wpisów mógł go już opuścić,
    // zanim modal się o tym dowiedział, i cofnięcie zmieniłoby cel tego skoku
    // (#204); tak samo router mógł przejść do innego widoku.
    const nadmiar = (window.history.state?.modal ?? 0) - potrzebne;
    if (nadmiar > 0) {
      // Bezpiecznik: gdyby popstate nie nadszedł, następne okna mają działać.
      cofanie = setTimeout(() => { cofanie = null; uzgodnij(); }, LIMIT_MS);
      window.history.go(-nadmiar);
      return;
    }
  }
  if (stos.length === 0) {
    baza = null;
    window.removeEventListener('popstate', onPopState);
  }
}

function onPopState() {
  koniecCofania();
  // Mniej wpisów, niż sami zostawiliśmy: resztę zabrał użytkownik.
  const zabrane = Math.max(0, wpisy - zostalo());
  wpisy -= zabrane;
  const doZamkniecia = zabrane > 0 ? stos.filter(m => !m.wstecz).slice(-zabrane) : [];
  doZamkniecia.reverse().forEach(m => { m.wstecz = true; m.zamknij(); });
  uzgodnij();
}

let oczekujace = [];

// history.back() jest asynchroniczne: dopóki bieżący wpis należy do modala,
// cofnięcie jeszcze trwa i zmiana widoku zostałaby cofnięta razem z nim.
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
  if (baza === null) {
    baza = window.history.state?.idx ?? 0;
    wpisy = 0;
    window.addEventListener('popstate', onPopState);
  }
  const modal = { zamknij, wstecz: false };
  stos.push(modal);
  uzgodnij();

  return () => {
    stos.splice(stos.indexOf(modal), 1);
    // Dopiero po bieżącym zadaniu: StrictMode w trybie deweloperskim odmontowuje
    // efekt i od razu montuje go znowu — modal przejmuje wtedy swój wpis (#224).
    queueMicrotask(uzgodnij);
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
