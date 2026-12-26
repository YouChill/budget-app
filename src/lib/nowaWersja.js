import { saNiezapisane, poZmianieNiezapisanych } from './niezapisane';
import { pierwszaProba, przeladujStrone } from './przeladowanie';
import { logger } from '../utils/logger';

// Przejście na nową wersję po wdrożeniu (#196).
//
// Nowy service worker przejmuje karty od razu (pwa.config.js), ale otwarta karta
// działa dalej na starym kodzie, dopóki się nie przeładuje. O tym, czy jest nowa
// wersja, decyduje porównanie: czy index.html, który karta dostałaby teraz,
// wskazuje inne pliki niż te, z których działa. Dzięki temu pierwsza instalacja
// service workera niczego nie przeładowuje, a po przejściu nie ma do czego
// przechodzić drugi raz. Działa to też w przeglądarce bez service workera.

const SWIEZO_MS = 20_000; // tyle po otwarciu lub powrocie wolno przeładować samemu
const ODSTEP_MS = 60_000; // najmniej tyle między sprawdzeniami
const CO_ILE_MS = 30 * 60_000;
const ZWLOKA_MS = 300; // przerwa między kolejnymi żądaniami jednego zapisu to nie koniec
const SPOKOJ_MS = 1500; // pasek nie pojawia się pod palcem
export const KLUCZ_PROBY = 'nowaWersja';

/** Pliki aplikacji wskazane w index.html. */
export const plikiAplikacji = (html) =>
  [...html.matchAll(/\s(?:src|href)="([^"]*\/assets\/[^"]+)"/g)].map(m => m[1]);

let pasek = false;
const sluchacze = new Set();
export const czyPasek = () => pasek;
export function subskrybujPasek(fn) {
  sluchacze.add(fn);
  return () => sluchacze.delete(fn);
}
function ustawPasek(nowy) {
  if (nowy === pasek) return;
  pasek = nowy;
  sluchacze.forEach(fn => fn());
}

/** Uruchamia pilnowanie; zwraca funkcję, która je kończy (testy). */
export function pilnujWersji() {
  const sw = navigator.serviceWorker;
  // Teraz, zanim Vite dopisze do dokumentu pliki kolejnych widoków.
  const moje = plikiAplikacji(document.documentElement.outerHTML);
  const koniec = new AbortController();
  const { signal } = koniec;

  let nowa = null; // pliki nowej wersji albo null
  let rejestracja = null;
  let ostatnioSprawdzono = -Infinity;
  let odKiedy = Date.now(); // otwarcie albo ostatni powrót
  let uzywana = false; // dotknięta od otwarcia albo powrotu
  let ostatniRuch = -Infinity;
  let zegar;

  const ocenZa = (ms) => {
    clearTimeout(zegar);
    zegar = setTimeout(ocen, ms);
  };

  function ocen() {
    if (document.hidden) return; // po powrocie ocenimy jeszcze raz
    // Bez sieci przeładowanie zabrałoby z ekranu dane, których nie ma skąd wziąć.
    if (!nowa || !navigator.onLine) {
      ustawPasek(false);
      return;
    }
    const swiezo = !uzywana && Date.now() - odKiedy < SWIEZO_MS;
    if (swiezo && !saNiezapisane() && pierwszaProba(KLUCZ_PROBY, nowa)) {
      przeladujStrone();
      return;
    }
    if (pasek) return;
    const spokoj = Date.now() - ostatniRuch;
    if (spokoj < SPOKOJ_MS) ocenZa(SPOKOJ_MS - spokoj);
    else ustawPasek(true);
  }

  async function porownaj() {
    try {
      const odpowiedz = await fetch('/index.html', { cache: 'no-cache', signal });
      if (!odpowiedz.ok) return;
      const podawane = plikiAplikacji(await odpowiedz.text());
      if (podawane.length === 0) return; // np. strona logowania do sieci Wi-Fi
      nowa = podawane.some(p => !moje.includes(p)) ? podawane.join(' ') : null;
      ocenZa(ZWLOKA_MS);
    } catch {
      // bez sieci: sprawdzimy następnym razem
    }
  }

  async function sprawdz() {
    if (document.hidden || !navigator.onLine || Date.now() - ostatnioSprawdzono < ODSTEP_MS) return;
    ostatnioSprawdzono = Date.now();
    await porownaj();
    try {
      await rejestracja?.update();
      // iOS nie zawsze zgłasza controllerchange, więc patrzymy też na samą instalację.
      const instalowany = rejestracja?.installing;
      instalowany?.addEventListener('statechange', () => {
        if (instalowany.state === 'activated') porownaj();
      }, { signal });
    } catch (err) {
      logger.warn('nowaWersja', 'nie udało się sprawdzić nowej wersji:', err);
    }
  }

  const powrot = () => {
    if (document.hidden) return;
    odKiedy = Date.now();
    uzywana = false;
    ocenZa(ZWLOKA_MS);
    sprawdz();
  };
  const ruch = () => { ostatniRuch = Date.now(); };
  const dotkniecie = () => {
    ruch();
    uzywana = true;
  };

  document.addEventListener('visibilitychange', powrot, { signal });
  window.addEventListener('pageshow', (e) => { if (e.persisted) powrot(); }, { signal });
  // iOS w trybie PWA nie zawsze zgłasza pozostałe. Samo przejście między oknami
  // to nie powrót, więc tylko sprawdzamy.
  window.addEventListener('focus', sprawdz, { signal });
  window.addEventListener('online', () => { ocenZa(ZWLOKA_MS); sprawdz(); }, { signal });
  window.addEventListener('offline', () => ocenZa(0), { signal });
  for (const zdarzenie of ['pointerdown', 'keydown', 'wheel']) {
    window.addEventListener(zdarzenie, dotkniecie, { signal, capture: true, passive: true });
  }
  window.addEventListener('scroll', ruch, { signal, capture: true, passive: true });
  const przestanSluchac = poZmianieNiezapisanych(() => { if (nowa) ocenZa(ZWLOKA_MS); });
  const okresowo = setInterval(sprawdz, CO_ILE_MS);

  sw?.addEventListener('controllerchange', porownaj, { signal });
  // Dopiero po wczytaniu strony, żeby pobieranie nie spowalniało startu.
  const zarejestruj = async () => {
    try {
      rejestracja = await sw?.register('/sw.js', { scope: '/' }) ?? null;
    } catch (err) {
      logger.warn('nowaWersja', 'rejestracja service workera nie powiodła się:', err);
    }
    if (!signal.aborted) sprawdz();
  };
  if (document.readyState === 'complete') zarejestruj();
  else window.addEventListener('load', zarejestruj, { signal, once: true });

  return () => {
    koniec.abort();
    przestanSluchac();
    clearInterval(okresowo);
    clearTimeout(zegar);
    ustawPasek(false);
  };
}
