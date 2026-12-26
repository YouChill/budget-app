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

// Czy odłożone pliki należą jeszcze do działającej wersji: 'odlozona' od końca
// kopiowania do aktywacji nowej, potem 'aktywna'.
const STAN = new URL('/poprzednia-wersja/stan', self.location.origin).href;
const zapiszStan = async (stan) => (await caches.open(POPRZEDNIA)).put(STAN, new Response(stan));

async function* innePamieci() {
  for (const nazwa of await caches.keys()) {
    if (nazwa !== POPRZEDNIA) yield caches.open(nazwa);
  }
}

// Bez czekania na cokolwiek poza kopiowaniem: przeciągnięta instalacja trafiłaby
// w aktywację poprzedniej wersji, a workbox skasowałby wtedy także jej nowe pliki.
async function odlozPoprzednia() {
  // Od razu: workbox równolegle dokłada pliki nowej wersji.
  const zastane = [];
  for await (const pamiec of innePamieci()) {
    for (const plik of await pamiec.keys()) {
      if (plikAplikacji(plik.url)) zastane.push([pamiec, plik]);
    }
  }
  const cel = await caches.open(POPRZEDNIA);
  // Poprzednia instalacja nie doszła do aktywacji (przerwana albo zaraz potem
  // następne wdrożenie): działa nadal ta wersja, którą wtedy odłożono, a w pamięci
  // workboksa leżą też pliki tamtej.
  if (await (await cel.match(STAN))?.text() === 'odlozona') return;
  await cel.delete(STAN);
  const odlozone = new Set();
  for (const [pamiec, plik] of zastane) {
    const tresc = await pamiec.match(plik);
    if (!tresc) continue;
    await cel.put(plik, tresc);
    odlozone.add(plik.url);
  }
  for (const plik of await cel.keys()) {
    if (!odlozone.has(plik.url)) await cel.delete(plik);
  }
  await zapiszStan('odlozona');
}

self.addEventListener('install', (e) => {
  // Brak miejsca ani uszkodzona pamięć nie mogą zatrzymać instalacji nowej wersji.
  e.waitUntil(odlozPoprzednia().catch(() => caches.delete(POPRZEDNIA)).catch(() => {}));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(zapiszStan('aktywna').catch(() => {}));
});

// Najpierw bieżąca wersja, odłożona tylko na dokładny adres, którego w niej nie ma.
async function podaj(zadanie) {
  try {
    for await (const pamiec of innePamieci()) {
      const plik = await pamiec.match(zadanie, { ignoreVary: true });
      if (plik) return plik;
    }
    const plik = await (await caches.open(POPRZEDNIA)).match(zadanie, { ignoreVary: true });
    if (plik) return plik;
  } catch {
    // pamięć niedostępna: zostaje serwer
  }
  return fetch(zadanie);
}

// Ten plik wczytuje się przed workboksem, więc odpowiada pierwszy.
self.addEventListener('fetch', (e) => {
  if (e.request.method === 'GET' && plikAplikacji(e.request.url)) e.respondWith(podaj(e.request));
});
