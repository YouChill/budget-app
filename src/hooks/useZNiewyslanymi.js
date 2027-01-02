import { useMemo } from 'react';
import { mozeBrakowac, nanies } from '../lib/niewyslane';

/**
 * Lista okresu razem z niewysłanymi zmianami (#243). `zmiany` z usePendingOperations:
 * `operacje` czekają, a `wyslane` już dotarły, ale lista, o którą zapytano wcześniej
 * (chwilaPytania.js), może ich nie mieć. Bez nich wpis znikałby na chwilę z listy i sum.
 *
 * `zSerwera`: wiersze tak, jak stoją w bazie; `lista`: do pokazania.
 */
export function useZNiewyslanymi(dane, { operacje, wyslane }, { month, year }) {
  const zSerwera = useMemo(
    () => dane && nanies(dane, mozeBrakowac(dane, wyslane), { month, year }, { oznacz: false }),
    [dane, wyslane, month, year],
  );
  const lista = useMemo(
    () => zSerwera && nanies(zSerwera, operacje, { month, year }, { oznacz: true }),
    [zSerwera, operacje, month, year],
  );
  return { zSerwera, lista };
}
