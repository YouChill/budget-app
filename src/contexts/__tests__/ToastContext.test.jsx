import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from '../ToastContext';

let addToast;
function Sonda({ onToast }) {
  const toast = useToast();
  onToast(toast.addToast);
  return null;
}
const pokaz = () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return render(<ToastProvider><Sonda onToast={(fn) => { addToast = fn; }} /></ToastProvider>);
};
afterEach(() => vi.useRealTimers());

it('powiadomienie znika po 3 s, błąd po 8 s', () => {
  pokaz();
  act(() => { addToast('zapisano'); addToast('awaria', 'error'); });
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.queryByText('zapisano')).not.toBeInTheDocument();
  expect(screen.getByText('awaria')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.queryByText('awaria')).not.toBeInTheDocument();
});

it('odmontowanie kasuje odliczania', () => {
  const { unmount } = pokaz();
  const przed = vi.getTimerCount();
  act(() => { addToast('zapisano'); addToast('awaria', 'error'); });
  expect(vi.getTimerCount()).toBeGreaterThanOrEqual(przed + 2);
  unmount();
  expect(vi.getTimerCount()).toBe(przed);
});
