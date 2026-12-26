import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../przeladowanie', async (oryginal) => ({ ...await oryginal(), przeladujStrone: vi.fn() }));

import { czyPasek, pilnujWersji, plikiAplikacji } from '../nowaWersja';
import { zglosNiezapisane } from '../niezapisane';
import { przeladujStrone } from '../przeladowanie';

const html = (wersja) => `<html><head><link rel="icon" href="/favicon.svg">
<script type="module" crossorigin src="/assets/index-${wersja}.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-${wersja}.css"></head><body></body></html>`;

let zakoncz;
let podawany;
let ukryta;
let siec;
let sw;
let rejestracja;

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
  podawany = html('A');
  document.head.innerHTML = '<script type="text/plain" src="/assets/index-A.js"></script><link rel="x" href="/assets/index-A.css">';
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => ukryta);
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => siec);
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!siec) throw new TypeError('Failed to fetch');
    return new Response(podawany);
  }));
  rejestracja = { update: vi.fn(async () => {}), installing: null };
  sw = Object.assign(new EventTarget(), { register: vi.fn(async () => rejestracja) });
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
