// Dołączane do service workera (pwa.config.js). Gdy kartę odświeżono w trakcie
// instalacji, Chrome potrafi zostawić nową wersję jako „waiting" mimo skipWaiting
// przy starcie (#196). Ponowne wywołanie, o które prosi karta, ją odblokowuje.
self.addEventListener('message', (e) => {
  if (e.data === 'przejmij') e.waitUntil(self.skipWaiting());
});

// Każda wersja trzyma pliki we własnej pamięci (`cacheId` z pwa.config.js). Workbox
// domyślnie ma jedną wspólną i przy aktywacji kasuje z niej wszystko spoza swojej
// wersji, także pliki następnej, która właśnie się instaluje (#274).
//
// Zostają dwie pamięci: działającej wersji i poprzedniej. Karta może mieć już stary
// index.html i dopiero prosić o jego pliki, a na serwerze też ich nie ma (#264).
// Resztę usuwamy sami, ale tylko to, co istniało na początku naszej instalacji:
// nowsza pamięć należy do wersji, która dopiero przyjdzie.
const MOJA = `budzet-__WERSJA__-precache-v2-${self.registration.scope}`;
// Sprzed własnych pamięci: wspólna pamięć workboksa i kopia poprzedniej wersji.
const WSPOLNA = `workbox-precache-v2-${self.registration.scope}`;
const KOPIA = 'poprzednia-wersja';

const czyWersji = (nazwa) => nazwa === KOPIA || nazwa.includes('-precache-');

// Service worker bywa zatrzymywany między zdarzeniami, więc pamiętamy na dysku.
// `dzialajace`: [działająca, poprzednia], zapisuje tylko aktywacja. Zastane
// pamięci każda wersja zapisuje pod własnym adresem.
const STAN = 'budzet-wersje';
const DZIALAJACE = 'dzialajace';
const ZASTANE = `zastane/${MOJA}`;
const adresStanu = (klucz) => new URL(`/${STAN}/${encodeURIComponent(klucz)}`, self.location.origin).href;
async function czytaj(klucz) {
  const wpis = await (await caches.open(STAN)).match(adresStanu(klucz));
  return wpis ? JSON.parse(await wpis.text()) : [];
}
const zapisz = async (klucz, nazwy) => (await caches.open(STAN)).put(adresStanu(klucz), new Response(JSON.stringify(nazwy)));

async function przygotuj() {
  const zastane = (await caches.keys()).filter(nazwa => czyWersji(nazwa) && nazwa !== MOJA);
  // Od razu, żeby na urządzeniu nie leżały naraz trzy wersje (#275). Starszej niż
  // poprzednia nikt już nie potrzebuje, chyba że właśnie do niej wracamy.
  const [dzialajaca, poprzednia = KOPIA] = await czytaj(DZIALAJACE);
  // Inna wersja właśnie wchodzi: może to być ta „poprzednia", do której wrócił serwer.
  const { waiting, active } = self.registration;
  const ktosWchodzi = waiting || active?.state === 'activating';
  if (!ktosWchodzi && dzialajaca !== MOJA && poprzednia !== MOJA) await caches.delete(poprzednia);
  await zapisz(ZASTANE, zastane);
}

async function posprzataj() {
  const zastane = await czytaj(ZASTANE);
  const [dzialajaca = zastane.includes(WSPOLNA) ? WSPOLNA : undefined, starsza] = await czytaj(DZIALAJACE);
  // Ponowna aktywacja tej samej wersji: poprzednia się nie zmienia.
  const poprzednia = dzialajaca === MOJA ? starsza : dzialajaca;
  await zapisz(DZIALAJACE, [MOJA, poprzednia].filter(Boolean));
  // Następna już się instaluje i może nią być wersja, którą uznalibyśmy za zbędną
  // (powrót do wcześniejszej). Resztę usunie jej aktywacja.
  if (self.registration.installing || self.registration.waiting) return;
  const zbedne = [...zastane, starsza].filter(nazwa => nazwa && nazwa !== MOJA && nazwa !== poprzednia);
  await Promise.all(zbedne.map(nazwa => caches.delete(nazwa)));
  const stan = await caches.open(STAN);
  await Promise.all([...zbedne, MOJA].map(nazwa => stan.delete(adresStanu(`zastane/${nazwa}`))));
}

// Błąd pamięci nie może zatrzymać instalacji ani aktywacji nowej wersji.
self.addEventListener('install', (e) => { e.waitUntil(przygotuj().catch(() => {})); });
self.addEventListener('activate', (e) => { e.waitUntil(posprzataj().catch(() => {})); });

const plikAplikacji = (adres) => {
  const { origin, pathname } = new URL(adres);
  return origin === self.location.origin && pathname.startsWith('/assets/');
};

// Nazwa pliku z /assets/ wynika z jego treści, więc w której pamięci leży, nie ma znaczenia.
async function podaj(zadanie) {
  try {
    const plik = await caches.match(zadanie, { ignoreVary: true });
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
