// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';

// Zbudowany service worker, nie sama konfiguracja (#263, #264).
const katalog = mkdtempSync(join(tmpdir(), 'budzet-sw-'));
const czytaj = (plik) => readFileSync(join(katalog, plik), 'utf8');
const ADRES = 'https://aplikacja.test';

beforeAll(() => build({ logLevel: 'error', build: { outDir: katalog, emptyOutDir: true } }), 60_000);
afterAll(() => rmSync(katalog, { recursive: true, force: true }));

function pamieci(poczatkowe) {
  const wszystkie = new Map();
  const klucz = (q) => q.url ?? q;
  const otworz = async (nazwa) => {
    if (!wszystkie.has(nazwa)) wszystkie.set(nazwa, new Map());
    const pliki = wszystkie.get(nazwa);
    return {
      keys: async () => [...pliki.keys()].map(url => ({ url })),
      match: async (q) => pliki.get(klucz(q)),
      put: async (q, tresc) => { pliki.set(klucz(q), tresc); },
      delete: async (q) => pliki.delete(klucz(q)),
    };
  };
  Object.entries(poczatkowe).forEach(([nazwa, pliki]) =>
    wszystkie.set(nazwa, new Map(Object.entries(pliki).map(([p, t]) => [ADRES + p, t]))));
  return {
    open: vi.fn(otworz),
    keys: async () => [...wszystkie.keys()],
    delete: async (nazwa) => wszystkie.delete(nazwa),
    pliki: (nazwa) => [...(wszystkie.get(nazwa)?.keys() ?? [])].filter(u => u.includes('/assets/')).map(u => u.slice(ADRES.length)),
  };
}

// Uruchamia dołączony plik tak jak importScripts i zwraca wywoływanie zdarzeń.
function uruchom(caches) {
  const sluchacze = {};
  const self = {
    location: { origin: ADRES },
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (nazwa, fn) => { sluchacze[nazwa] = fn; },
  };
  const fetch = vi.fn(async () => 'z serwera');
  runInNewContext(czytaj('sw-przejecie.js'), { self, caches, fetch, URL, Set, Response });
  const zdarzenie = async (nazwa, pola = {}) => {
    const e = { ...pola, waitUntil: vi.fn(), respondWith: vi.fn() };
    sluchacze[nazwa](e);
    await Promise.all(e.waitUntil.mock.calls.flat());
    return e.respondWith.mock.calls[0]?.[0];
  };
  return { self, fetch, zdarzenie };
}

