import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ustawBezTokenu } from '../odswiezanieTokenu';
import { kiedyPytano, pobranaOd } from '../chwilaPytania';
import { wczytaj, wersjaDanych, zapisz } from '../pamiecRoku';

const MIN = 60_000;
beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it('rok jest pamiętany przez 30 min (#245)', () => {
  zapisz('u1', 2026, [{ id: 't' }], wersjaDanych());
  vi.advanceTimersByTime(30 * MIN - 1);
  expect(wczytaj('u1', 2026)).toEqual([{ id: 't' }]);
  vi.advanceTimersByTime(1);
  expect(wczytaj('u1', 2026)).toBeNull();
});

it('bez sieci pokazuje też starszy (#238)', () => {
  zapisz('u1', 2026, [{ id: 't' }], wersjaDanych());
  vi.advanceTimersByTime(31 * MIN);
  const siec = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  expect(wczytaj('u1', 2026)).toEqual([{ id: 't' }]);
  siec.mockRestore();
});

it('tak samo przy sieci, ale bez tokenu (#258)', () => {
  zapisz('u1', 2026, [{ id: 't' }], wersjaDanych());
  vi.advanceTimersByTime(31 * MIN);
  ustawBezTokenu(true);
  expect(wczytaj('u1', 2026)).toEqual([{ id: 't' }]);
  ustawBezTokenu(false);
  expect(wczytaj('u1', 2026)).toBeNull();
});

it('wpis bez daty zapisu się nie liczy', () => {
  zapisz('u1', 2026, [], wersjaDanych());
  sessionStorage.removeItem('yearly_transakcje_u1_2026_ts');
  expect(wczytaj('u1', 2026)).toBeNull();
});

it('pamięta chwilę pytania, nie zapisu (#243)', () => {
  const od = Date.now();
  vi.advanceTimersByTime(800);
  zapisz('u1', 2026, pobranaOd([{ id: 't' }], od), wersjaDanych());
  vi.advanceTimersByTime(5 * MIN);
  expect(kiedyPytano(wczytaj('u1', 2026))).toBe(od);
});
