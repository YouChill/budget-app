import { expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useZNiewyslanymi } from '../useZNiewyslanymi';

vi.mock('../../services/api', () => ({}));

const A = { id: 'a', data: '2026-12-02', typ: 'Wydatek', kwota: 10 };
const dodanie = (id) => ({ id: `op-${id}`, action: 'addTransakcja', payload: { transakcja: { ...A, id } } });
const GRUDZIEN = { month: 12, year: 2026 };

it('wysłana zmiana zostaje, dopóki nie przyjdzie nowsza lista; lista innego miesiąca pamięta to osobno', () => {
  const grudzien = [A];
  const listopad = [];
  const { result, rerender } = renderHook(({ dane, operacje, wyslane, okres }) => useZNiewyslanymi(dane, { operacje, wyslane }, okres),
    { initialProps: { dane: grudzien, operacje: [dodanie('n')], wyslane: [], okres: GRUDZIEN } });
  const ids = () => result.current.lista.map(t => [t.id, t.niewyslana]);
  expect(ids()).toEqual([['a', undefined], ['n', 'dodanie']]);
  expect(result.current.zSerwera).toEqual([A]);

  const wyslane = [dodanie('n')];
  rerender({ dane: grudzien, operacje: [], wyslane, okres: GRUDZIEN });
  expect(ids()).toEqual([['a', undefined], ['n', undefined]]);
  expect(result.current.zSerwera).toHaveLength(2);

  rerender({ dane: listopad, operacje: [], wyslane, okres: { month: 11, year: 2026 } });
  expect(ids()).toEqual([]);
  rerender({ dane: grudzien, operacje: [], wyslane, okres: GRUDZIEN });
  expect(ids()).toHaveLength(2);

  rerender({ dane: [A], operacje: [], wyslane, okres: GRUDZIEN }); // usunięta tymczasem gdzie indziej
  expect(ids()).toEqual([['a', undefined]]);
});

it('bez danych nic nie zmyśla', () => {
  const { result } = renderHook(() => useZNiewyslanymi(undefined, { operacje: [dodanie('n')], wyslane: [] }, { year: 2026 }));
  expect(result.current.lista).toBeUndefined();
});
