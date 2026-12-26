import { afterEach, it, expect, vi } from 'vitest';
import { otworzWpisModala } from '../historiaModali';

afterEach(() => { vi.restoreAllMocks(); });

// Cofnięcia podajemy ręcznie: przeglądarka po dwóch history.back() daje dwa
// popstate, a jsdom skleja je w jedno.
const popstate = () => window.dispatchEvent(new PopStateEvent('popstate'));

it('dwa okna zamknięte naraz: „wstecz" w następnym oknie działa', () => {
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
  const zamknijDol = otworzWpisModala(() => {});
  const zamknijGore = otworzWpisModala(() => {});
  zamknijGore();
  zamknijDol();
  expect(back).toHaveBeenCalledTimes(2);
  popstate();
  popstate();

  const zamknij = vi.fn();
  const posprzataj = otworzWpisModala(zamknij);
  popstate();
  expect(zamknij).toHaveBeenCalledTimes(1);
  posprzataj();
});
