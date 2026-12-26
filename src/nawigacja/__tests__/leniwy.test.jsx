import { Suspense } from 'react';
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../lib/przeladowanie', async (oryginal) => ({
  ...await oryginal(), przeladujStrone: vi.fn(), przeladujMimoZmian: vi.fn(),
}));
vi.mock('../../lib/siec', () => ({ jestSiec: vi.fn() }));

import { leniwy } from '../leniwy';
import { jestSiec } from '../../lib/siec';
import { zglosNiezapisane } from '../../lib/niezapisane';
import { przeladujMimoZmian, przeladujStrone } from '../../lib/przeladowanie';

const brakPliku = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
const jest = async () => ({ default: ({ rok }) => <p>Widok {rok}</p> });
// Każde wywołanie to nowe otwarcie strony: lazy pamięta wynik.
const otworz = (wczytaj, nazwa = 'Rok') => {
  const Widok = leniwy(nazwa, wczytaj);
  return render(<Suspense fallback="Ładowanie"><Widok rok={2026} /></Suspense>);
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  jestSiec.mockResolvedValue(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('wczytany widok dostaje propsy', async () => {
  otworz(jest);
  expect(await screen.findByText('Widok 2026')).toBeInTheDocument();
});

it('brak pliku: jedno przeładowanie, potem ekran z „Odśwież”, nigdy pętla', async () => {
  const { unmount } = otworz(brakPliku);
  await waitFor(() => expect(przeladujStrone).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Ładowanie')).toBeInTheDocument();
  unmount();
  otworz(brakPliku);
  expect(await screen.findByText('Nie udało się wczytać tego widoku')).toBeInTheDocument();
  expect(przeladujStrone).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: 'Odśwież' }));
  expect(przeladujStrone).toHaveBeenCalledTimes(2);
});

it('po udanym wczytaniu następne wdrożenie znów ma swoją próbę', async () => {
  otworz(brakPliku);
  await waitFor(() => expect(przeladujStrone).toHaveBeenCalledTimes(1));
  otworz(jest);
  await screen.findByText('Widok 2026');
  otworz(brakPliku);
  await waitFor(() => expect(przeladujStrone).toHaveBeenCalledTimes(2));
});

it('bez sieci: komunikat, bez przeładowania, także po „Spróbuj ponownie”', async () => {
  jestSiec.mockResolvedValue(false);
  otworz(brakPliku);
  expect(await screen.findByText('Brak połączenia z internetem')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
  expect(await screen.findByRole('button', { name: 'Spróbuj ponownie' })).toBeEnabled();
  expect(przeladujStrone).not.toHaveBeenCalled();
  jestSiec.mockResolvedValue(true);
  await userEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
  await waitFor(() => expect(przeladujStrone).toHaveBeenCalledTimes(1));
});

it('coś niezapisanego: bez automatycznego przeładowania, a „Odśwież” pyta', async () => {
  const zapisano = zglosNiezapisane();
  otworz(brakPliku);
  await userEvent.click(await screen.findByRole('button', { name: 'Odśwież' }));
  const okno = await screen.findByRole('dialog', { name: 'Odświeżyć mimo niezapisanych zmian?' });
  await userEvent.click(screen.getByRole('button', { name: 'Zostań' }));
  expect(okno).not.toBeInTheDocument();
  expect(przeladujStrone).not.toHaveBeenCalled();
  expect(przeladujMimoZmian).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Odśwież' }));
  await userEvent.click((await screen.findAllByRole('button', { name: 'Odśwież' })).at(-1));
  await waitFor(() => expect(przeladujMimoZmian).toHaveBeenCalledTimes(1));
  zapisano();
});

it('coś zaczęte w trakcie sprawdzania sieci też wstrzymuje przeładowanie', async () => {
  let odpowiedz;
  jestSiec.mockReturnValue(new Promise(r => { odpowiedz = r; }));
  otworz(brakPliku);
  await waitFor(() => expect(jestSiec).toHaveBeenCalled());
  const zapisano = zglosNiezapisane();
  odpowiedz(true);
  expect(await screen.findByText('Nie udało się wczytać tego widoku')).toBeInTheDocument();
  expect(przeladujStrone).not.toHaveBeenCalled();
  zapisano();
});

it('wszystkie widoki aplikacji wczytuje leniwy()', () => {
  const kod = readFileSync('src/Aplikacja.jsx', 'utf8');
  expect(kod.match(/import\('/g).length).toBe(kod.match(/leniwy\('\w+', \(\) => import\('/g).length);
});
