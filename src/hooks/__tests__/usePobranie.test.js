import { it, expect } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePobranie } from '../usePobranie';

it('spóźniona odpowiedź nie pokazuje innego okresu niż wybrany', async () => {
  const oddaj = {};
  const pobierz = (rok) => () => new Promise((ok) => { oddaj[rok] = () => ok(`dane ${rok}`); });
  const { result, rerender } = renderHook(({ rok }) => usePobranie(rok, pobierz(rok)), { initialProps: { rok: 2025 } });
  rerender({ rok: 2026 });
  await act(async () => oddaj[2026]());
  await act(async () => oddaj[2025]());
  expect(result.current.dane).toBe('dane 2026');
  rerender({ rok: 2025 });
  expect(result.current.dane).toBeUndefined();
});
