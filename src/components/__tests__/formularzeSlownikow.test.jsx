import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../services/api', () => ({ getAllBudgetsForYear: vi.fn(), setBudget: vi.fn() }));

import * as api from '../../services/api';
import { ToastProvider } from '../../contexts/ToastContext';
import { oglosZmiany } from '../../lib/zmianyDanych';
import Budgets from '../Budgets';
import SettingsPanel from '../settings/SettingsPanel';

// Zmiana na innym urządzeniu przy wypełnianym formularzu (#188).
beforeEach(() => vi.clearAllMocks());

it('Budżety: lista się odświeża, a wpisane wartości i wybór zostają', async () => {
  const user = userEvent.setup();
  api.getAllBudgetsForYear.mockResolvedValue([]);
  api.setBudget.mockResolvedValue({ success: true });
  const widok = (kategorie, osoby) => (
    <ToastProvider><Budgets kategorie={{ Wydatek: kategorie }} osoby={osoby} month={12} year={2026} /></ToastProvider>
  );
  const { rerender } = render(widok({ Dom: [], Transport: [] }, ['Ala', 'Ola']));
  const kategoria = () => screen.getAllByRole('combobox')[0];
  await user.selectOptions(kategoria(), 'Transport');
  await user.click(screen.getByRole('button', { name: 'Ola' }));
  await user.type(screen.getByPlaceholderText('0'), '300');
  await user.type(screen.getByPlaceholderText(/Święta/), 'notatka');

  api.getAllBudgetsForYear.mockResolvedValue([{ kategoria: 'Dom', limit: 70, miesiac: 12, rok: 2026, osoba: '', zakres: 'monthly', notatki: '' }]);
  await act(async () => { oglosZmiany(['budzety']); });
  rerender(widok({ Dom: [] }, ['Ala']));
  expect(screen.getByRole('button', { name: /Edytuj budżet .*Dom/ })).toBeInTheDocument();
  expect(kategoria()).toHaveValue('Transport');
  await user.click(screen.getByRole('button', { name: 'Zapisz budżet' }));
  expect(api.setBudget).toHaveBeenCalledWith(expect.objectContaining({ kategoria: 'Transport', osoba: 'Ola', limit: 300, notatki: 'notatka' }));
});

it('Ustawienia: wpisywana nazwa i rozwinięta kategoria zostają', async () => {
  const user = userEvent.setup();
  const widok = (kategorie, osoby) => <SettingsPanel kategorie={{ Wydatek: kategorie, Przychód: {} }} osoby={osoby} transakcje={[]} />;
  const { rerender } = render(widok({ Dom: ['Remont'] }, ['Ala']));
  await user.type(screen.getByPlaceholderText(/Nazwa kategorii/), 'Nowa');
  await user.click(screen.getByRole('button', { name: /^Dom/ }));
  await user.click(screen.getByRole('button', { name: 'Osoby' }));
  await user.type(screen.getByPlaceholderText(/Imię/), 'Ela');
  rerender(widok({ Dom: ['Remont', 'Meble'], Auto: [] }, ['Ala', 'Ola']));
  expect(screen.getByPlaceholderText(/Imię/)).toHaveValue('Ela');
  expect(screen.getByText('Ola')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Kategorie' }));
  expect(screen.getByPlaceholderText(/Nazwa kategorii/)).toHaveValue('Nowa');
  expect(screen.getByText('Meble')).toBeInTheDocument();
});
