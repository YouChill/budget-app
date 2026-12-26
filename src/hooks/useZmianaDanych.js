import { useEffect, useRef } from 'react';
import { poZmianie } from '../lib/zmianyDanych';

/** Woła najnowsze `fn(tabele)` po ogłoszeniu zmian w `tabele`; `null` = nie nasłuchuj. */
export function useZmianaDanych(tabele, fn) {
  const fnRef = useRef(fn);
  useEffect(() => { fnRef.current = fn; });
  const klucz = tabele?.join(',');
  useEffect(() => {
    if (!klucz) return;
    return poZmianie(klucz.split(','), (zmienione) => fnRef.current(zmienione));
  }, [klucz]);
}
