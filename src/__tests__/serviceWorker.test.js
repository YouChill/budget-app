// @vitest-environment node
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { nadajWersje } from '../../pwa.config.js';

// Zbudowany service worker, nie sama konfiguracja (#263, #264).
const katalog = mkdtempSync(join(tmpdir(), 'budzet-sw-'));
const czytaj = (plik) => readFileSync(join(katalog, plik), 'utf8');
const ADRES = 'https://aplikacja.test';

beforeAll(() => build({ logLevel: 'error', build: { outDir: katalog, emptyOutDir: true } }), 60_000);
afterAll(() => rmSync(katalog, { recursive: true, force: true }));

const ZAKRES = `${ADRES}/`;
const WSPOLNA = `workbox-precache-v2-${ZAKRES}`;
const moja = (wersja) => `budzet-${wersja}-precache-v2-${ZAKRES}`;

function pamieci(poczatkowe = {}) {
  const wszystkie = new Map();
  const klucz = (q) => q.url ?? q;
  const otworz = async (nazwa) => {
    if (!wszystkie.has(nazwa)) wszystkie.set(nazwa, new Map());
    const pliki = wszystkie.get(nazwa);
    return {
      match: async (q) => pliki.get(klucz(q))?.clone?.() ?? pliki.get(klucz(q)),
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
    match: vi.fn(async (q) => [...wszystkie.values()].map(p => p.get(klucz(q))).find(Boolean)),
    wersje: () => [...wszystkie.keys()].filter(n => n !== 'budzet-wersje').sort(),
    stan: () => [...(wszystkie.get('budzet-wersje')?.keys() ?? [])].length,
  };
}

// Uruchamia dołączony plik tak jak importScripts i zwraca wywoływanie zdarzeń.
function uruchom(caches, wersja = 'A', rejestracja = {}) {
  const sluchacze = {};
  const self = {
    location: { origin: ADRES },
    registration: { scope: ZAKRES, ...rejestracja },
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (nazwa, fn) => { sluchacze[nazwa] = fn; },
  };
  const fetch = vi.fn(async () => 'z serwera');
  runInNewContext(readFileSync('public/sw-przejecie.js', 'utf8').replace('__WERSJA__', wersja), { self, caches, fetch, URL, Set, Response });
  const zdarzenie = async (nazwa, pola = {}) => {
    const e = { ...pola, waitUntil: vi.fn(), respondWith: vi.fn() };
    sluchacze[nazwa](e);
    await Promise.all(e.waitUntil.mock.calls.flat());
    return e.respondWith.mock.calls[0]?.[0];
  };
  return { self, fetch, zdarzenie };
}

// Cała droga wersji; workbox dokłada pliki w trakcie instalacji.
async function wdroz(caches, wersja, rejestracja) {
  const sw = uruchom(caches, wersja, rejestracja);
  await Promise.all([sw.zdarzenie('install'), caches.open(moja(wersja))]);
  return { ...sw, aktywuj: (stan) => uruchom(caches, wersja, stan).zdarzenie('activate') }; // po uśpieniu: nowa kopia
}

describe('zbudowany sw.js', () => {
  it('dołącza sw-przejecie.js przed workboksem', () => {
    const sw = czytaj('sw.js');
    const dolaczenie = sw.search(/importScripts\(["']\/sw-przejecie\.js["']\)/);
    expect(dolaczenie).toBeGreaterThan(-1);
    expect(dolaczenie).toBeLessThan(sw.indexOf('precacheAndRoute'));
  });

  it('każda wersja ma własną pamięć, a workbox nie sprząta cudzych (#274)', () => {
    const sw = czytaj('sw.js');
    const wersja = czytaj('sw-przejecie.js').match(/const MOJA = `budzet-(\w{12})-precache-v2-\$\{self\.registration\.scope\}`/)?.[1];
    expect(wersja).toBeDefined();
    expect(sw).toMatch(new RegExp(`setCacheNameDetails\\(\\{\\s*prefix:\\s*["']budzet-${wersja}["']\\s*\\}\\)`));
    expect(sw.indexOf('setCacheNameDetails')).toBeLessThan(sw.indexOf('precacheAndRoute'));
    expect(sw).not.toContain('cleanupOutdatedCaches');
  });

  it('wersja zależy od treści plików, a nie od chwili budowania', () => {
    const wersja = (zmiana) => {
      const k = mkdtempSync(join(tmpdir(), 'budzet-wersja-'));
      try {
        cpSync(katalog, k, { recursive: true });
        cpSync('public/sw-przejecie.js', join(k, 'sw-przejecie.js'));
        if (zmiana) writeFileSync(join(k, 'favicon.svg'), 'inna');
        const opcje = {};
        nadajWersje(k, opcje);
        return opcje.cacheId;
      } finally {
        rmSync(k, { recursive: true, force: true });
      }
    };
    expect(czytaj('sw.js')).toContain(wersja(false));
    expect(wersja(true)).not.toBe(wersja(false));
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

  it('kolejne wdrożenia: zostaje działająca i poprzednia wersja, a w trakcie instalacji nie ma trzech', async () => {
    const caches = pamieci();
    for (const [wersja, wTrakcie, potem] of [['A', 'A', 'A'], ['B', 'AB', 'AB'], ['C', 'BC', 'BC'], ['B', 'BC', 'BC'], ['D', 'BD', 'BD']]) {
      const sw = await wdroz(caches, wersja);
      expect(caches.wersje()).toEqual([...wTrakcie].map(moja));
      await sw.aktywuj();
      expect(caches.wersje()).toEqual([...potem].map(moja));
      expect(caches.stan()).toBe(1);
    }
  });

  it('następne wdrożenie zdążyło się zainstalować, zanim aktywowało się poprzednie: nic mu nie ginie (#274)', async () => {
    const caches = pamieci();
    await (await wdroz(caches, 'A')).aktywuj();
    const b = await wdroz(caches, 'B');
    const c = await wdroz(caches, 'C');
    await b.aktywuj();
    expect(caches.wersje()).toEqual(['A', 'B', 'C'].map(moja));
    await c.aktywuj();
    expect(caches.wersje()).toEqual(['B', 'C'].map(moja));
  });

  // Działa B, poprzednia to A, a serwer wraca do A w trakcie innego wdrożenia.
  const dzialaB = async () => {
    const caches = pamieci();
    for (const wersja of ['A', 'B']) await (await wdroz(caches, wersja)).aktywuj();
    return caches;
  };

  it.each(['installing', 'waiting'])('powrót do A, gdy C dopiero się aktywuje (A: %s): C nie kasuje A', async (stan) => {
    const caches = await dzialaB();
    const c = await wdroz(caches, 'C');
    const a = await wdroz(caches, 'A', { waiting: {} });
    await c.aktywuj({ [stan]: {} });
    expect(caches.wersje()).toContain(moja('A'));
    await a.aktywuj();
    expect(caches.wersje()).toEqual(['A', 'C'].map(moja));
  });

  it.each([['czeka', { waiting: {} }], ['aktywuje się', { active: { state: 'activating' } }]])('powrót do A, a A %s, gdy instaluje się C: C nie kasuje A', async (_, stan) => {
    const caches = await dzialaB();
    const a = await wdroz(caches, 'A');
    const c = await wdroz(caches, 'C', stan);
    expect(caches.wersje()).toContain(moja('A'));
    await a.aktywuj({ installing: {} });
    await c.aktywuj();
    expect(caches.wersje()).toEqual(['A', 'C'].map(moja));
  });

  it('ta sama wersja z nowym sw.js nie usuwa poprzedniej', async () => {
    const caches = await dzialaB();
    await (await wdroz(caches, 'B', { active: { state: 'activated' } })).aktywuj();
    expect(caches.wersje()).toEqual(['A', 'B'].map(moja));
  });

  it('instalacja przerwana albo pominięta: sprząta ją następna aktywacja, działająca wersja zostaje', async () => {
    const caches = pamieci();
    await (await wdroz(caches, 'A')).aktywuj();
    await wdroz(caches, 'B'); // nigdy nieaktywowana
    await (await wdroz(caches, 'C')).aktywuj();
    expect(caches.wersje()).toEqual(['A', 'C'].map(moja));
    expect(caches.stan()).toBe(1);
  });

  it('powtórzona aktywacja nie gubi poprzedniej wersji', async () => {
    const caches = pamieci();
    await (await wdroz(caches, 'A')).aktywuj();
    const b = await wdroz(caches, 'B');
    await b.aktywuj();
    await b.aktywuj();
    expect(caches.wersje()).toEqual(['A', 'B'].map(moja));
  });

  it('pierwsza taka wersja po wspólnej pamięci: kopia znika od razu, wspólna przy następnej', async () => {
    const caches = pamieci({ [WSPOLNA]: { '/assets/x.js': 'x' }, 'poprzednia-wersja': { '/assets/w.js': 'w' }, inna: {} });
    const a = await wdroz(caches, 'A');
    expect(caches.wersje()).toEqual([moja('A'), 'inna', WSPOLNA].sort());
    await a.aktywuj();
    expect(caches.wersje()).toEqual([moja('A'), 'inna', WSPOLNA].sort());
    await (await wdroz(caches, 'B')).aktywuj();
    expect(caches.wersje()).toEqual([moja('A'), moja('B'), 'inna']);
  });

  it.each([['uszkodzona pamięć', 'keys'], ['brak miejsca', 'open']])('%s nie zatrzymuje instalacji ani aktywacji, a plik bierze z serwera', async (_, metoda) => {
    const zepsuta = async () => { throw new Error('QuotaExceededError'); };
    const { zdarzenie } = uruchom({ ...pamieci(), [metoda]: zepsuta, match: zepsuta });
    await zdarzenie('install');
    await zdarzenie('activate');
    expect(await zdarzenie('fetch', { request: { url: `${ADRES}/assets/index-A.js`, method: 'GET' } })).toBe('z serwera');
  });

  it('plik poprzedniej wersji podaje z pamięci, nieznany bierze z serwera, resztę zostawia', async () => {
    const caches = pamieci({ [moja('B')]: {}, [moja('A')]: { '/assets/index-A.js': 'A' } });
    const { fetch, zdarzenie } = uruchom(caches);
    const pobierz = (adres, method = 'GET') => zdarzenie('fetch', { request: { url: adres, method } });
    expect(await pobierz(`${ADRES}/assets/index-A.js`)).toBe('A');
    expect(caches.match.mock.calls[0][1]).toEqual({ ignoreVary: true }); // serwer dokłada Vary
    expect(fetch).not.toHaveBeenCalled();
    expect(await pobierz(`${ADRES}/assets/index-X.js`)).toBe('z serwera');
    expect(await pobierz(`${ADRES}/wydatki/miesiac`)).toBeUndefined();
    expect(await pobierz(`${ADRES}/index.html`)).toBeUndefined();
    expect(await pobierz(`${ADRES}/api/v1/transakcje`)).toBeUndefined();
    expect(await pobierz(`${ADRES}/assets/index-A.js`, 'HEAD')).toBeUndefined();
    expect(await pobierz('https://inny.test/assets/index-A.js')).toBeUndefined();
  });
});
