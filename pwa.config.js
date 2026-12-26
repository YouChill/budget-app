// Ustawienia workboksa (vite.config.js). Osobny plik, żeby sprawdzał je test:
// src/__tests__/konfiguracja-adresow.test.js.
export const workbox = {
  // Nowa wersja przejmuje karty od razu; kiedy przeładować stronę, decyduje
  // src/lib/nowaWersja.js. Czekający service worker (tryb „prompt") nie włączyłby
  // się po zwykłym odświeżeniu, tylko po zamknięciu wszystkich kart.
  skipWaiting: true,
  clientsClaim: true,
  importScripts: ['/sw-przejecie.js'],
  globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}'],
  // Widoki mają własne adresy (/wydatki/…) — service worker odpowiada na nie
  // powłoką aplikacji, także offline.
  navigateFallback: 'index.html',
  // …ale nie na endpointy API ani pliki (ostatni człon z kropką).
  navigateFallbackDenylist: [/^\/api(\/|\?|$)/, /^[^?]*\/[^/?]*\.[^/?]*(\?|$)/],
};
