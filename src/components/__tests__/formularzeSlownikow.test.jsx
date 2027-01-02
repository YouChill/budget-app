import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../services/api', () => ({ getAllBudgetsForYear: vi.fn(), setBudget: vi.fn(), addKategoria: vi.fn(), addOsoba: vi.fn() }));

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

describe('tekst zmieniony w trakcie zapisu zostaje, a niezmieniony znika (#280)', () => {
  const wstrzymaj = (mock) => {
    let zwolnij;
    mock.mockImplementationOnce(() => new Promise(ok => { zwolnij = () => act(async () => ok({ success: true })); }));
    return () => zwolnij();
  };
  const ustawienia = () => render(
    <SettingsPanel kategorie={{ Wydatek: {}, Przychód: {} }} osoby={[]} transakcje={[]} onKategorieChange={vi.fn()} onOsobyChange={vi.fn()} />,
  );
  const dodaj = (nr) => screen.getAllByRole('button', { name: 'Dodaj', hidden: true })[nr];

  it.each([['limit', '0', '5', ['3005', '']], ['notatki', /Święta/, ' i prezenty', ['', 'obiad i prezenty']], ['nic', null, '', ['', '']]])(
    'Budżety: %s', async (_, pole, dopisek, wynik) => {
      const user = userEvent.setup();
      api.getAllBudgetsForYear.mockResolvedValue([]);
      const zwolnij = wstrzymaj(api.setBudget);
      render(<ToastProvider><Budgets kategorie={{ Wydatek: { Dom: [] } }} month={12} year={2026} /></ToastProvider>);
      const limit = screen.getByPlaceholderText('0');
      const notatki = screen.getByPlaceholderText(/Święta/);
      await user.type(limit, '300');
      await user.type(notatki, 'obiad');
      await user.click(screen.getByRole('button', { name: 'Zapisz budżet' }));
      if (pole) await user.type(screen.getByPlaceholderText(pole), dopisek);
      await zwolnij();
      expect(await screen.findByText('Zapisano budżet dla "Dom"')).toBeInTheDocument();
      expect([limit.value, notatki.value]).toEqual(wynik);
    });

  it.each([['podkategoria', 1, ['Auto', 'PaliwoX']], ['kategoria', 0, ['AutoX', 'Paliwo']], ['nic', null, ['', '']]])(
    'Kategorie: %s', async (_, nr, wynik) => {
      const user = userEvent.setup();
      const zwolnij = wstrzymaj(api.addKategoria);
      ustawienia();
      const pola = [screen.getByPlaceholderText(/^Nazwa kategorii/), screen.getByPlaceholderText(/^Podkategoria/)];
      await user.type(pola[0], 'Auto');
      await user.type(pola[1], 'Paliwo');
      await user.click(dodaj(0));
      if (nr !== null) await user.type(pola[nr], 'X');
      await zwolnij();
      expect(await screen.findByText('Dodano podkategorię "Paliwo" do "Auto"')).toBeInTheDocument();
      expect(pola.map(p => p.value)).toEqual(wynik);
    });

  it('Osoby: Enter w trakcie zapisu nie dodaje drugiej osoby, więc żadna nie znika z listy', async () => {
    const user = userEvent.setup();
    const zwolnij = wstrzymaj(api.addOsoba);
    ustawienia();
    await user.click(screen.getByRole('button', { name: 'Osoby' }));
    const pole = screen.getByPlaceholderText(/Imię/);
    await user.type(pole, 'Ala{Enter}Ola{Enter}');
    expect(api.addOsoba).toHaveBeenCalledTimes(1);
    await zwolnij();
    expect(pole).toHaveValue('AlaOla');
  });

  it.each([['Ola', 'AlaOla'], ['', '']])('Osoby: dopisane „%s”', async (dopisek, wynik) => {
    const user = userEvent.setup();
    const zwolnij = wstrzymaj(api.addOsoba);
    ustawienia();
    await user.click(screen.getByRole('button', { name: 'Osoby' }));
    const pole = screen.getByPlaceholderText(/Imię/);
    await user.type(pole, 'Ala');
    await user.click(dodaj(1));
    if (dopisek) await user.type(pole, dopisek);
    await zwolnij();
    expect(await screen.findByText('Dodano osobę "Ala"')).toBeInTheDocument();
    expect(pole).toHaveValue(wynik);
  });
});
