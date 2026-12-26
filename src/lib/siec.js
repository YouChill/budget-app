import { fetchZLimitem } from './limitCzasu';

const LIMIT_MS = 5000;

/**
 * Czy serwer odpowiada. `navigator.onLine` mówi tylko o połączeniu z siecią,
 * nie z internetem. Żądania HEAD nie obsługuje service worker, więc odpowiedź
 * musiała przyjść z serwera. Błąd 5xx to serwer, który nie działa.
 */
export async function jestSiec() {
  if (!navigator.onLine) return false;
  try {
    const { status } = await fetchZLimitem('/sw.js', { method: 'HEAD', cache: 'no-store' }, LIMIT_MS);
    return status < 500;
  } catch {
    return false;
  }
}
