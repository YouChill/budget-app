import { processOfflineOperation } from './api';
import { czyOdrzucona, przyczynaBledu } from '../lib/bledyWysylki';
import { czyNieWyszlo } from '../lib/odswiezanieTokenu';
import { poZapisie, polacz, przenies, tresc } from '../lib/zmianyTransakcji';
import { logger } from '../utils/logger';

export const QUEUE_KEY = 'budget_offline_queue';
const VALID_ACTIONS = ['addTransakcja', 'updateTransakcja', 'deleteTransakcja'];

// Czego nie dało się zapisać w localStorage po wysyłce: co już dotarło i nowe
// pola wpisów. Kolejka na dysku zostaje nietknięta, a do końca tej sesji strony
// nie wysyłamy tego samego drugi raz.
const wyslane = new Set();
const poprawki = new Map();

function getQueue() {
  let queue;
  try {
    queue = JSON.parse(localStorage.getItem(QUEUE_KEY)) || [];
  } catch {
    return [];
  }
  // Wpis bez id dostaje je z miejsca w kolejce: do pierwszego zapisu, który je
  // utrwali, każdy odczyt daje to samo. Inaczej wysłanie jednego takiego wpisu
  // usuwałoby wszystkie (#250).
  queue = queue.map((op, i) => (op.id ? op : { ...op, id: `bez_id_${i}` }));
  if (wyslane.size === 0 && poprawki.size === 0) return queue;
  return queue
    .filter(op => !wyslane.has(op.id))
    .map(op => (poprawki.has(op.id) ? { ...op, ...poprawki.get(op.id) } : op));
}

const sluchacze = new Set();
/** Woła `fn` po każdej zmianie kolejki, także w innej karcie; zwraca wypisanie. */
export function poZmianieKolejki(fn) {
  const zInnejKarty = (e) => { if (e.key === null || e.key === QUEUE_KEY) fn(); };
  sluchacze.add(fn);
  window.addEventListener('storage', zInnejKarty);
  return () => {
    sluchacze.delete(fn);
    window.removeEventListener('storage', zInnejKarty);
  };
}

// `queue` pochodzi zawsze z getQueue(), więc udany zapis obejmuje też to, co
// dotąd było tylko w pamięci.
function saveQueue(queue) {
  try {
    if (queue.length > 0) localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    else localStorage.removeItem(QUEUE_KEY);
    wyslane.clear();
    poprawki.clear();
    sluchacze.forEach(fn => fn());
  } catch (err) {
    if (err?.name === 'QuotaExceededError' || err?.code === 22) {
      logger.error('OfflineQueue', 'localStorage pełne — nie można zapisać kolejki offline', err);
    }
    throw err;
  }
}

