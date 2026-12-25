// Ustawienia workboksa (vite.config.js). Osobny plik, żeby sprawdzał je test:
// src/__tests__/konfiguracja-adresow.test.js.
export const workbox = {
  globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}'],
  // Widoki mają własne adresy (/wydatki/…) — service worker odpowiada na nie
  // powłoką aplikacji, także offline.
  navigateFallback: 'index.html',
  // …ale nie na endpointy API ani pliki (ostatni człon z kropką).
  navigateFallbackDenylist: [/^\/api(\/|\?|$)/, /^[^?]*\/[^/?]*\.[^/?]*(\?|$)/],
};
