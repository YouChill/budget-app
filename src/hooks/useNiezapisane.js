import { useLayoutEffect } from 'react';
import { zglosNiezapisane } from '../lib/niezapisane';

/**
 * Dopóki `warunek`, aplikacja nie przejdzie sama na nową wersję (#196). Filtr nie jest
 * czymś do zapisania, więc „Odśwież" o niego nie pyta (#263).
 */
export function useNiezapisane(warunek, { filtr = false } = {}) {
  const jest = Boolean(warunek);
  useLayoutEffect(() => (jest ? zglosNiezapisane({ filtr }) : undefined), [jest, filtr]);
}
