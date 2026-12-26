import { fetchZLimitem } from './limitCzasu';

const LIMIT_MS = 5000;

/**
 * Czy serwer odpowiada. `navigator.onLine` mówi tylko o połączeniu z siecią,
 * nie z internetem. Żądania HEAD nie obsługuje service worker, więc odpowiedź
 * (dowolna) musiała przyjść z serwera.
 */
export async function jestSiec() {
  if (!navigator.onLine) return false;
  try {
    await fetchZLimitem('/sw.js', { method: 'HEAD', cache: 'no-store' }, LIMIT_MS);
    return true;
  } catch {
    return false;
  }
}
