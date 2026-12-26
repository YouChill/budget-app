// Dołączane do service workera (pwa.config.js). Gdy kartę odświeżono w trakcie
// instalacji, Chrome potrafi zostawić nową wersję jako „waiting" mimo skipWaiting
// przy starcie (#196). Ponowne wywołanie, o które prosi karta, ją odblokowuje.
self.addEventListener('message', (e) => {
  if (e.data === 'przejmij') e.waitUntil(self.skipWaiting());
});

// Workbox przy aktywacji kasuje pliki poprzedniej wersji, a karta może mieć już jej
// index.html i dopiero o nie prosić. Na serwerze też ich nie ma, więc strona
// zostawała pusta (#264). Odkładamy je przed aktywacją, zawsze jedną wersję wstecz.
const POPRZEDNIA = 'poprzednia-wersja';
const plikAplikacji = (adres) => {
  const { origin, pathname } = new URL(adres);
  return origin === self.location.origin && pathname.startsWith('/assets/');
};

async function odlozPoprzednia() {
  const cel = await caches.open(POPRZEDNIA);
  const odlozone = new Set();
  for (const nazwa of await caches.keys()) {
    if (nazwa === POPRZEDNIA) continue;
    const zrodlo = await caches.open(nazwa);
    for (const plik of await zrodlo.keys()) {
      if (!plikAplikacji(plik.url)) continue;
      const tresc = await zrodlo.match(plik);
      if (tresc) await cel.put(plik, tresc);
      odlozone.add(plik.url);
    }
  }
  for (const plik of await cel.keys()) {
    if (!odlozone.has(plik.url)) await cel.delete(plik);
  }
}

self.addEventListener('install', (e) => {
  // Brak miejsca nie może zatrzymać instalacji nowej wersji.
  e.waitUntil(odlozPoprzednia().catch(() => caches.delete(POPRZEDNIA)).catch(() => {}));
});

// Ten plik wczytuje się przed workboksem, więc odpowiada pierwszy. Szuka we
// wszystkich pamięciach: w bieżącej wersji i w odłożonej.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !plikAplikacji(e.request.url)) return;
  e.respondWith(caches.match(e.request, { ignoreVary: true })
    .catch(() => undefined)
    .then((zPamieci) => zPamieci ?? fetch(e.request)));
});
