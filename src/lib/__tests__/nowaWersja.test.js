import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../przeladowanie', async (oryginal) => ({ ...await oryginal(), przeladujStrone: vi.fn() }));

vi.mock('../siec', () => ({ jestSiec: vi.fn() }));

import { czyPasek, pilnujWersji, plikiAplikacji, przejmijCzekajacy } from '../nowaWersja';
import { zglosNiezapisane } from '../niezapisane';
import { przeladujStrone } from '../przeladowanie';
import { jestSiec } from '../siec';

const html = (wersja) => `<html><head><link rel="icon" href="/favicon.svg">
<script type="module" crossorigin src="/assets/index-${wersja}.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-${wersja}.css"></head><body></body></html>`;

let zakoncz;
let podawany;
let ukryta;
let siec;
let sw;
let rejestracja;
let odwolaj = null;

const zdarzenie = (cel, nazwa) => cel.dispatchEvent(new Event(nazwa));
const minie = (ms) => vi.advanceTimersByTimeAsync(ms);
const wdroz = async (wersja) => {
  podawany = html(wersja);
  zdarzenie(sw, 'controllerchange');
  await minie(0);
};
const wroc = async () => {
  ukryta = false;
  zdarzenie(document, 'visibilitychange');
  await minie(0);
};
const start = async () => {
  zakoncz = pilnujWersji();
  await minie(1000);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  ukryta = false;
  siec = true;
  jestSiec.mockResolvedValue(true);
  podawany = html('A');
  document.head.innerHTML = '<script type="text/plain" src="/assets/index-A.js"></script><link rel="x" href="/assets/index-A.css">';
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => ukryta);
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => siec);
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!siec) throw new TypeError('Failed to fetch');
    return new Response(podawany);
  }));
  rejestracja = Object.assign(new EventTarget(), { update: vi.fn(async () => {}), installing: null, waiting: null });
  sw = Object.assign(new EventTarget(), { register: vi.fn(async () => rejestracja), getRegistration: vi.fn(async () => rejestracja) });
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
});

