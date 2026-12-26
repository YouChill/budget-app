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
    match: async (q) => [...wszystkie.values()].map(p => p.get(klucz(q))).find(Boolean),
    delete: async (nazwa) => wszystkie.delete(nazwa),
    zawartosc: (nazwa) => [...(wszystkie.get(nazwa)?.keys() ?? [])].map(u => u.slice(ADRES.length)),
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
  runInNewContext(czytaj('sw-przejecie.js'), { self, caches, fetch, URL, Set });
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
    expect(caches.zawartosc('poprzednia-wersja')).toEqual(['/assets/index-B.js']);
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
    expect(await pobierz(`${ADRES}/assets/index-A.js`, 'HEAD')).toBeUndefined();
    expect(await pobierz('https://inny.test/assets/index-A.js')).toBeUndefined();
  });
});
