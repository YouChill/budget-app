// Zrzuty ekranów Pulpitu (#285), oszczędności (#292), paliwa (#289), gazu, wody i ścieków (#287, #298) i modułu Prąd (#170) na zmyślonych danych, bez połączenia z jakąkolwiek bazą.
//
//   node scripts/zrzuty-prad.cjs            → zrzuty-prad/*.png (katalog poza gitem)
//   node scripts/zrzuty-prad.cjs energia    → tylko pliki z „energia" w nazwie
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

const nowaFaktura = async (s) => {
  await s.getByRole('button', { name: 'Dodaj fakturę' }).click();
  for (const [pole, wartosc] of [[/^Numer/, 'FV/2026/12/17'], ['Okres od', '2026-12-01'], ['Okres do', '2026-12-31'], [/^Zużycie, m³/, '75,5'], [/^Zużycie, kWh/, '845'],
    [/^Kwota do zapłaty/, '318,40'], [/^Data wystawienia/, '2026-12-05'], ['Termin płatności', '2026-12-28']]) await s.getByLabel(pole).fill(wartosc);
};

// Pulpit czeka na treść wszystkich kafelków, bo każdy wczytuje się osobno.
// [nazwa, adres, { dane: scenariusz z src/test/atrapaEnergii.js | 'blad', szerokosci, akcja, offline }]
const EKRANY = [
  ['pulpit', '/pulpit'],
  ['miesiac-limity', '/wydatki/miesiac/2026-12'],
  ['nawigacja-zwinieta', '/pulpit', { szerokosci: [1280], akcja: (s) => s.getByRole('button', { name: 'Finanse' }).click() }],
  ['pulpit-pusty', '/pulpit', { dane: 'pusto' }],
  ['pulpit-blad', '/pulpit', { dane: 'blad' }],
  ['pulpit-bez-sieci', '/pulpit', { offline: true }],
  ['pulpit-kwoty', '/pulpit', { akcja: (s) => s.getByRole('button', { name: 'Pokaż kwoty oszczędności' }).click() }],
  ['oszczednosci', '/wydatki/oszczednosci'],
  ['oszczednosci-braki', '/wydatki/oszczednosci', { dane: 'braki' }],
  ['oszczednosci-puste', '/wydatki/oszczednosci', { dane: 'pusto' }],
  ['oszczednosci-tabele', '/wydatki/oszczednosci', { szerokosci: [380], akcja: async (s) => { for (const t of await s.locator('main summary').all()) await t.click(); } }],
  ['oszczednosci-salda', '/wydatki/oszczednosci', { dane: 'braki', akcja: (s) => s.getByRole('button', { name: 'Wpisz salda za miesiąc' }).click() }],
  ['oszczednosci-nowe-konto', '/wydatki/oszczednosci', { akcja: (s) => s.getByRole('button', { name: 'Dodaj konto' }).click() }],
  ['oszczednosci-edycja', '/wydatki/oszczednosci', { szerokosci: [380], akcja: (s) => s.getByRole('button', { name: 'Edytuj: Złoto' }).click() }],
  ['paliwo', '/auto/paliwo'],
  ['paliwo-pusto', '/auto/paliwo', { dane: 'pusto' }],
  ['paliwo-same-wydatki', '/auto/paliwo', { dane: 'same-wydatki' }],
  ['paliwo-tabele', '/auto/paliwo', { szerokosci: [380], akcja: async (s) => { for (const t of await s.locator('main summary').all()) await t.click(); } }],
  ['paliwo-nowe', '/auto/paliwo', { akcja: async (s) => {
    await s.getByRole('button', { name: 'Dodaj tankowanie' }).click();
    await s.getByLabel('Litry').fill('38,5');
    await s.getByLabel(/^Kwota za paliwo/).fill('242,55');
  } }],
  ['paliwo-ostrzezenie', '/auto/paliwo', { szerokosci: [380], akcja: async (s) => {
    await s.getByRole('button', { name: 'Dodaj tankowanie' }).click();
    await s.getByLabel('Litry').fill('38,5');
    await s.getByLabel(/^Kwota za paliwo/).fill('442,55');
    await s.getByLabel(/^Przebieg/).fill('61000');
    await s.getByRole('checkbox', { name: /^Dodaj też wydatek/ }).check();
    await s.getByText('Jeśli wszystko się zgadza').scrollIntoViewIfNeeded();
  } }],
  ['paliwo-wybor-wydatku', '/auto/paliwo', { akcja: async (s) => {
    await s.getByText('Tankowania bez wydatku (1)').click();
    await s.getByRole('button', { name: /^Wybierz wydatek/ }).click();
    await s.getByRole('radio').nth(2).check();
  } }],
  ['paliwo-rozlacz', '/auto/paliwo', { szerokosci: [380], akcja: (s) => s.getByRole('button', { name: /^Połączony wydatek/ }).first().click() }],
  ['paliwo-auto', '/auto/paliwo', { szerokosci: [380], akcja: (s) => s.getByRole('button', { name: 'Edytuj: Auto miejskie' }).click() }],
  ['gaz', '/media/gaz'],
  ['gaz-pusto', '/media/gaz', { dane: 'pusto' }],
  ['gaz-same-wydatki', '/media/gaz', { dane: 'same-wydatki', szerokosci: [380] }],
  ['gaz-liczby', '/media/gaz', { szerokosci: [380], akcja: (s) => s.getByText('Pokaż liczby').click() }],
  ['gaz-nowa-faktura', '/media/gaz', { akcja: nowaFaktura }],
  ['gaz-wybor-wydatku', '/media/gaz', { akcja: async (s) => {
    await nowaFaktura(s);
    await s.getByRole('button', { name: 'Zapisz' }).click();
    await s.getByRole('radio').first().check();
  } }],
  ['gaz-faktura-czeka', '/media/gaz', { szerokosci: [380], akcja: async (s) => {
    await s.getByRole('button', { name: /^Edytuj: Rozliczenie/ }).first().click();
    await s.getByRole('button', { name: 'Odłącz wydatek' }).scrollIntoViewIfNeeded();
  } }],
  ['gaz-faktura-potwierdzona', '/media/gaz', { szerokosci: [380], akcja: (s) => s.getByRole('button', { name: /^Edytuj: Rozliczenie/ }).nth(1).click() }],
  ['gaz-usuwanie', '/media/gaz', { szerokosci: [380], akcja: async (s) => {
    await s.getByRole('button', { name: /^Edytuj: Rozliczenie/ }).first().click();
    await s.getByRole('button', { name: 'Usuń' }).click();
  } }],
  ['gaz-odczyt', '/media/gaz', { szerokosci: [380], akcja: async (s) => {
    await s.getByRole('button', { name: 'Dodaj odczyt' }).click();
    await s.getByLabel(/^Stan licznika/).fill('12,5');
  } }],
  ['woda', '/media/woda'],
  ['woda-pusto', '/media/woda', { dane: 'pusto', szerokosci: [380] }],
  ['woda-liczby', '/media/woda', { szerokosci: [380], akcja: (s) => s.getByText('Pokaż liczby').click() }],
  ['woda-nowa-faktura', '/media/woda', { szerokosci: [380], akcja: async (s) => {
    await s.getByRole('button', { name: 'Dodaj fakturę' }).click();
    await s.getByLabel('Za co').selectOption('scieki');
  } }],
  ['rok', '/wydatki/rok/2026', { szerokosci: [1280] }],
  ['energia', '/prad/podsumowanie'],
  ['energia-po-zwrocie', '/prad/podsumowanie', { dane: 'po-zwrocie' }],
  ['energia-pusta', '/prad/podsumowanie', { dane: 'pusto' }],
  ['energia-blad', '/prad/podsumowanie', { dane: 'blad', szerokosci: [380] }],
  ['energia-liczby', '/prad/podsumowanie', { szerokosci: [380], akcja: (s) => s.getByText('Pokaż liczby').click() }],
  ['wydajnosc', '/prad/wydajnosc'],
  ['zuzycie', '/prad/zuzycie'],
  ['zuzycie-2025', '/prad/zuzycie?rok=2025', { szerokosci: [380] }],
  ['pompa', '/prad/pompa'],
  ['dziennik', '/prad/dziennik'],
  ['dziennik-edycja', '/prad/dziennik', { akcja: (s) => s.getByRole('button', { name: 'Edytuj: Krzywa grzewcza niżej o 2°C' }).click() }],
  ['dziennik-niedokonczona-data', '/prad/dziennik', { szerokosci: [380], akcja: async (s) => {
    await s.getByRole('button', { name: 'Edytuj: Krzywa grzewcza niżej o 2°C' }).click();
    await s.getByLabel(/^Do kiedy/).pressSequentially('12');
    await s.getByRole('button', { name: 'Zapisz' }).click();
    await s.getByText('Dokończ datę').waitFor();
  } }],
  ['taryfy', '/prad/taryfy', { akcja: (s) => s.locator('summary', { hasText: 'dokumenty: 3' }).click() }],
  ['faktura-dodawanie', '/prad/taryfy', { szerokosci: [380], akcja: (s) => s.getByRole('button', { name: 'Dodaj fakturę' }).click() }],
  ['menu-wiecej', '/prad/podsumowanie', { szerokosci: [380], akcja: (s) => s.getByRole('button', { name: /^Więcej/ }).click() }],
  ['bez-sieci', '/wydatki/rok/2026', { offline: true }],
];