const nowyId = () => `offline_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

export function addToQueue(operation) {
  if (!operation?.action || !VALID_ACTIONS.includes(operation.action)) {
    throw new Error(`Nieznana operacja offline: ${operation?.action}`);
  }
  if (!operation.payload) {
    throw new Error('Operacja offline bez danych (payload)');
  }
  const queue = getQueue();
  queue.push({
    ...operation,
    id: nowyId(),
    timestamp: Date.now(),
  });
  saveQueue(queue);
  return queue;
}

// Czy operacja należy do danego użytkownika. Wpisy sprzed wprowadzenia
// userId (stare kolejki) traktujemy jako należące do bieżącego użytkownika.
function belongsTo(op, userId) {
  return !op.userId || !userId || op.userId === userId;
}

/**
 * Operacje w kolejce. Z `userId` — tylko operacje tego użytkownika: kolejka
 * leży w localStorage i przeżywa wylogowanie, więc na współdzielonym
 * urządzeniu może zawierać wpisy innego konta.
 */
export function getQueuedOperations(userId) {
  return getQueue().filter(op => belongsTo(op, userId));
}

/** Usuwa niewysłane operacje użytkownika (wylogowanie); wpisy innych kont zostają. */
export function usunOperacjeUzytkownika(userId) {
  saveQueue(getQueue().filter(op => !belongsTo(op, userId)));
}

/** Transakcja, której dotyczy operacja (stare dodania bez id są same dla siebie). */
export const kluczTransakcji = (op) => op.payload?.id ?? op.payload?.transakcja?.id ?? op.id;

/**
 * Co czeka na wysłanie dla tej transakcji: `usuwana` albo `wersja` — ostatnia
 * czekająca zmiana, tak jak leży w kolejce. null, gdy nie czeka nic.
 */
export function czekajacaWersja(userId, idTransakcji, queue = getQueue()) {
  const ostatnia = queue.findLast(op => belongsTo(op, userId) && kluczTransakcji(op) === idTransakcji);
  if (!ostatnia) return null;
  return ostatnia.action === 'deleteTransakcja' ? { usuwana: true } : { wersja: ostatnia.payload.transakcja };
}

/**
 * Transakcja (z listy albo z serwera) razem ze wszystkimi czekającymi zmianami:
 * tak będzie wyglądać, gdy się wyślą. Wpis kolejki pamięta pozostałe pola
 * z chwili edycji, a od tamtej pory mógł je zmienić ktoś inny (#255).
 */
export function zCzekajacymi(userId, transakcja) {
  return getQueue()
    .filter(op => belongsTo(op, userId) && kluczTransakcji(op) === transakcja.id && op.payload.transakcja)
    .reduce((stan, op) => poZapisie(stan, op.payload.transakcja), transakcja);
}

function usunZalatwione(ids) {
  try {
    saveQueue(getQueue().filter(op => !ids.includes(op.id)));
  } catch {
    ids.forEach(id => wyslane.add(id));
  }
}

function popraw(id, pola) {
  try {
    saveQueue(getQueue().map(op => (op.id === id ? { ...op, ...pola } : op)));
  } catch {
    poprawki.set(id, { ...poprawki.get(id), ...pola });
  }
}

// Jedna wysyłka naraz, także między kartami (Web Locks). Blokada przeglądarki
// znika razem z kartą, więc zamknięta w trakcie nie zatrzyma pozostałych.
export const ZAJETA = Symbol('kolejka zajęta');
let wToku = false;
async function zBlokada(fn) {
  if (wToku) return ZAJETA;
  wToku = true;
  try {
    let maBlokade = false;
    try {
      if (navigator.locks) {
        return await navigator.locks.request(QUEUE_KEY, { ifAvailable: true }, (blokada) => {
          maBlokade = true; // odpowiedź jest, nawet jeśli brzmi „zajęta”
          return blokada ? fn() : ZAJETA;
        });
      }
    } catch (err) {
      if (maBlokade) throw err;
      // Przeglądarka odmawia blokad (np. SecurityError): zmiany i tak mają wyjść.
    }
    return await zDzierzawa(fn);
  } finally {
    wToku = false;
  }
}

// Zastępstwo bez Web Locks (#250): wpis w localStorage z terminem. Dwie karty
// wysyłające naraz odwracały kolejność edycji i starsza nadpisywała nowszą.
// Termin, odnawiany przed każdą operacją, zwalnia kolejkę po zamkniętej karcie.
const DZIERZAWA_KEY = `${QUEUE_KEY}_wysyla`;
// Dłużej niż jedna operacja: profil, zapis i powtórka po wymianie tokenu, każde z własnym limitem czasu.
const DZIERZAWA_MS = 120_000;
// Tyle wpis innej karty może iść do tej. 50 ms na wolnym telefonie nie wystarczało.
const ROZSTRZYGNIECIE_MS = 400;
let dzierzawa = null; // id, pod którym ta karta trzyma kolejkę

function czytajDzierzawe() {
  try {
    const wpis = JSON.parse(localStorage.getItem(DZIERZAWA_KEY));
    // Termin dalszy niż najdłuższy możliwy: cofnięto zegar, więc nic nie znaczy.
    const zostalo = wpis?.do - Date.now();
    return zostalo > 0 && zostalo <= DZIERZAWA_MS ? wpis.id : null;
  } catch {
    return null;
  }
}

/** false, gdy kolejkę przejęła inna karta, bo ta zasnęła dłużej niż termin. */
function odnowDzierzawe() {
  if (!dzierzawa) return true;
  const czyja = czytajDzierzawe();
  if (czyja && czyja !== dzierzawa) return false;
  try {
    localStorage.setItem(DZIERZAWA_KEY, JSON.stringify({ id: dzierzawa, do: Date.now() + DZIERZAWA_MS }));
  } catch {
    // pełna pamięć: wysyłka ważniejsza niż zabezpieczenie przed drugą kartą
  }
  return true;
}

async function zDzierzawa(fn) {
  if (czytajDzierzawe()) return ZAJETA;
  const id = nowyId(); // bez crypto.randomUUID: nie ma go tam, gdzie nie ma Web Locks
  dzierzawa = id;
  try {
    odnowDzierzawe();
    // Powrót sieci budzi wszystkie karty naraz; zostaje ta, która wpisała się ostatnia.
    await new Promise(r => setTimeout(r, ROZSTRZYGNIECIE_MS));
    const teraz = czytajDzierzawe();
    if (teraz && teraz !== id) return ZAJETA;
    return await fn();
  } finally {
    dzierzawa = null;
    if (czytajDzierzawe() === id) localStorage.removeItem(DZIERZAWA_KEY);
  }
}

/**
 * Usuwa zmianę na życzenie użytkownika. Dodanie zabiera ze sobą późniejsze
 * zmiany tej samej transakcji: bez niej nie mają czego zmieniać. Zwraca usunięte
 * operacje albo ZAJETA, gdy trwa wysyłka (zmiana mogłaby właśnie docierać).
 */
export function usunZmiane(operationId, userId) {
  return zBlokada(async () => {
    const queue = getQueue();
    const cel = queue.find(op => op.id === operationId && belongsTo(op, userId));
    if (!cel) return [];
    const taSama = queue.filter(op => belongsTo(op, userId) && kluczTransakcji(op) === kluczTransakcji(cel));
    const usuwane = cel.action === 'addTransakcja' ? taSama : [cel];
    // Następne zmiany pamiętają transakcję razem z usuwaną: liczymy je od nowa.
    const poprawione = new Map();
    if (cel.przed) {
      let stan = cel.przed;
      for (const op of taSama.slice(taSama.indexOf(cel) + 1)) {
        const { transakcja } = op.payload;
        const nowa = transakcja && przenies(transakcja, stan);
        poprawione.set(op, { ...op, przed: stan, ...(nowa ? { payload: { ...op.payload, transakcja: nowa } } : {}) });
        if (nowa) stan = poZapisie(stan, nowa);
      }
    }
    saveQueue(queue.filter(op => !usuwane.includes(op)).map(op => poprawione.get(op) ?? op));
    return usuwane;
  });
}

/**
 * Czy czeka coś innego niż `podstawa` — wersja, z którą otwarto formularz. Wtedy
 * zmieniła ją inna karta i zapis formularza cofnąłby tamtą zmianę. Gdy nie czeka
 * nic, wysłała się sama podstawa. `zapis` to kolejka z chwili zdarzenia `storage`:
 * zanim je obsłużymy, tamta zmiana mogła się już wysłać i w localStorage jej nie ma.
 */
export function zmienionoObok(userId, idTransakcji, podstawa, zapis) {
  let queue;
  try {
    queue = zapis === undefined ? getQueue() : JSON.parse(zapis) ?? [];
  } catch {
    return false;
  }
  const czeka = czekajacaWersja(userId, idTransakcji, queue);
  if (!czeka) return false;
  return Boolean(czeka.usuwana) || JSON.stringify(czeka.wersja) !== JSON.stringify(podstawa);
}

/**
 * Edycja transakcji, która może mieć czekające zmiany (#249). `podstawa` to
 * czekająca wersja, z którą otwarto formularz (null = żadna). Zwraca:
 *  'brak'       — nic nie czeka (np. wysłało się w trakcie edycji), nic nie zapisano;
 *  'usuwana'    — czeka usunięcie, nic nie zapisano;
 *  'inna'       — inna karta zmieniła czekającą wersję, więc zapis cofnąłby tamtą
 *                 zmianę; nic nie zapisano;
 *  'zapisana'   — zastąpiła ostatnią czekającą edycję (zapisze też jej pola)
 *                 albo stanęła za nią, gdy trwa wysyłka lub czeka dodanie. Dodania
 *                 nie podmieniamy: mogło już dotrzeć, a wtedy ponowione znaczy
 *                 „już zapisane" i nowa treść by przepadła.
 */
export async function zapiszEdycje({ userId, id, transakcja, podstawa, przed }) {
  const zapisz = (wolnoZastapic) => {
    const czeka = czekajacaWersja(userId, id);
    if (!czeka) return 'brak';
    if (czeka.usuwana) return 'usuwana';
    if (zmienionoObok(userId, id, podstawa)) return 'inna';
    const queue = getQueue();
    const ostatnia = queue.findLast(op => belongsTo(op, userId) && kluczTransakcji(op) === id);
    if (!wolnoZastapic || ostatnia.action !== 'updateTransakcja') {
      addToQueue({
        action: 'updateTransakcja', userId,
        payload: { action: 'updateTransakcja', id, transakcja },
        przed: zCzekajacymi(userId, { ...tresc(czeka.wersja), ...przed, id }),
      });
      return 'zapisana';
    }
    // Nowa treść: przyczyna i próby poprzedniej już jej nie dotyczą.
    const { blad: _blad, attempts: _attempts, ...reszta } = ostatnia;
    const nowa = { ...reszta, userId, payload: { ...ostatnia.payload, transakcja: polacz(ostatnia.payload.transakcja, transakcja) } };
    saveQueue(queue.map(op => (op === ostatnia ? nowa : op)));
    return 'zapisana';
  };
  const wynik = await zBlokada(async () => zapisz(true));
  return wynik === ZAJETA ? zapisz(false) : wynik;
}

/**
 * Edycja odrzucona, bo transakcji już nie ma, a za nią czeka jej usunięcie: cel
 * jest osiągnięty, więc edycja go nie wstrzymuje i znika razem z nim (#253).
 * `grupa` to zmiany jednej transakcji, po kolei.
 */
const ustepujeUsunieciu = (op, grupa) => op.action === 'updateTransakcja' && op.blad === 'usunieta'
  && grupa.slice(grupa.findIndex(o => o.id === op.id) + 1).some(o => o.action === 'deleteTransakcja');

/** Grupa stoi na zmianie, którą odrzucił serwer; decyduje użytkownik. */
function czyWstrzymana(grupa) {
  const pierwsza = grupa.find(op => !ustepujeUsunieciu(op, grupa));
  return Boolean(pierwsza) && czyOdrzucona(pierwsza);
}

// Zmiany pogrupowane po transakcji: w grupie idą po kolei, a błąd zatrzymuje
// tylko ją. Najpierw te, które najrzadziej zawodziły, żeby jedna wadliwa nie
// zabierała miejsca pozostałym, gdy wysyłka kończy się wcześniej.
function grupyDoWyslania(userId, wszystkie) {
  const grupy = new Map();
  for (const op of getQueuedOperations(userId)) {
    const klucz = kluczTransakcji(op);
    if (!grupy.has(klucz)) grupy.set(klucz, []);
    grupy.get(klucz).push(op);
  }
  return [...grupy.values()]
    .filter(grupa => wszystkie || !czyWstrzymana(grupa))
    .sort(([a], [b]) => (a.attempts || 0) - (b.attempts || 0));
}

/** Czy jest co wysyłać. Bez `wszystkie` odrzucone (i czekające za nimi) się nie liczą. */
export const saDoWyslania = (userId, { wszystkie = false } = {}) =>
  grupyDoWyslania(userId, wszystkie).length > 0;

// Tyle awarii serwera (także milczenia ponad limit czasu) pod rząd kończy wysyłkę — reszta spróbuje następnym razem.
const LIMIT_BLEDOW_SERWERA = 3;

/**
 * Wysyła po kolei operacje użytkownika. Udane znikają z kolejki od razu, po
 * jednej. Nieudane zostają z przyczyną (`blad`): kolejka nigdy nie usuwa zmiany,
 * która nie dotarła (#240). Odrzucone przez serwer próbuje ponownie tylko
 * z `wszystkie` („Wyślij ponownie"). Wyjątek: ustepujeUsunieciu().
 *
 * `przerwij()` sprawdzane jest przed każdą operacją: po wylogowaniu household_id
 * wyznaczałoby już inne konto, więc pozostałych nie wysyłamy (#200).
 *
 * Zwraca { succeeded, failed, ponowic, zajeta }; `ponowic` = coś zawiodło
 * przejściowo i trzeba odczekać, `zajeta` = wysyła inna karta.
 */
export async function processQueue(userId, { przerwij = () => false, wszystkie = false, poKazdej } = {}) {
  const wynik = { succeeded: 0, failed: 0, ponowic: false, zajeta: false };

  const wyslijGrupe = async (grupa) => {
    const ustepujace = []; // edycje, które znikną po udanym usunięciu
    for (const { id } of grupa) {
      if (przerwij()) return 'koniec';
      // Świeży odczyt: wpis mógł w międzyczasie zniknąć (wylogowanie, inna karta).
      let op = getQueue().find(o => o.id === id);
      if (!op) continue;
      if (!odnowDzierzawe()) {
        wynik.ponowic = true;
        return 'koniec';
      }
      // Stare dodanie bez id: nadane przed wysłaniem, żeby ponowienie po
      // zgubionej odpowiedzi nie dodało transakcji drugi raz.
      if (op.action === 'addTransakcja' && op.payload.transakcja && !op.payload.transakcja.id) {
        const payload = { ...op.payload, transakcja: { ...op.payload.transakcja, id: crypto.randomUUID() } };
        popraw(id, { payload });
        op = { ...op, payload };
      }
      try {
        await processOfflineOperation(op, op.userId || userId);
        usunZalatwione(op.action === 'deleteTransakcja' ? [...ustepujace, id] : [id]);
        wynik.succeeded++;
        poKazdej?.();
      } catch (err) {
        // Nie było w czyim imieniu wysłać — o samej zmianie nic to nie mówi.
        if (czyNieWyszlo(err)) {
          wynik.ponowic = true;
          return 'koniec';
        }
        const blad = przyczynaBledu(err);
        logger.error('OfflineQueue', `${op.action}: ${blad}`, err);
        // 401 nie jest winą zmiany, więc nie liczy się jako próba (#222).
        popraw(id, blad === 'sesja' ? { blad } : { blad, attempts: (op.attempts || 0) + 1 });
        poKazdej?.();
        if (ustepujeUsunieciu({ ...op, blad }, grupa)) {
          ustepujace.push(id);
          continue;
        }
        if (blad !== 'sesja') wynik.failed++;
        if (czyOdrzucona({ blad })) return 'odrzucona';
        wynik.ponowic = true;
        return blad === 'serwer' || blad === 'czas' ? 'serwer' : 'koniec';
      }
    }
    return 'ok';
  };

  const wysylka = await zBlokada(async () => {
    let bledySerwera = 0;
    for (const grupa of grupyDoWyslania(userId, wszystkie)) {
      const stan = await wyslijGrupe(grupa);
      bledySerwera = stan === 'serwer' ? bledySerwera + 1 : 0;
      if (stan === 'koniec' || bledySerwera === LIMIT_BLEDOW_SERWERA) break;
    }
  });
  return { ...wynik, zajeta: wysylka === ZAJETA };
}