afterEach(() => {
  zakoncz?.();
  delete navigator.serviceWorker;
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('plikiAplikacji: tylko pliki z /assets/', () => {
  expect(plikiAplikacji(html('A'))).toEqual(['/assets/index-A.js', '/assets/index-A.css']);
});

describe('przejście na nową wersję', () => {
  it('pierwsza instalacja service workera niczego nie przeładowuje', async () => {
    await start();
    await wdroz('A');
    await minie(60_000);
    expect(sw.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(przeladujStrone).not.toHaveBeenCalled();
    expect(czyPasek()).toBe(false);
  });

  it('świeżo po otwarciu: samo, raz', async () => {
    await start();
    await wdroz('B');
    await minie(1000);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('zmiana samego arkusza stylów to też nowa wersja', async () => {
    await start();
    podawany = html('A').replace('index-A.css', 'index-B.css');
    zdarzenie(sw, 'controllerchange');
    await minie(1000);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('gdy przeładowanie nie zmieniło wersji, drugiego nie ma, jest pasek', async () => {
    await start();
    await wdroz('B');
    await minie(1000);
    zakoncz();
    await start(); // ta sama karta po przeładowaniu, nadal stare pliki
    await minie(3000);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
    expect(czyPasek()).toBe(true);
  });

  it('bez sessionStorage nie przeładowuje sam', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('brak'); });
    await start();
    await wdroz('B');
    await minie(3000);
    expect(przeladujStrone).not.toHaveBeenCalled();
    expect(czyPasek()).toBe(true);
  });

  it.each(['pointerdown', 'keydown', 'wheel'])('po %s: pasek, ale nie pod palcem', async (ruch) => {
    await start();
    zdarzenie(window, ruch);
    await wdroz('B');
    await minie(400);
    expect(czyPasek()).toBe(false);
    await minie(1500);
    expect(czyPasek()).toBe(true);
    expect(przeladujStrone).not.toHaveBeenCalled();
  });

  it('długo po otwarciu: pasek, a po powrocie do aplikacji samo', async () => {
    await start();
    await minie(20_000);
    await wdroz('B');
    await minie(400);
    expect(czyPasek()).toBe(true);
    expect(przeladujStrone).not.toHaveBeenCalled();
    ukryta = true;
    zdarzenie(document, 'visibilitychange');
    await minie(1000);
    expect(przeladujStrone).not.toHaveBeenCalled();
    await wroc();
    await minie(400);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('niezapisane wstrzymuje; po zapisaniu przechodzi, jeśli nadal świeżo', async () => {
    const zapisano = zglosNiezapisane();
    await start();
    await wdroz('B');
    await minie(1000);
    expect(przeladujStrone).not.toHaveBeenCalled();
    zapisano();
    await minie(100);
    const nastepny = zglosNiezapisane(); // następne żądanie tego samego zapisu
    await minie(1000);
    expect(przeladujStrone).not.toHaveBeenCalled();
    nastepny();
    await minie(1000);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('bez sieci ani samo, ani pasek; po powrocie sieci pasek', async () => {
    await start();
    zdarzenie(window, 'keydown');
    await wdroz('B');
    siec = false;
    zdarzenie(window, 'offline');
    await minie(3000);
    expect(czyPasek()).toBe(false);
    siec = true;
    zdarzenie(window, 'online');
    await minie(3000);
    expect(czyPasek()).toBe(true);
    expect(przeladujStrone).not.toHaveBeenCalled();
  });

  it('obca strona zamiast index.html (logowanie do Wi-Fi) to nie nowa wersja', async () => {
    await start();
    podawany = '<html><script src="/portal.js"></script></html>';
    zdarzenie(sw, 'controllerchange');
    await minie(3000);
    expect(przeladujStrone).not.toHaveBeenCalled();
  });

  it('bez controllerchange (iOS) wystarczy koniec instalacji', async () => {
    const instalowany = Object.assign(new EventTarget(), { state: 'installing' });
    rejestracja.installing = instalowany;
    await start();
    podawany = html('B');
    instalowany.state = 'activated';
    zdarzenie(instalowany, 'statechange');
    await minie(1000);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('przeglądarka bez service workera: porównuje z serwerem', async () => {
    delete navigator.serviceWorker;
    podawany = html('B');
    await start();
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });
});

const przeladowana = async () => { // ta sama karta po przeładowaniu, z plików `podawany`
  zakoncz();
  document.head.innerHTML = plikiAplikacji(podawany).map(p => `<link rel="x" href="${p}">`).join('');
  await start();
};

describe('najwyżej jedno samoczynne przejście na kilka minut', () => {
  it('serwer podaje wersje na zmianę: jedno przejście, potem pasek', async () => {
    await start();
    await wdroz('B');
    await minie(1000);
    for (const wersja of ['A', 'B', 'A', 'B']) {
      await przeladowana();
      await wdroz(wersja);
      await minie(3000);
    }
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
    expect(czyPasek()).toBe(true);
  });

  it('wycofanie wdrożenia: od razu pasek, po kilku minutach samo', async () => {
    await start();
    await wdroz('B');
    await minie(1000);
    await przeladowana();
    await minie(5 * 60_000 - 3000);
    await wdroz('A');
    await minie(400);
    expect(czyPasek()).toBe(true);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
    await minie(3000);
    await wroc();
    await minie(400);
    expect(przeladujStrone).toHaveBeenCalledTimes(2);
  });
});

describe('tuż przed przejściem', () => {
  it('serwer nie odpowiada: dane zostają na ekranie, bez paska', async () => {
    jestSiec.mockResolvedValue(false);
    await start();
    await wdroz('B');
    await minie(3000);
    expect(jestSiec).toHaveBeenCalled();
    expect(przeladujStrone).not.toHaveBeenCalled();
    expect(czyPasek()).toBe(false);
  });

  it.each([
    ['dotknięcie', () => zdarzenie(window, 'pointerdown')],
    ['przewinięcie strony', () => zdarzenie(document, 'scroll')],
    ['otwarty formularz', () => { odwolaj = zglosNiezapisane(); }],
    ['ukrycie', () => { ukryta = true; }],
    ['utrata sieci', () => { siec = false; }],
  ])('%s w trakcie sprawdzania serwera wstrzymuje', async (_, zmiana) => {
    let odpowiedz;
    jestSiec.mockReturnValue(new Promise(r => { odpowiedz = r; }));
    await start();
    await wdroz('B');
    await minie(400);
    zmiana();
    odpowiedz(true);
    await minie(3000);
    odwolaj?.();
    odwolaj = null;
    expect(przeladujStrone).not.toHaveBeenCalled();
  });
});

it('przewinięcie strony to użycie, przewinięcie wewnątrz niej nie', async () => {
  await start();
  const lista = document.body.appendChild(document.createElement('div'));
  zdarzenie(lista, 'scroll');
  await wdroz('B');
  await minie(1000);
  expect(przeladujStrone).toHaveBeenCalledTimes(1);
  await przeladowana();
  sessionStorage.clear();
  zdarzenie(document, 'scroll');
  await wdroz('A');
  await minie(3000);
  expect(przeladujStrone).toHaveBeenCalledTimes(1);
  expect(czyPasek()).toBe(true);
  lista.remove();
});

describe('powrót', () => {
  const uzywanaZPaskiem = async () => {
    await start();
    zdarzenie(window, 'keydown');
    await wdroz('B');
    await minie(3000);
    expect(czyPasek()).toBe(true);
  };
  const pageshow = (persisted) => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));

  it('zaczyna liczyć użycie od nowa', async () => {
    await uzywanaZPaskiem();
    await wroc();
    await minie(400);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('pageshow liczy się tylko dla karty wyjętej z pamięci', async () => {
    await uzywanaZPaskiem();
    pageshow(false);
    await minie(400);
    expect(przeladujStrone).not.toHaveBeenCalled();
    pageshow(true);
    await minie(400);
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('w ukrytej karcie nic się nie dzieje do powrotu', async () => {
    await start();
    ukryta = true;
    await wdroz('B');
    await minie(3000);
    expect(jestSiec).not.toHaveBeenCalled();
    expect(czyPasek()).toBe(false);
  });
});

describe('service worker, który utknął w kolejce', () => {
  const czekajacy = (przejmuje) => Object.assign(new EventTarget(), {
    state: 'installed',
    postMessage: vi.fn(function przejecie() {
      if (!przejmuje) return;
      this.state = 'activated';
      rejestracja.waiting = null;
      podawany = html('B');
      zdarzenie(this, 'statechange');
    }),
  });

  it('karta prosi go o przejęcie i przechodzi na nową wersję', async () => {
    rejestracja.waiting = czekajacy(true);
    await start();
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('utknął w trakcie instalacji zaczętej przez inną kartę', async () => {
    const nowy = Object.assign(czekajacy(true), { state: 'installing' });
    await start();
    rejestracja.installing = nowy;
    zdarzenie(rejestracja, 'updatefound');
    Object.assign(rejestracja, { installing: null, waiting: nowy });
    nowy.state = 'installed';
    zdarzenie(nowy, 'statechange');
    await minie(1000);
    expect(nowy.postMessage).toHaveBeenCalledWith('przejmij');
    expect(przeladujStrone).toHaveBeenCalledTimes(1);
  });

  it('nie reaguje: pasek zamiast ciszy', async () => {
    rejestracja.waiting = czekajacy(false);
    await start();
    await minie(5000);
    expect(czyPasek()).toBe(true);
    expect(przeladujStrone).not.toHaveBeenCalled();
    const wynik = przejmijCzekajacy();
    await minie(3000);
    expect(await wynik).toBe(false);
  });
});

describe('sprawdzanie', () => {
  it('po powrocie, najwyżej co minutę', async () => {
    await start();
    expect(rejestracja.update).toHaveBeenCalledTimes(1);
    await wroc();
    expect(rejestracja.update).toHaveBeenCalledTimes(1);
    await minie(60_000);
    await wroc();
    zdarzenie(window, 'focus');
    await minie(0);
    expect(rejestracja.update).toHaveBeenCalledTimes(2);
  });

  it('co 30 minut, nie w ukrytej karcie i nie bez sieci', async () => {
    await start();
    await minie(30 * 60_000);
    expect(rejestracja.update).toHaveBeenCalledTimes(2);
    ukryta = true;
    await minie(60 * 60_000);
    ukryta = false;
    siec = false;
    await minie(60 * 60_000);
    expect(rejestracja.update).toHaveBeenCalledTimes(2);
  });
});