const uzytkownik = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'demo@example.com', user_metadata: { name: 'Demo' }, app_metadata: {} };
const sesja = () => ({
  access_token: 'atrapa', refresh_token: 'atrapa', token_type: 'bearer', expires_in: 86400,
  expires_at: Math.floor(Date.now() / 1000) + 86400, user: uzytkownik,
});

// Zmyślone wydatki grudnia 2026 (atrapa.DZIS) i kolejka: 7 operacji, 2 z tego miesiąca.
const tx = (id, dzien, typ, kwota, kategoria) => ({ id, data: `2026-12-${dzien}`, typ, kwota, kategoria, podkategoria: null, osoba: 'Osoba A', komentarz: null });
const TRANSAKCJE = [
  tx('t1', '01', 'Przychód', 5000, 'Wynagrodzenie'), tx('t2', '03', 'Wydatek', 820, 'Jedzenie'),
  { ...tx('t5', '05', 'Wydatek', 410, 'Jedzenie'), osoba: 'Osoba B' },
  tx('t3', '08', 'Wydatek', 315.5, 'Transport'), tx('t4', '12', 'Wydatek', 1200, 'Mieszkanie'),
];
const LIMITY = [['Jedzenie', 1000, 'Osoba A'], ['Jedzenie', 400, 'Osoba B'], ['Transport', 500, null]].map(([kategoria, limit_kwota, osoba]) => ({ kategoria, limit_kwota, zakres: 'yearly', miesiac: null, rok: 2026, osoba }));
const budzet = (adres, paliwo) => {
  const tabela = adres.pathname.split('/').pop();
  // Zapytania modułu Paliwo: wydatki na paliwo albo wszystkie wydatki z okresu.
  if (tabela === 'transakcje' && adres.searchParams.get('typ') === 'eq.Wydatek') {
    const [od, doDnia] = adres.searchParams.getAll('data').map(w => w.slice(4));
    const wiersze = (paliwo.transakcje ?? []).filter(w => (od ? w.data >= od && w.data <= doDnia : w.podkategoria === 'Paliwo'));
    return [wiersze, wiersze.length];
  }
  if (tabela === 'transakcje') return [TRANSAKCJE, TRANSAKCJE.length];
  if (tabela === 'budzety') return [adres.searchParams.get('zakres') === 'eq.yearly' ? LIMITY : [], LIMITY.length];
  if (tabela === 'osoby') return [[{ nazwa: 'Osoba A' }, { nazwa: 'Osoba B' }], 2];
  if (tabela === 'transakcje_dowody') return [[], adres.searchParams.has('data') ? 2 : 7];
  return [[], 0];
};

