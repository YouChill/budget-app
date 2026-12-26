import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../lib/supabase', async () => (await import('../../test/mocks/supabase')).mockSupabase());
vi.mock('../../services/api', () => ({
  getAllBudgetsForYear: vi.fn(async () => []), setBudget: vi.fn(),
  getAliasyKontrahentow: vi.fn(async () => []), hmacRachunkow: vi.fn(async () => []), dodajDoKolejki: vi.fn(),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: vi.fn() }));

import * as api from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { ToastProvider } from '../../contexts/ToastContext';
import { fetchSupabase } from '../../lib/fetchSupabase';
import { saNiezapisane } from '../../lib/niezapisane';
import { przeladujMimoZmian } from '../../lib/przeladowanie';
import Budgets from '../Budgets';
import CSVImport from '../CSVImport';
import LoginPage from '../LoginPage';
import ModalShell from '../ModalShell';
import RulesPanel from '../kolejka/RulesPanel';
import SettingsPanel from '../settings/SettingsPanel';

// Co wstrzymuje przejście na nową wersję (#196).
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const wpisanieWstrzymuje = (pole) => {
  expect(saNiezapisane()).toBe(false);
  fireEvent.change(pole, { target: { value: '5' } }); // także w ukrytej zakładce
  expect(saNiezapisane()).toBe(true);
  fireEvent.change(pole, { target: { value: '' } });
  expect(saNiezapisane()).toBe(false);
};

describe('wpisane pola', () => {
  it.each(['0', /Święta/])('Budżety: %s', (pole) => {
    render(<ToastProvider><Budgets kategorie={{ Wydatek: { Dom: [] } }} month={12} year={2026} /></ToastProvider>);
    wpisanieWstrzymuje(screen.getByPlaceholderText(pole));
  });

  it.each([/Nazwa kategorii/, /[Pp]odkategori/, /Imię/])('Ustawienia: %s', (pole) => {
    render(<SettingsPanel kategorie={{ Wydatek: {}, Przychód: {} }} osoby={[]} transakcje={[]} />);
    wpisanieWstrzymuje(screen.getByPlaceholderText(pole));
  });

  it('nowa reguła rozpoznawania', async () => {
    render(<RulesPanel rules={[]} kategorie={{ Wydatek: {} }} />);
    await userEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    wpisanieWstrzymuje(screen.getAllByRole('textbox')[0]);
  });

  it('logowanie i ustawianie nowego hasła', () => {
    useAuth.mockReturnValue({ setError: vi.fn(), setInfoMessage: vi.fn() });
    const { container, rerender } = render(<LoginPage />);
    wpisanieWstrzymuje(container.querySelector('input[type=password]'));
    useAuth.mockReturnValue({ setError: vi.fn(), setInfoMessage: vi.fn(), isRecoveringPassword: true });
    rerender(<LoginPage />);
    expect(saNiezapisane()).toBe(true);
  });
});

it('otwarte okno, do zamknięcia', () => {
  const { unmount } = render(<ModalShell onClose={() => {}} ariaLabel="Okno">treść</ModalShell>);
  expect(saNiezapisane()).toBe(true);
  unmount();
  expect(saNiezapisane()).toBe(false);
});

it('import: wybieranie pliku, wczytany plik i zapis; po zapisie już nie', async () => {
  let zapisz;
  api.dodajDoKolejki.mockReturnValue(new Promise(r => { zapisz = r; }));
  const { container } = render(<CSVImport osoby={['Ala']} />);
  const pole = container.querySelector('input[type=file]');
  expect(saNiezapisane()).toBe(false);
  fireEvent.click(pole);
  expect(saNiezapisane()).toBe(true);
  fireEvent(pole, new Event('cancel', { bubbles: true }));
  expect(saNiezapisane()).toBe(false);
  fireEvent.change(pole, { target: { files: [new File(['Data,Kwota,Opis\n2026-10-01,-5.00,Sklep\n2026-10-02,-6.00,Kiosk'], 'w.csv')] } });
  await screen.findByText('Dopasuj kolumny do pól');
  expect(saNiezapisane()).toBe(true);
  const [data, kwota] = screen.getAllByRole('combobox');
  fireEvent.change(data, { target: { value: 'Data' } });
  fireEvent.change(kwota, { target: { value: 'Kwota' } });
  fireEvent.change(screen.getByDisplayValue('— Wybierz osobę —'), { target: { value: 'Ala' } });
  fireEvent.click(screen.getByText('Zapisz do kolejki →'));
  await waitFor(() => expect(api.dodajDoKolejki).toHaveBeenCalled());
  expect(saNiezapisane()).toBe(true);
  await act(async () => zapisz({ dodane: 2, pominiete: 0 }));
  await screen.findByText('Wyciąg w kolejce');
  expect(saNiezapisane()).toBe(false);
});

it.each([
  ['zapis', '/rest/v1/transakcje', 'POST', true],
  ['odświeżenie tokenu', '/auth/v1/token', 'POST', true],
  ['funkcja zapisująca', '/rest/v1/rpc/kolejka_zatwierdz', 'POST', true],
  ['funkcja czytająca', '/rest/v1/rpc/istniejace_odciski', 'POST', false],
  ['odczyt', '/rest/v1/transakcje', 'GET', false],
  ['odczyt bez metody', '/rest/v1/transakcje', undefined, false],
])('żądanie do bazy: %s', async (_, sciezka, method, wstrzymuje) => {
  let odpowiedz;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(r => { odpowiedz = r; })));
  const zadanie = fetchSupabase(`https://x.supabase.co${sciezka}`, method && { method });
  expect(saNiezapisane()).toBe(wstrzymuje);
  odpowiedz(new Response('{}'));
  await zadanie;
  expect(saNiezapisane()).toBe(false);
});

it('po zgodzie na utratę zmian przeglądarka nie pyta drugi raz', () => {
  const ostrzez = vi.fn();
  window.addEventListener('beforeunload', ostrzez);
  vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom nie umie przeładować
  przeladujMimoZmian();
  window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  expect(ostrzez).not.toHaveBeenCalled();
  window.removeEventListener('beforeunload', ostrzez);
});
