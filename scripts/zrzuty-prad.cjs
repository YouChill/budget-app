// Zrzuty projektu ekranów modułu Prąd (#170), bez połączenia z jakąkolwiek bazą.
//
//   node scripts/zrzuty-prad.cjs            → zrzuty-prad/*.png (katalog poza gitem)
//   node scripts/zrzuty-prad.cjs pulpit     → tylko pliki z „pulpit" w nazwie
//
// Uruchamia aplikację lokalnie z fikcyjnym adresem Supabase (*.invalid) i fikcyjną
// sesją. Każde żądanie poza localhost dostaje pustą odpowiedź albo jest blokowane.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const KORZEN = path.resolve(__dirname, '..');
const CEL = path.join(KORZEN, 'zrzuty-prad');
const BAZA = 'https://przyklad.invalid';
const SZEROKOSCI = [1280, 380];
const ROWNOLEGLE = 4;

const EKRANY = [
  ['energia-A', '/prad/pulpit'],
  ['energia-B-naglowek', '/prad/pulpit?b=naglowek'],
  ['energia-B-wykres', '/prad/pulpit?b=wykres'],
  ['energia-B-przejscia', '/prad/pulpit?b=przejscia', [380]],
  ['wydajnosc-A', '/prad/wydajnosc'],
  ['wydajnosc-B', '/prad/wydajnosc?b=wydajnosc'],
  ['zuzycie', '/prad/zuzycie'],
  ['pompa', '/prad/pompa'],
  ['dziennik', '/prad/dziennik'],
  ['dziennik-dodawanie', '/prad/dziennik', [380], (s) => s.getByRole('button', { name: 'Dodaj' }).click()],
  ['taryfy-i-faktury', '/prad/taryfy', SZEROKOSCI, (s) => s.locator('summary', { hasText: 'dokumenty: 3' }).click()],
  ['blad-pobrania', '/prad/pulpit?atrapa=blad', [380]],
  ['menu-wiecej', '/prad/pulpit', [380], (s) => s.getByRole('button', { name: /^Więcej/ }).click()],
];

const uzytkownik = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'demo@example.com', user_metadata: { name: 'Demo' }, app_metadata: {} };
const sesja = () => ({
  access_token: 'atrapa', refresh_token: 'atrapa', token_type: 'bearer', expires_in: 86400,
  expires_at: Math.floor(Date.now() / 1000) + 86400, user: uzytkownik,
});

async function odpowiedz(route) {
  const zadanie = route.request();
  const adres = new URL(zadanie.url());
  if (adres.hostname === 'localhost') return route.continue();
  if (adres.origin !== BAZA) return route.abort();
  const naglowki = {
    'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*',
    'access-control-expose-headers': 'content-range', 'content-range': '0-0/3', 'content-type': 'application/json',
  };
  const jeden = (zadanie.headers().accept ?? '').includes('vnd.pgrst.object');
  const tresc = adres.pathname.startsWith('/auth/') ? uzytkownik
    : jeden ? { id: uzytkownik.id, email: uzytkownik.email, display_name: 'Demo', household_id: uzytkownik.id } : [];
  return route.fulfill({ status: 200, headers: naglowki, body: JSON.stringify(tresc) });
}

async function zrzut(przegladarka, port, [nazwa, adres, , akcja], szerokosc) {
  const kontekst = await przegladarka.newContext({
    viewport: { width: szerokosc, height: 800 }, deviceScaleFactor: 2, locale: 'pl-PL', timezoneId: 'Europe/Warsaw',
    serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  try {
    await kontekst.route('**/*', odpowiedz);
    await kontekst.addInitScript((s) => localStorage.setItem('sb-przyklad-auth-token', JSON.stringify(s)), sesja());
    const strona = await kontekst.newPage();
    const bledy = [];
    strona.on('pageerror', (e) => bledy.push(e.message));
    await strona.goto(`http://localhost:${port}${adres}`);
    await strona.locator('main h2, main [role=alert]').first().waitFor({ timeout: 60000 });
    if (akcja) await akcja(strona);
    if (await strona.getByRole('dialog').count() === 0) {
      // Pełna wysokość okna zamiast fullPage: przyklejone paski zostają na brzegach.
      const wysokosc = await strona.evaluate(() => document.documentElement.scrollHeight);
      await strona.setViewportSize({ width: szerokosc, height: Math.max(800, wysokosc) });
    } else {
      await strona.waitForTimeout(300);
      if (await strona.getByRole('dialog').count() === 0) bledy.push('okno zamknęło się samo');
    }
    await strona.waitForTimeout(2200); // animacje wykresów
    const nadmiar = await strona.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (nadmiar > 0) bledy.push(`strona szersza od okna o ${nadmiar} px`);
    const plik = path.join(CEL, `${nazwa}-${szerokosc}.png`);
    await strona.screenshot({ path: plik });
    return { plik, bledy };
  } finally {
    await kontekst.close();
  }
}

(async () => {
  fs.mkdirSync(CEL, { recursive: true });
  process.env.VITE_SUPABASE_URL = BAZA;
  process.env.VITE_SUPABASE_ANON_KEY = 'atrapa';
  // Wersja produkcyjna (jak na telefonie), budowana poza dist/.
  const { build, preview } = await import('vite');
  const outDir = path.join(CEL, 'aplikacja');
  await build({ root: KORZEN, logLevel: 'error', build: { outDir, emptyOutDir: true } });
  const serwer = await preview({ root: KORZEN, logLevel: 'error', build: { outDir }, preview: { port: 5199, host: 'localhost' } });
  const port = serwer.httpServer.address().port;
  const przegladarka = await chromium.launch();
  const filtr = process.argv[2] ?? '';
  const zadania = EKRANY.filter(([n]) => n.includes(filtr)).flatMap(e => (e[2] ?? SZEROKOSCI).map(s => [e, s]));
  let bylBlad = false;
  const pracownik = async () => {
    for (let z = zadania.shift(); z; z = zadania.shift()) {
      const { plik, bledy } = await zrzut(przegladarka, port, ...z);
      if (bledy.length) bylBlad = true;
      console.log(path.relative(KORZEN, plik), bledy.length ? `✗ ${bledy.join('; ')}` : '✓');
    }
  };
  try {
    await Promise.all(Array.from({ length: ROWNOLEGLE }, pracownik));
  } finally {
    await przegladarka.close();
    await serwer.close();
  }
  process.exit(bylBlad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
