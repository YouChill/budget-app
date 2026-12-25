import { processOfflineOperation } from './api';
import { logger } from '../utils/logger';

const QUEUE_KEY = 'budget_offline_queue';
const VALID_ACTIONS = ['addTransakcja', 'updateTransakcja', 'deleteTransakcja'];

function getQueue() {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY)) || [];
  } catch {
    return [];
  }
}

function saveQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    if (err?.name === 'QuotaExceededError' || err?.code === 22) {
      logger.error('OfflineQueue', 'localStorage pełne — nie można zapisać kolejki offline', err);
    }
    throw err;
  }
}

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
    id: `offline_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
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

export function clearQueue() {
  localStorage.removeItem(QUEUE_KEY);
}

/** Usuwa niewysłane operacje użytkownika (wylogowanie); wpisy innych kont zostają. */
export function usunOperacjeUzytkownika(userId) {
  const reszta = getQueue().filter(op => !belongsTo(op, userId));
  if (reszta.length > 0) saveQueue(reszta);
  else clearQueue();
}

export function removeFromQueue(operationId) {
  const queue = getQueue().filter(op => op.id !== operationId);
  saveQueue(queue);
  return queue;
}

// Maksymalna liczba prób synchronizacji jednej operacji. Po jej przekroczeniu
// operacja jest porzucana, aby trwale błędny wpis nie blokował kolejki w
// nieskończoność.
const MAX_ATTEMPTS = 3;

/**
 * Process all queued operations of `userId` sequentially via Supabase API.
 *
 * Operacje zakończone sukcesem są usuwane z kolejki. Operacje, które się nie
 * powiodły (np. chwilowy błąd sieci), pozostają w kolejce z inkrementowanym
 * licznikiem prób i zostaną ponowione przy następnej synchronizacji — dzięki
 * temu nie tracimy danych użytkownika po nieudanym flushu. Dopiero po
 * MAX_ATTEMPTS nieudanych prób wpis jest porzucany.
 *
 * `przerwij()` sprawdzane jest przed każdą operacją: po wylogowaniu household_id
 * wyznaczałoby już inne konto, więc pozostałych nie wysyłamy (#200).
 *
 * Returns { succeeded: number, failed: number, dropped: number, errors: string[] }
 */
export async function processQueue(userId, { przerwij = () => false } = {}) {
  const queue = getQueue();
  if (queue.length === 0) return { succeeded: 0, failed: 0, dropped: 0, errors: [] };

  let succeeded = 0;
  let failed = 0;
  let dropped = 0;
  const errors = [];
  const wyslane = new Set(); // udane i porzucone — do usunięcia z kolejki
  const proby = new Map();

  for (const op of queue) {
    // Operacje innego konta zostają nietknięte — household_id wyznaczany jest
    // z zalogowanego użytkownika, więc wysłanie ich teraz zapisałoby cudze
    // transakcje do bieżącego gospodarstwa.
    if (!belongsTo(op, userId)) continue;
    if (przerwij()) break;
    try {
      await processOfflineOperation(op, op.userId || userId);
      succeeded++;
      wyslane.add(op.id);
    } catch (err) {
      // Autor nie jest zalogowany (wylogowanie, inne konto, wygasła sesja): to
      // nie wina operacji, więc czeka na jego powrót bez zużytej próby.
      if (err.brakSesji) break;
      failed++;
      errors.push(err.message || `Operacja ${op.action} nie powiodla sie`);
      const attempts = (op.attempts || 0) + 1;
      if (attempts < MAX_ATTEMPTS) {
        proby.set(op.id, attempts);
      } else {
        wyslane.add(op.id);
        dropped++;
      }
    }
  }

  // Zmieniamy bieżącą kolejkę, nie tę sprzed wysyłki: w trakcie mogły dojść nowe
  // operacje (połączenie znów zerwane) albo wylogowanie mogło usunąć swoje.
  // Jeśli zapis się nie uda (np. quota), w ostateczności wyczyść, by nie
  // zablokować aplikacji.
  const remaining = getQueue()
    .filter(op => !wyslane.has(op.id))
    .map(op => (proby.has(op.id) ? { ...op, attempts: proby.get(op.id) } : op));

  try {
    if (remaining.length > 0) saveQueue(remaining);
    else clearQueue();
  } catch {
    clearQueue();
  }

  return { succeeded, failed, dropped, errors };
}