const odpowiedz = (energia, oszczednosci, paliwo, media) => async (route) => {
  const zadanie = route.request();
  const adres = new URL(zadanie.url());
  if (adres.hostname === 'localhost') return route.continue();
  if (adres.origin !== BAZA) return route.abort();
  const naglowki = {
    'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*',
    'access-control-expose-headers': 'content-range', 'content-range': '0-0/3', 'content-type': 'application/json',
  };
  const profil = zadanie.headers()['accept-profile'] ?? zadanie.headers()['content-profile'];
  if (zadanie.method() !== 'OPTIONS' && profil === 'energia') {
    if (!energia) return route.fulfill({ status: 500, headers: naglowki, body: '{"message":"atrapa: błąd"}' });
    const wiersze = energia[adres.pathname.split('/').pop()] ?? [];
    return route.fulfill({ status: 200, headers: { ...naglowki, 'content-range': `0-${wiersze.length}/${wiersze.length}` }, body: JSON.stringify(wiersze) });
  }
  if (zadanie.method() !== 'OPTIONS' && ['pojazdy', 'media'].includes(profil)) {
    if (!energia) return route.fulfill({ status: 500, headers: naglowki, body: '{"message":"atrapa: błąd"}' });
    const tabela = adres.pathname.split('/').pop();
    const rodzaje = adres.searchParams.get('rodzaj') ?? adres.searchParams.get('licznik'); // in.(woda,scieki)
    const wiersze = profil === 'pojazdy' ? paliwo[tabela] ?? []
      : media.flatMap(m => m[tabela] ?? []).filter(w => !rodzaje || rodzaje.slice(4, -1).split(',').includes(w.rodzaj ?? w.licznik));
    return route.fulfill({ status: 200, headers: { ...naglowki, 'content-range': `0-${wiersze.length}/${wiersze.length}` }, body: JSON.stringify(wiersze) });
  }
  if (zadanie.method() !== 'OPTIONS' && profil === 'budzet') {
    if (!energia) return route.fulfill({ status: 500, headers: naglowki, body: '{"message":"atrapa: błąd"}' });
    // „pusto" to pusta mapa: nowe gospodarstwo nie ma też wydatków.
    const zOszczednosci = oszczednosci[adres.pathname.split('/').pop()];
    const [wiersze, ile] = zOszczednosci ? [zOszczednosci, zOszczednosci.length] : Object.keys(energia).length ? budzet(adres, paliwo) : [[], 0];
    return route.fulfill({ status: 200, headers: { ...naglowki, 'content-range': ile ? `0-${ile - 1}/${ile}` : '*/0' }, body: JSON.stringify(wiersze) });
  }
  const jeden = (zadanie.headers().accept ?? '').includes('vnd.pgrst.object');
  const tresc = adres.pathname.startsWith('/auth/') ? uzytkownik
    : jeden ? { id: uzytkownik.id, email: uzytkownik.email, display_name: 'Demo', household_id: uzytkownik.id } : [];
  return route.fulfill({ status: 200, headers: naglowki, body: JSON.stringify(tresc) });
};

