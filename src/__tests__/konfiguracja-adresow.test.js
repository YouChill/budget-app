import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { workbox } from '../../pwa.config.js';
import { POZYCJE, adresPozycji } from '../nawigacja/konfiguracja';

// Adresy widoków obsługuje index.html (rewrite na Vercelu, navigateFallback
// w service workerze). Żadna z tych reguł nie może przejąć API ani plików.
const czytaj = (plik) => JSON.parse(readFileSync(new URL(`../../${plik}`, `file://${process.cwd()}/src/__tests__/`), 'utf8'));
const vercel = czytaj('vercel.json');
const spa = vercel.rewrites.filter(r => r.destination === '/index.html');
const doAplikacji = (adres) => new RegExp(`^${spa[0].source}$`).test(adres);
const przezSW = (adres) => !workbox.navigateFallbackDenylist.some(r => r.test(adres));

const WIDOKI = ['/', '/nieznany', ...POZYCJE.map(p => adresPozycji(p))];
const API = ['/api', '/api/embeddings', '/api/v1', '/api/v1/transakcje', '/api/v1/transakcje/1f0c-uuid', '/api/v1/rachunki/hmac', '/api/nie-ma'];
const PLIKI = ['/sw.js', '/registerSW.js', '/workbox-9c191d2f.js', '/site.webmanifest', '/favicon.svg', '/index.html', '/assets/index-abc123.js', '/assets/stary-chunk'];

describe('adresy widoków a API i pliki', () => {
  it('jest jedna reguła SPA i stoi na końcu (po regułach /api)', () => {
    expect(spa).toHaveLength(1);
    expect(vercel.rewrites.at(-1)).toBe(spa[0]);
  });

  it.each(WIDOKI)('widok %s → index.html', (adres) => {
    expect(doAplikacji(adres)).toBe(true);
    expect(przezSW(adres)).toBe(true);
  });

  it.each(API)('API %s omija aplikację', (adres) => {
    expect(doAplikacji(adres)).toBe(false);
    expect(przezSW(adres)).toBe(false);
    expect(przezSW(`${adres}?limit=1.5`)).toBe(false);
  });

  it.each(PLIKI)('plik %s nie dostaje index.html z serwera', (adres) => {
    expect(doAplikacji(adres)).toBe(false);
  });

  it('service worker: pliki poza powłoką, parametry z kropką nie przeszkadzają', () => {
    expect(przezSW('/favicon.svg')).toBe(false);
    expect(przezSW('/wydatki/miesiac/2026-12?v=1.2')).toBe(true);
  });

  it('PWA startuje z adresu, który prowadzi do bieżącego miesiąca', () => {
    expect(existsSync('public/site.webmanifest')).toBe(true);
    expect(czytaj('public/site.webmanifest').start_url).toBe('/');
  });

  // Vercel dokłada nagłówki także do odpowiedzi 404 (#196).
  const cache = (adres) => vercel.headers
    .filter(r => new RegExp(`^${r.source}$`).test(adres))
    .flatMap(r => r.headers).filter(h => h.key === 'Cache-Control').map(h => h.value);
  it('odpowiedź z /assets/ nie jest zapamiętywana na stałe', () => {
    expect(cache('/assets/stary-chunk.js')).toEqual(['public, max-age=0, must-revalidate']);
  });

  // Stały adres przy zmiennej treści (#264).
  it.each(['/sw.js', '/sw-przejecie.js', '/ratunek.js', '/index.html'])('%s zawsze aktualny', (adres) => {
    expect(existsSync(`public${adres}`) || ['/sw.js', '/index.html'].includes(adres)).toBe(true);
    expect(cache(adres)).toEqual(['no-cache']);
  });

  it('nowy service worker nie czeka na zamknięcie kart', () => {
    expect(workbox).toMatchObject({ skipWaiting: true, clientsClaim: true });
    workbox.importScripts.forEach(plik => expect(existsSync(`public${plik}`)).toBe(true));
  });
});
