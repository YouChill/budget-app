import { useLayoutEffect } from 'react';
import { zglosNiezapisane } from '../lib/niezapisane';

/** Dopóki `warunek`, aplikacja nie przejdzie sama na nową wersję (#196). */
export function useNiezapisane(warunek) {
  const jest = Boolean(warunek);
  useLayoutEffect(() => (jest ? zglosNiezapisane() : undefined), [jest]);
}
