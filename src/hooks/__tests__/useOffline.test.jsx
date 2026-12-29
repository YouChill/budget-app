import { useLayoutEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useOffline } from '../useOffline';

afterEach(() => vi.restoreAllMocks());

const siec = (jest) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(jest);
  window.dispatchEvent(new Event(jest ? 'online' : 'offline'));
};
const Stan = () => <p>{useOffline().isOffline ? 'bez sieci' : 'sieć'}</p>;

it('utrata i powrót sieci', () => {
  render(<Stan />);
  expect(screen.getByText('sieć')).toBeInTheDocument();
  act(() => siec(false));
  expect(screen.getByText('bez sieci')).toBeInTheDocument();
  act(() => siec(true));
  expect(screen.getByText('sieć')).toBeInTheDocument();
});

it('sieć znika po narysowaniu, zanim zacznie się nasłuch: zdarzenie nie przepada', () => {
  const Zanik = () => {
    useLayoutEffect(() => siec(false), []);
    return null;
  };
  render(<><Stan /><Zanik /></>);
  expect(screen.getByText('bez sieci')).toBeInTheDocument();
});
