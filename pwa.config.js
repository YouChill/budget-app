import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Ustawienia workboksa (vite.config.js). Osobny plik, żeby sprawdzał je test:
// src/__tests__/konfiguracja-adresow.test.js.
export const workbox = {
  // Nowa wersja przejmuje karty od razu; kiedy przeładować stronę, decyduje
  // src/lib/nowaWersja.js. Czekający service worker (tryb „prompt") nie włączyłby
  // się po zwykłym odświeżeniu, tylko po zamknięciu wszystkich kart.
  skipWaiting: true,
  clientsClaim: true,
  // Pamięci starszych wersji usuwa public/sw-przejecie.js. To ustawienie skasowałoby
  // też pliki nowszej, która właśnie się instaluje (#274).
  cleanupOutdatedCaches: false,
  importScripts: ['/sw-przejecie.js'],
  globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}'],
  // Widoki mają własne adresy (/wydatki/…) — service worker odpowiada na nie
  // powłoką aplikacji, także offline.
  navigateFallback: 'index.html',
  // …ale nie na endpointy API ani pliki (ostatni człon z kropką).
  navigateFallbackDenylist: [/^\/api(\/|\?|$)/, /^[^?]*\/[^/?]*\.[^/?]*(\?|$)/],
};

/**
 * Po zbudowaniu aplikacji, przed service workerem: własna pamięć dla każdej wersji
 * (#274). Nazwa wynika z treści plików, więc wdrożenie bez zmian w aplikacji nie
 * instaluje niczego od nowa.
 */
export function nadajWersje(katalog, opcje) {
  const suma = createHash('sha256');
  const pliki = readdirSync(katalog, { recursive: true, withFileTypes: true })
    .filter(p => p.isFile() && !/^(sw|workbox-\w+)\.js$/.test(p.name))
    .map(p => join(p.parentPath, p.name)).sort();
  for (const plik of pliki) suma.update(plik.slice(katalog.length)).update(readFileSync(plik));
  const wersja = suma.digest('hex').slice(0, 12);

  const przejecie = join(katalog, 'sw-przejecie.js');
  const tresc = readFileSync(przejecie, 'utf8');
  if (!tresc.includes('__WERSJA__')) throw new Error('sw-przejecie.js: brak miejsca na wersję');
  writeFileSync(przejecie, tresc.replace('__WERSJA__', wersja));
  opcje.cacheId = `budzet-${wersja}`;
}
