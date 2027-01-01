import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Stałe podkategorie gazu, wody i ścieków (#300).
vi.mock('../../services/api', () => ({ deleteKategoria: vi.fn(), addKategoria: vi.fn() }));
import * as api from '../../services/api';
import CategoriesTab from '../settings/CategoriesTab';
import { DEFAULT_KATEGORIE } from '../../data/defaultKategorie';
import { czyStala } from '../../data/stalePodkategorie';

const showError = vi.fn();
const otworz = () => render(<CategoriesTab kategorie={{ Wydatek: { Mieszkanie: ['Gaz', 'Woda', 'Ścieki', 'Prąd'], Transport: ['Gaz'] }, Przychód: {} }}
  transakcje={[]} onKategorieChange={vi.fn()} setIsProcessing={vi.fn()} showError={showError} showSuccess={vi.fn()} confirm={({ onConfirm }) => onConfirm()} />);
beforeEach(() => vi.clearAllMocks());

it('stałych podkategorii ani ich kategorii nie proponuje usunąć, pozostałe tak', async () => {
  otworz();
  await userEvent.click(screen.getByRole('button', { name: /^Mieszkanie/ }));
  await userEvent.click(screen.getByRole('button', { name: /^Transport/ }));
  expect(screen.getAllByRole('button', { name: /^Usuń/ }).map(b => b.getAttribute('aria-label')))
    .toEqual(['Usuń podkategorię Prąd', 'Usuń kategorię Transport', 'Usuń podkategorię Gaz']);
  expect(screen.getAllByText('stała')).toHaveLength(4);
});

it('odmowa bazy jest nazwana, a nie opisana jako brak połączenia', async () => {
  api.deleteKategoria.mockRejectedValue(Object.assign(new Error('x'), { code: '23001' }));
  otworz();
  await userEvent.click(screen.getByRole('button', { name: 'Usuń kategorię Transport' }));
  await waitFor(() => expect(showError).toHaveBeenCalledWith(expect.stringMatching(/nie da się usunąć, korzysta z niej moduł/)));
});

it('domyślny zestaw ma wszystkie stałe podkategorie', () => {
  expect(DEFAULT_KATEGORIE.filter(k => czyStala(k.typ, k.kategoria, k.podkategoria)).map(k => k.podkategoria)).toEqual(['Gaz', 'Woda', 'Ścieki']);
});
