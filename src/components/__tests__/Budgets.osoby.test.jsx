import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const limit = (osoba) => ({ kategoria: 'Jedzenie', osoba, limit: 100, zakres: 'monthly', miesiac: 12, rok: 2026, notatki: '' });
vi.mock('../../hooks/useBudzetyRoku', () => ({ useBudzetyRoku: () => ({ budzety: [limit('Osoba A'), limit('')], isLoading: false, blad: false, refresh: vi.fn() }) }));
vi.mock('../../services/api', () => ({}));

import Budgets from '../Budgets';
import { ToastProvider } from '../../contexts/ToastContext';

it('przyciski i pytanie o usunięcie mówią, czyj to limit', async () => {
  render(<ToastProvider><Budgets kategorie={{ Wydatek: { Jedzenie: [] } }} osoby={['Osoba A']} month={12} year={2026} /></ToastProvider>);
  expect(screen.getByRole('button', { name: 'Edytuj budżet Jedzenie (Wszyscy) — Grudzień' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Usuń budżet Jedzenie (Osoba A) — Grudzień' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('budżet miesięczny dla "Jedzenie" (Osoba A)?');
});
