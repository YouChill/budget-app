import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { jestSiec } from '../siec';

let polaczona;
beforeEach(() => {
  polaczona = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => polaczona);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([[200, true], [404, true], [503, false]])('odpowiedź %i → %s', async (status, wynik) => {
  fetch.mockResolvedValue(new Response(null, { status }));
  expect(await jestSiec()).toBe(wynik);
  expect(fetch).toHaveBeenCalledWith('/sw.js', expect.objectContaining({ method: 'HEAD', cache: 'no-store' }));
});

it('połączenie jest, ale serwer nie odpowiada', async () => {
  fetch.mockRejectedValue(new TypeError('Failed to fetch'));
  expect(await jestSiec()).toBe(false);
});

it('serwer milczy: po 5 s uznajemy, że go nie ma', async () => {
  vi.useFakeTimers();
  fetch.mockReturnValue(new Promise(() => {}));
  const wynik = jestSiec();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await wynik).toBe(false);
});

it('bez połączenia nie wysyła żądania', async () => {
  polaczona = false;
  expect(await jestSiec()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
