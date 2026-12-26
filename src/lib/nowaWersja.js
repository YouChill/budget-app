import { wolnoPrzeladowac, poZmianieNiezapisanych } from './niezapisane';
import { przeladujStrone } from './przeladowanie';
import { jestSiec } from './siec';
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
const ODSTEP_PRZEJSC_MS = 5 * 60_000; // najmniej tyle między samoczynnymi przejściami
const PRZEJECIE_MS = 3000; // tyle czekamy, aż service worker przejmie kartę
const KLUCZ_PRZEJSCIA = 'nowaWersja';

// Ostatnie samoczynne przejście w tej karcie. Serwer może przez chwilę podawać na
// zmianę starą i nową wersję, więc sama zmiana wersji nie chroni przed pętlą.
// W tym samym wpisie zapisuje się public/ratunek.js.
function wolnoSamo(nowa) {
  try {
    const { czas, wersja } = JSON.parse(sessionStorage.getItem(KLUCZ_PRZEJSCIA)) ?? {};
    return czas === undefined || (wersja !== nowa && Math.abs(Date.now() - czas) >= ODSTEP_PRZEJSC_MS);
  } catch {
    return false; // bez pamięci nie da się tego dopilnować
  }
}
function zapamietajPrzejscie(wersja) {
  try {
    sessionStorage.setItem(KLUCZ_PRZEJSCIA, JSON.stringify({ czas: Date.now(), wersja }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Prosi czekający service worker (public/sw-przejecie.js), żeby przejął karty.
 * Bez tego odświeżenie wczytałoby starą wersję. Zwraca, czy żaden już nie czeka.
 */
export async function przejmijCzekajacy() {
  try {
    const rejestracja = await navigator.serviceWorker?.getRegistration();
    const czekajacy = rejestracja?.waiting;
    if (!czekajacy) return true;
    await new Promise((gotowe) => {
      const zegar = setTimeout(gotowe, PRZEJECIE_MS);
      czekajacy.addEventListener('statechange', () => {
        if (czekajacy.state === 'activating') return;
        clearTimeout(zegar);
        gotowe();
      });
      czekajacy.postMessage('przejmij');
    });
    return !rejestracja.waiting;
  } catch (err) {
    logger.warn('nowaWersja', 'service worker nie przejął karty:', err);
    return false;
  }
}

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
  let zablokowana = false; // nowy service worker nie przejął kart mimo prośby
  let sprawdzaSiec = false;
  let przechodzi = false;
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

  const wolnoTeraz = () => nowa && navigator.onLine && !document.hidden
    && !uzywana && Date.now() - odKiedy < SWIEZO_MS && wolnoPrzeladowac();

  async function ocen() {
    if (przechodzi || sprawdzaSiec || document.hidden) return; // po powrocie ocenimy jeszcze raz
    // Bez sieci przeładowanie zabrałoby z ekranu dane, których nie ma skąd wziąć.
    if ((!nowa && !zablokowana) || !navigator.onLine) {
      ustawPasek(false);
      return;
    }
    if (wolnoTeraz() && wolnoSamo(nowa)) {
      sprawdzaSiec = true;
      const siec = await jestSiec();
      sprawdzaSiec = false;
      if (signal.aborted) return;
      if (!siec) { // serwer nie odpowiada: jak bez sieci
        ustawPasek(false);
        return;
      }
      // W trakcie czekania wszystko mogło się zmienić.
      if (!wolnoTeraz()) {
        ocenZa(0);
        return;
      }
      if (zapamietajPrzejscie(nowa)) {
        przechodzi = true;
        przeladujStrone();
        return;
      }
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

  async function przejmij() {
    zablokowana = !(await przejmijCzekajacy());
    if (signal.aborted) return;
    if (zablokowana) ocenZa(0);
    else porownaj();
  }

  // Zwykle nowy service worker przejmuje karty sam, zaraz po instalacji.
  const sledz = (instalowany) => instalowany?.addEventListener('statechange', () => {
    if (instalowany.state === 'installed') setTimeout(() => { if (!signal.aborted && rejestracja?.waiting) przejmij(); }, ZWLOKA_MS);
    // iOS nie zawsze zgłasza controllerchange.
    if (instalowany.state === 'activated') porownaj();
  }, { signal });

  async function sprawdz() {
    if (document.hidden || !navigator.onLine || Date.now() - ostatnioSprawdzono < ODSTEP_MS) return;
    ostatnioSprawdzono = Date.now();
    await porownaj();
    try {
      await rejestracja?.update();
      if (rejestracja?.waiting) przejmij();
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
  // Pasek przewijania nie zgłasza dotknięcia. Przewinięcie strony przywrócone przez
  // przeglądarkę też tu trafia: wtedy zamiast samego przejścia będzie pasek.
  // Przewijanie wewnątrz strony ustawia też sam kod, więc tylko opóźnia pasek.
  window.addEventListener('scroll', (e) => (e.target === document ? dotkniecie() : ruch()), { signal, capture: true, passive: true });
  const przestanSluchac = poZmianieNiezapisanych(() => { if (nowa) ocenZa(ZWLOKA_MS); });
  const okresowo = setInterval(sprawdz, CO_ILE_MS);

  sw?.addEventListener('controllerchange', porownaj, { signal });
  // Dopiero po wczytaniu strony, żeby pobieranie nie spowalniało startu.
  const zarejestruj = async () => {
    try {
      rejestracja = await sw?.register('/sw.js', { scope: '/' }) ?? null;
      sledz(rejestracja?.installing); // zaczęta przez inną kartę
      rejestracja?.addEventListener('updatefound', () => sledz(rejestracja.installing), { signal });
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