async function zrzut(przegladarka, port, { atrapa, atrapaOszczednosci, atrapaPaliwa, atrapaMediow }, [nazwa, adres, { dane = 'dane', akcja, offline } = {}], szerokosc) {
  const kontekst = await przegladarka.newContext({
    viewport: { width: szerokosc, height: 800 }, deviceScaleFactor: 2, locale: 'pl-PL', timezoneId: 'Europe/Warsaw',
    serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  try {
    await kontekst.route('**/*', odpowiedz(dane === 'blad' ? null : atrapa.odpowiedziBazy(['braki', 'same-wydatki'].includes(dane) ? 'dane' : dane), atrapaOszczednosci.oszczednosciZBazy(dane), atrapaPaliwa.paliwoZBazy(dane), [atrapaMediow.mediaZBazy(dane), atrapaMediow.wodaZBazy(dane)]));
    await kontekst.addInitScript((s) => localStorage.setItem('sb-przyklad-auth-token', JSON.stringify(s)), sesja());
    const strona = await kontekst.newPage();
    await strona.clock.setFixedTime(new Date(`${atrapa.DZIS}T12:00:00+01:00`));
    const bledy = [];
    strona.on('pageerror', (e) => bledy.push(e.message));
    await strona.goto(`http://localhost:${port}${adres}`);
    await strona.locator('main h2, main h3, main [role=alert]').first().waitFor({ timeout: 60000 });
    if (adres === '/pulpit') await strona.waitForFunction(() => !document.querySelector('main .animate-pulse'), null, { timeout: 60000 });
    if (offline) {
      await kontekst.setOffline(true);
      await strona.locator('a[aria-disabled=true]').first().waitFor({ state: 'attached' });
    }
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
  const atrapa = await import('../src/test/atrapaEnergii.js');
  // Moduł aplikacji (importy bez rozszerzeń) wczytuje Vite, nie sam Node.
  const { runnerImport } = await import('vite');
  const { module: atrapaOszczednosci } = await runnerImport(path.join(KORZEN, 'src/test/atrapaOszczednosci.js'));
  const { module: atrapaPaliwa } = await runnerImport(path.join(KORZEN, 'src/test/atrapaPaliwa.js'));
  const { module: atrapaMediow } = await runnerImport(path.join(KORZEN, 'src/test/atrapaMediow.js'));
  const przegladarka = await chromium.launch();
  const filtr = process.argv[2] ?? '';
  const zadania = EKRANY.filter(([n]) => n.includes(filtr)).flatMap(e => (e[2]?.szerokosci ?? SZEROKOSCI).map(s => [e, s]));
  let bylBlad = false;
  const pracownik = async () => {
    for (let z = zadania.shift(); z; z = zadania.shift()) {
      const { plik, bledy } = await zrzut(przegladarka, port, { atrapa, atrapaOszczednosci, atrapaPaliwa, atrapaMediow }, ...z);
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
