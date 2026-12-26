import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../lib/przeladowanie', async (oryginal) => ({ ...await oryginal(), przeladujStrone: vi.fn() }));
vi.mock('../lib/siec', () => ({ jestSiec: vi.fn(async () => true) }));

import { czyPasek, pilnujWersji } from '../lib/nowaWersja';
import { przeladujStrone } from '../lib/przeladowanie';

// Skrypt, który ratuje stronę, gdy plik z index.html się nie wczyta (#264).
const kod = readFileSync('public/ratunek.js', 'utf8');
const JS = ['script', { type: 'module', src: '/assets/index-A.js' }];
const CSS = ['link', { rel: 'stylesheet', href: '/assets/index-A.css' }];

let reload;
let status;
let sw;
let odepnij = [];

const minie = (ms) => vi.advanceTimersByTimeAsync(ms);
const komunikat = () => document.querySelector('#ratunek h1')?.textContent;
const przycisk = () => document.querySelector('#ratunek button');
// Nowe otwarcie strony: ten sam sessionStorage, reszta od początku.
function otworz() {
  odepnij.forEach(fn => fn());
  odepnij = [];
  document.body.innerHTML = '<div id="root"><div id="start"></div></div>';
  const szpiedzy = [window, document].map((cel) => {
    const dodaj = cel.addEventListener.bind(cel);
    return vi.spyOn(cel, 'addEventListener').mockImplementation((...a) => {
      dodaj(...a);
      odepnij.push(() => cel.removeEventListener(...a));
    });
  });
  new Function('location', kod)({ reload });
  szpiedzy.forEach(szpieg => szpieg.mockRestore());
}
function brak([nazwa, pola]) {
  // Elementu nie ma w dokumencie, bo jsdom próbowałby go pobrać.
  const el = Object.assign(document.createElement(nazwa), pola);
  const zdarzenie = new Event('error');
  Object.defineProperty(zdarzenie, 'target', { value: el });
  window.dispatchEvent(zdarzenie);
}
const aplikacjaDziala = () => { document.getElementById('root').innerHTML = '<p>aplikacja</p>'; };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  reload = vi.fn();
  status = 200;
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (status === null) throw new TypeError('Failed to fetch');
    return { status };
  }));
  sw = Object.assign(new EventTarget(), {
    controller: null, getRegistration: vi.fn(async () => undefined), register: vi.fn(async () => null),
  });
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  otworz();
});
afterEach(() => {
  odepnij.forEach(fn => fn());
  odepnij = [];
  delete navigator.serviceWorker;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([['JS', JS, 'Nie udało się wczytać aplikacji'], ['CSS', CSS, 'Nie udało się wczytać wyglądu aplikacji']])(
  'brak pliku %s: jedno przeładowanie, potem komunikat', async (_, plik, tytul) => {
    brak(plik);
    await minie(0);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(komunikat()).toBeUndefined();
    otworz();
    brak(plik);
    await minie(60 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(komunikat()).toBe(tytul);
    przycisk().click();
    await minie(0);
    expect(reload).toHaveBeenCalledTimes(2);
  });

it('kilka brakujących plików naraz to nadal jedno przeładowanie i jeden komunikat', async () => {
  brak(CSS);
  brak(JS);
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);
  otworz();
  brak(CSS);
  brak(JS);
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(komunikat()).toBe('Nie udało się wczytać aplikacji');
  expect(document.querySelectorAll('#ratunek')).toHaveLength(1);
});

it('dotknięcie strony, na której nic jeszcze nie działa, nie wstrzymuje', async () => {
  window.dispatchEvent(new Event('pointerdown'));
  brak(JS);
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('komunikat zastępuje tekst z index.html', async () => {
  status = null;
  brak(JS);
  await minie(0);
  expect(document.getElementById('start')).toBeNull();
});

it('następne wdrożenie po kilku minutach znów ma swoją próbę', async () => {
  brak(JS);
  await minie(5 * 60_000);
  otworz();
  brak(JS);
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(2);
});

it.each([['getItem'], ['setItem']])('bez sessionStorage (%s): od razu komunikat', async (metoda) => {
  vi.spyOn(Storage.prototype, metoda).mockImplementation(() => { throw new Error('brak'); });
  brak(JS);
  await minie(0);
  expect(reload).not.toHaveBeenCalled();
  expect(komunikat()).toBe('Nie udało się wczytać aplikacji');
});

it.each([['brak sieci', null], ['serwer nie działa', 503]])('%s: komunikat, bez przeładowania, także po „Spróbuj ponownie”', async (_, odpowiedz) => {
  status = odpowiedz;
  brak(JS);
  await minie(0);
  expect(komunikat()).toBe('Brak połączenia z internetem');
  przycisk().click();
  await minie(0);
  expect(przycisk().disabled).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  status = 200;
  przycisk().click();
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('bez sieci „Spróbuj ponownie” przeładowuje, gdy stronę poda service worker', async () => {
  status = null;
  sw.controller = {};
  brak(JS);
  await minie(0);
  expect(reload).not.toHaveBeenCalled();
  przycisk().click();
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('najpierw przejmuje nowy service worker, ale najwyżej 3 s', async () => {
  const nowy = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() });
  sw.getRegistration.mockResolvedValue({ update: vi.fn(async () => {}), installing: nowy, waiting: null });
  brak(JS);
  await minie(1000);
  expect(nowy.postMessage).toHaveBeenCalledWith('przejmij');
  expect(reload).not.toHaveBeenCalled();
  nowy.state = 'activated';
  nowy.dispatchEvent(new Event('statechange'));
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);

  sessionStorage.clear();
  otworz();
  brak(JS);
  await minie(2900);
  expect(reload).toHaveBeenCalledTimes(1);
  await minie(200);
  expect(reload).toHaveBeenCalledTimes(2);
});

it('plik widoku w działającej aplikacji i pliki spoza /assets/ to nie jego sprawa', async () => {
  brak(['link', { rel: 'stylesheet', href: '/inne.css' }]);
  brak(['link', { rel: 'modulepreload', href: '/assets/logger-A.js' }]);
  document.dispatchEvent(new Event('readystatechange'));
  aplikacjaDziala();
  brak(CSS); // dołożony później
  await minie(0);
  expect(reload).not.toHaveBeenCalled();
  expect(komunikat()).toBeUndefined();
});

it('błąd arkusza z index.html, który przyszedł już po starcie aplikacji, też się liczy', async () => {
  const arkusz = document.head.appendChild(Object.assign(document.createElement('link'), CSS[1]));
  document.dispatchEvent(new Event('readystatechange'));
  aplikacjaDziala();
  arkusz.dispatchEvent(new Event('error'));
  await minie(0);
  arkusz.remove();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('bez arkusza stylów, gdy ktoś już zaczął: komunikat nad aplikacją zamiast przeładowania', async () => {
  let odpowiedz;
  fetch.mockReturnValue(new Promise(r => { odpowiedz = r; }));
  brak(CSS);
  window.dispatchEvent(new Event('keydown'));
  aplikacjaDziala();
  odpowiedz({ status: 200 });
  await minie(0);
  expect(reload).not.toHaveBeenCalled();
  expect(komunikat()).toBe('Nie udało się wczytać wyglądu aplikacji');
  expect(document.getElementById('root').textContent).toBe('aplikacja');
});

const podajNowa = () => fetch.mockImplementation(async () =>
  ({ ok: true, status: 200, text: async () => '<script src="/assets/index-B.js"></script>' }));

it.each([['zaczęto pisać', true, 0], ['nikt nie dotknął', false, 1]])(
  'bez arkusza stylów, w trakcie czekania na service workera %s', async (_, pisze, ile) => {
    const nowy = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() });
    sw.getRegistration.mockResolvedValue({ update: vi.fn(async () => {}), installing: nowy, waiting: null });
    brak(CSS);
    aplikacjaDziala();
    await minie(1000);
    if (pisze) window.dispatchEvent(new Event('keydown'));
    await minie(3000);
    expect(reload).toHaveBeenCalledTimes(ile);
    expect(komunikat()).toBe(pisze ? 'Nie udało się wczytać wyglądu aplikacji' : undefined);
    if (!pisze) return;
    przycisk().click(); // na życzenie: bez względu na to, że ktoś pisał
    await minie(3000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

it('„Odśwież” z index.html przeładowuje, zamiast iść pod adres bez fragmentu', () => {
  document.getElementById('start').innerHTML = '<a href="">Odśwież</a>';
  const klik = new MouseEvent('click', { bubbles: true, cancelable: true });
  document.querySelector('#start a').dispatchEvent(klik);
  expect(klik.defaultPrevented).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
});

// Oba mechanizmy w jednej karcie: src/lib/nowaWersja.js (#259) i ten.
it('nie napędza się z samym przejściem na nową wersję', async () => {
  const nowaWersjaNaSerwerze = async () => {
    document.head.innerHTML = '<link rel="x" href="/assets/index-A.js">';
    podajNowa();
    const zakoncz = pilnujWersji();
    await minie(3000);
    const wynik = czyPasek();
    zakoncz();
    document.head.innerHTML = '';
    return wynik;
  };
  await nowaWersjaNaSerwerze();
  expect(przeladujStrone).toHaveBeenCalledTimes(1);
  otworz();
  brak(JS); // samo przejście trafiło w podmianę: jedna próba
  await minie(0);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(await nowaWersjaNaSerwerze()).toBe(true); // tylko pasek
  otworz();
  brak(JS);
  await minie(0);
  expect(przeladujStrone).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(komunikat()).toBe('Nie udało się wczytać aplikacji');
});

it('po przeładowaniu stąd samo przejście czeka, także gdy wcześniej żadnego nie było', async () => {
  brak(JS);
  await minie(0);
  document.head.innerHTML = '<link rel="x" href="/assets/index-A.js">';
  podajNowa();
  const zakoncz = pilnujWersji();
  await minie(3000);
  expect(przeladujStrone).not.toHaveBeenCalled();
  expect(czyPasek()).toBe(true);
  zakoncz();
  document.head.innerHTML = '';
});
