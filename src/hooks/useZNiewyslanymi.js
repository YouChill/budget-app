import { useMemo, useState } from 'react';
import { nanies } from '../lib/niewyslane';

/**
 * Lista okresu razem z niewysłanymi zmianami (#243). `zmiany` z usePendingOperations:
 * `operacje` czekają, a `wyslane` już dotarły, ale lista pobrana przed wysłaniem
 * jeszcze ich nie ma. Bez nich wpis znikałby na chwilę z listy i sum.
 *
 * `zSerwera`: wiersze tak, jak stoją w bazie; `lista`: do pokazania.
 */
export function useZNiewyslanymi(dane, { operacje, wyslane }, { month, year }) {
  // Ile zmian było wysłanych, gdy ta lista przyszła: te już zawiera.
  const [zawiera] = useState(() => new WeakMap());
  const zSerwera = useMemo(() => {
    if (!dane) return dane;
    if (!zawiera.has(dane)) zawiera.set(dane, wyslane.length);
    return nanies(dane, wyslane.slice(zawiera.get(dane)), { month, year }, { oznacz: false });
  }, [dane, wyslane, zawiera, month, year]);
  const lista = useMemo(
    () => zSerwera && nanies(zSerwera, operacje, { month, year }, { oznacz: true }),
    [zSerwera, operacje, month, year],
  );
  return { zSerwera, lista };
}
