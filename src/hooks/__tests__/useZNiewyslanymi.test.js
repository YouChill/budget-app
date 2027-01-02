import { expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { pobranaOd } from '../../lib/chwilaPytania';
import { useZNiewyslanymi } from '../useZNiewyslanymi';

vi.mock('../../services/api', () => ({}));

const A = { id: 'a', data: '2026-12-02', typ: 'Wydatek', kwota: 10 };
const dodanie = (id) => ({ id: `op-${id}`, action: 'addTransakcja', payload: { transakcja: { ...A, id } } });
const GRUDZIEN = { month: 12, year: 2026 };
const uruchom = (dane, operacje, wyslane) => renderHook((p) => useZNiewyslanymi(p.dane, p, GRUDZIEN), { initialProps: { dane, operacje, wyslane } });
const ids = ({ result }) => result.current.lista.map(t => [t.id, t.niewyslana]);

it('wysłana zmiana zostaje na liście, o którą zapytano przed jej dotarciem, nawet gdy odpowiedź przyszła później', () => {
  const przed = pobranaOd([A], 100);
  const h = uruchom(przed, [dodanie('n')], []);
  expect(ids(h)).toEqual([['a', undefined], ['n', 'dodanie']]);
  expect(h.result.current.zSerwera).toEqual([A]);

  const wyslane = [{ op: dodanie('n'), czas: 200 }];
  h.rerender({ dane: przed, operacje: [], wyslane });
  expect(ids(h)).toEqual([['a', undefined], ['n', undefined]]);
  expect(h.result.current.zSerwera).toHaveLength(2);

  h.rerender({ dane: pobranaOd([A], 150), operacje: [], wyslane }); // pytanie sprzed dotarcia
  expect(ids(h)).toHaveLength(2);
  h.rerender({ dane: pobranaOd([A, { ...A, id: 'n' }], 150), operacje: [], wyslane }); // odczyt już z nią: raz
  expect(ids(h)).toHaveLength(2);
  h.rerender({ dane: pobranaOd([A], 250), operacje: [], wyslane }); // usunięta tymczasem gdzie indziej
  expect(ids(h)).toEqual([['a', undefined]]);
});

it('bez danych nic nie zmyśla', () => {
  expect(uruchom(undefined, [dodanie('n')], []).result.current.lista).toBeUndefined();
});