describe('zbudowany sw.js', () => {
  it('dołącza sw-przejecie.js przed workboksem', () => {
    const sw = czytaj('sw.js');
    const dolaczenie = sw.search(/importScripts\(["']\/sw-przejecie\.js["']\)/);
    expect(dolaczenie).toBeGreaterThan(-1);
    expect(dolaczenie).toBeLessThan(sw.indexOf('precacheAndRoute'));
  });

  it('ratunek.js jest w precache, a index.html wczytuje go przed plikami aplikacji', () => {
    expect(czytaj('sw.js')).toMatch(/"?url"?:\s*"ratunek\.js",\s*"?revision"?:\s*"\w+"/);
    const html = czytaj('index.html');
    const ratunek = html.indexOf('<script src="/ratunek.js"></script>');
    expect(ratunek).toBeGreaterThan(-1);
    expect(ratunek).toBeLessThan(html.search(/(src|href)="\/assets\//));
  });
});

describe('tekst w index.html, gdy nie wczyta się nawet ratunek.js', () => {
  it('jest w #root, z linkiem działającym bez JS, i pokazuje się sam po 8 s', () => {
    const html = czytaj('index.html');
    const start = html.match(/<div id="root">\s*<div id="start">([^]*?)<\/div>\s*<\/div>/)?.[1];
    expect(start).toMatch(/Aplikacja jeszcze się nie wczytała\..*odśwież stronę/s);
    expect(start).toMatch(/<a href="">Odśwież<\/a>/);
    const css = html.replace(/\s/g, ''); // build ściska style
    expect(css).toMatch(/@keyframesstart\{to\{visibility:visible;?\}\}/);
    const styl = css.match(/#start\{([^}]*)\}/)?.[1];
    expect(styl).toContain('visibility:hidden');
    expect(styl).toMatch(/animation:(start0s8sforwards|0s8sforwardsstart)/);
  });
});

describe('sw-przejecie.js', () => {
  it('na prośbę karty woła skipWaiting, na inne wiadomości nie', async () => {
    const { self, zdarzenie } = uruchom(pamieci({}));
    await zdarzenie('message', { data: 'inna' });
    expect(self.skipWaiting).not.toHaveBeenCalled();
    await zdarzenie('message', { data: 'przejmij' });
    expect(self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('instalacja odkłada pliki działającej wersji i usuwa starsze', async () => {
    const caches = pamieci({
      precache: { '/assets/index-B.js': 'B', '/index.html?rev=1': 'html' },
      'poprzednia-wersja': { '/assets/index-A.js': 'A' },
    });
    await uruchom(caches).zdarzenie('install');
    expect(caches.pliki('poprzednia-wersja')).toEqual(['/assets/index-B.js']);
  });

  it('przerwana instalacja i dwa szybkie wdrożenia: zostają pliki działającej wersji, bez resztek nieudanej', async () => {
    const caches = pamieci({ precache: { '/assets/index-A.js': 'A' } });
    const precache = await caches.open('precache');
    await uruchom(caches).zdarzenie('install'); // B, nigdy nieaktywowana
    await precache.put(`${ADRES}/assets/index-B.js`, 'resztka');
    const c = uruchom(caches);
    await c.zdarzenie('install');
    expect(caches.pliki('poprzednia-wersja')).toEqual(['/assets/index-A.js']);
    await c.zdarzenie('activate');
    await precache.delete(`${ADRES}/assets/index-A.js`);
    await precache.delete(`${ADRES}/assets/index-B.js`);
    await precache.put(`${ADRES}/assets/index-C.js`, 'C');
    await uruchom(caches).zdarzenie('install'); // następna, np. wycofanie do A
    expect(caches.pliki('poprzednia-wersja')).toEqual(['/assets/index-C.js']);
  });

  it('uszkodzona pamięć nie zatrzymuje instalacji, a plik bierze z serwera', async () => {
    const caches = { ...pamieci({}), keys: async () => { throw new Error('uszkodzona'); } };
    const { zdarzenie } = uruchom(caches);
    await zdarzenie('install');
    expect(await zdarzenie('fetch', { request: { url: `${ADRES}/assets/index-A.js`, method: 'GET' } })).toBe('z serwera');
  });

  it('bieżąca wersja ma pierwszeństwo przed odłożoną', async () => {
    const { zdarzenie } = uruchom(pamieci({ 'poprzednia-wersja': { '/assets/x.js': 'stary' }, precache: { '/assets/x.js': 'nowy' } }));
    expect(await zdarzenie('fetch', { request: { url: `${ADRES}/assets/x.js`, method: 'GET' } })).toBe('nowy');
  });

  it('brak miejsca nie zatrzymuje instalacji i niczego nie zostawia', async () => {
    const caches = pamieci({ precache: { '/assets/index-B.js': 'B' }, 'poprzednia-wersja': { '/assets/index-A.js': 'A' } });
    const otworz = caches.open.getMockImplementation();
    caches.open.mockImplementation(async (nazwa) => ({ ...await otworz(nazwa), put: async () => { throw new Error('QuotaExceededError'); } }));
    await uruchom(caches).zdarzenie('install');
    expect(await caches.keys()).toEqual(['precache']);
  });

  it('plik poprzedniej wersji podaje z pamięci, nieznany bierze z serwera, resztę zostawia', async () => {
    const { fetch, zdarzenie } = uruchom(pamieci({ precache: {}, 'poprzednia-wersja': { '/assets/index-A.js': 'A' } }));
    const pobierz = (adres, method = 'GET') => zdarzenie('fetch', { request: { url: adres, method } });
    expect(await pobierz(`${ADRES}/assets/index-A.js`)).toBe('A');
    expect(fetch).not.toHaveBeenCalled();
    expect(await pobierz(`${ADRES}/assets/index-X.js`)).toBe('z serwera');
    expect(await pobierz(`${ADRES}/wydatki/miesiac`)).toBeUndefined();
    expect(await pobierz(`${ADRES}/index.html`)).toBeUndefined();
    expect(await pobierz(`${ADRES}/api/v1/transakcje`)).toBeUndefined();
    expect(await pobierz(`${ADRES}/assets/index-A.js`, 'HEAD')).toBeUndefined();
    expect(await pobierz('https://inny.test/assets/index-A.js')).toBeUndefined();
  });
});
