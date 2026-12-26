// Gdy główny plik JS albo arkusz stylów z index.html się nie wczyta (po wdrożeniu
// starego pliku już nie ma, #264): jedno przeładowanie, a potem komunikat zamiast
// pustej strony. Osobny plik, bo CSP nie pozwala na skrypt w index.html, i bez hasha
// w nazwie, bo odwołuje się do niego także stary index.html. Zwykły skrypt, nie moduł:
// musi zacząć słuchać, zanim przeglądarka dojdzie do plików aplikacji.
(() => {
  // Ten sam wpis i odstęp co w src/lib/nowaWersja.js: po przeładowaniu stąd samo
  // przejście na nową wersję czeka, więc te dwa się nie napędzają.
  const KLUCZ = 'nowaWersja';
  const ODSTEP_MS = 5 * 60_000;
  const SIEC_MS = 5000;
  const PRZEJECIE_MS = 3000;

  let brakJs = false;
  let naprawia = false;
  let dotknieta = false;
  let zIndexu = null; // null: strona jeszcze się wczytuje, więc każdy plik jest z index.html

  // #start to tekst z index.html, który aplikacja zastępuje przy starcie.
  const dziala = () => document.querySelector('#root > :not(#start)') !== null;

  // Jak jestSiec() w src/lib/siec.js: HEAD omija service workera.
  async function jestSiec() {
    if (!navigator.onLine) return false;
    try {
      const { status } = await fetch('/sw.js', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(SIEC_MS) });
      return status < 500;
    } catch {
      return false;
    }
  }

  // Bez sessionStorage nie da się dopilnować, że to jeden raz, więc od razu komunikat.
  function pierwszyRaz() {
    try {
      const wpis = JSON.parse(sessionStorage.getItem(KLUCZ)) ?? {};
      const teraz = Date.now();
      if (Math.abs(teraz - wpis.ratunek) < ODSTEP_MS) return false;
      sessionStorage.setItem(KLUCZ, JSON.stringify({ ...wpis, czas: teraz, ratunek: teraz }));
      return true;
    } catch {
      return false;
    }
  }

  // Dopóki działa stary service worker, przeładowanie dałoby ten sam index.html.
  async function nowyServiceWorker() {
    const rejestracja = await navigator.serviceWorker?.getRegistration();
    await rejestracja?.update();
    const nowy = rejestracja?.installing ?? rejestracja?.waiting;
    if (!nowy) return;
    nowy.postMessage('przejmij'); // public/sw-przejecie.js
    await new Promise((gotowe) => {
      nowy.addEventListener('statechange', () => {
        if (nowy.state === 'activated' || nowy.state === 'redundant') gotowe();
      });
    });
  }

  // Bez arkusza stylów aplikacja działa: nie zabieramy tego, co ktoś zaczął.
  const wUzyciu = () => dziala() && dotknieta;

  const czekajNaServiceWorker = () => Promise.race([
    nowyServiceWorker().catch(() => {}),
    new Promise((gotowe) => { setTimeout(gotowe, PRZEJECIE_MS); }),
  ]);

  function pokaz(siec) {
    const [tytul, opis, etykieta] = siec
      ? [
        brakJs ? 'Nie udało się wczytać aplikacji' : 'Nie udało się wczytać wyglądu aplikacji',
        'Mogła właśnie pojawić się nowa wersja. Odśwież stronę. Zapisane dane są bezpieczne.',
        'Odśwież',
      ]
      : ['Brak połączenia z internetem', 'Aplikacja nie wczytała się w całości. Spróbuj ponownie, gdy wróci połączenie.', 'Spróbuj ponownie'];
    // Style w elementach, bo arkusza może właśnie nie być.
    const element = (nazwa, tekst, style) => {
      const el = document.createElement(nazwa);
      el.textContent = tekst;
      el.style.cssText = style;
      return el;
    };
    const ramka = element('div', '', 'box-sizing:border-box;max-width:28rem;margin:0 auto;padding:4rem 1.5rem;text-align:center;font-family:system-ui,sans-serif;line-height:1.5;color:#4b5563');
    ramka.id = 'ratunek';
    ramka.setAttribute('role', 'alert');
    const przycisk = element('button', etykieta, 'min-height:44px;margin-top:1rem;padding:0 1.5rem;border:0;border-radius:.75rem;background:#4f46e5;color:#fff;font:inherit;font-weight:600;cursor:pointer');
    przycisk.type = 'button';
    przycisk.addEventListener('click', async () => {
      przycisk.disabled = true;
      przycisk.textContent = 'Sprawdzanie…';
      // Bez sieci stronę może podać service worker; bez niego przeładowanie
      // skończyłoby się ekranem błędu przeglądarki.
      if (await jestSiec() || navigator.serviceWorker?.controller) {
        await czekajNaServiceWorker();
        location.reload();
      } else pokaz(false);
    });
    ramka.append(
      element('h1', tytul, 'margin:0;font-size:1.25rem;font-weight:600;color:#1f2937'),
      element('p', opis, 'margin:.5rem 0 0'),
      przycisk,
    );
    document.querySelectorAll('#ratunek, #start').forEach(el => el.remove());
    document.body.prepend(ramka); // nad aplikacją, jeśli działa bez arkusza stylów
  }

  async function napraw() {
    const siec = await jestSiec();
    if (siec && !wUzyciu() && pierwszyRaz()) {
      await czekajNaServiceWorker();
      if (!wUzyciu()) { // w trakcie czekania ktoś mógł zacząć pisać
        location.reload();
        return;
      }
    }
    if (!document.body) await new Promise((gotowe) => { document.addEventListener('DOMContentLoaded', gotowe); });
    pokaz(siec);
  }

  for (const zdarzenie of ['pointerdown', 'keydown']) {
    window.addEventListener(zdarzenie, () => { dotknieta = true; }, { capture: true, passive: true });
  }
  // „Odśwież" z index.html. Sam link gubi fragment adresu, a w nim może być
  // jednorazowy link do ustawienia hasła; bez JS nie da się go zachować.
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('#start a')) return;
    e.preventDefault();
    location.reload();
  });
  // Tuż przed uruchomieniem aplikacji. Później dochodzą pliki widoków, których
  // pilnuje src/nawigacja/leniwy.jsx, a błąd arkusza z index.html może przyjść
  // dopiero wtedy, więc sama działająca aplikacja o niczym nie świadczy.
  document.addEventListener('readystatechange', () => {
    zIndexu ??= [...document.querySelectorAll('script, link')];
  });
  // Błąd wczytania pliku nie wędruje w górę, stąd `capture`.
  window.addEventListener('error', ({ target }) => {
    const js = target instanceof HTMLScriptElement && target.type === 'module';
    const css = target instanceof HTMLLinkElement && target.relList.contains('stylesheet');
    if (!(js || css) || !(target.src || target.href).includes('/assets/')) return;
    if (zIndexu && !zIndexu.includes(target)) return;
    brakJs ||= js;
    if (naprawia) return;
    naprawia = true;
    napraw();
  }, true);
})();
