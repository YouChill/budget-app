import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../lib/supabase', async () => (await import('../../test/mocks/supabase')).mockSupabase());
vi.mock('../../services/api', () => ({
  getAllBudgetsForYear: vi.fn(async () => []), setBudget: vi.fn(),
  getAliasyKontrahentow: vi.fn(async () => []), hmacRachunkow: vi.fn(async () => []), dodajDoKolejki: vi.fn(),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: vi.fn() }));

vi.mock('../../services/offlineQueue', () => ({
  poZmianieKolejki: () => () => {},
  processQueue: vi.fn(), getQueuedOperations: () => [], saDoWyslania: () => true, usunZmiane: vi.fn(),
}));

import * as api from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { ToastProvider } from '../../contexts/ToastContext';
import { fetchSupabase } from '../../lib/fetchSupabase';
import { saNiezapisane, trwaInnyZapis, wolnoPrzeladowac } from '../../lib/niezapisane';
import { przeladujMimoZmian } from '../../lib/przeladowanie';
import { usePendingOperations } from '../../hooks/usePendingOperations';
import { useTransactionFilters } from '../../hooks/useTransactionFilters';
import { processQueue } from '../../services/offlineQueue';
import Budgets from '../Budgets';
import CSVImport from '../CSVImport';
import LoginPage from '../LoginPage';
import ModalShell from '../ModalShell';
import RulesPanel from '../kolejka/RulesPanel';
import TransactionForm from '../TransactionForm';
import SettingsPanel from '../settings/SettingsPanel';

// Co wstrzymuje przejście na nową wersję (#196).
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const wpisanieWstrzymuje = (pole, wartosc = '5', pusta = '') => {
  expect(saNiezapisane()).toBe(false);
  fireEvent.change(pole, { target: { value: wartosc } }); // także w ukrytej zakładce
  expect(saNiezapisane()).toBe(true);
  fireEvent.change(pole, { target: { value: pusta } });
  expect(saNiezapisane()).toBe(false);
};

describe('wpisane pola', () => {
  it.each(['0', /Święta/])('Budżety: %s', (pole) => {
    render(<ToastProvider><Budgets kategorie={{ Wydatek: { Dom: [] } }} month={12} year={2026} /></ToastProvider>);
    wpisanieWstrzymuje(screen.getByPlaceholderText(pole));
  });

  it('Budżety: kategoria, miesiąc, rok; po zapisie już nic', async () => {
    api.setBudget.mockResolvedValue({ success: true });
    render(<ToastProvider><Budgets kategorie={{ Wydatek: { Dom: [], Auto: [] } }} month={12} year={2026} /></ToastProvider>);
    const [kategoria, miesiac] = screen.getAllByRole('combobox');
    wpisanieWstrzymuje(kategoria, 'Auto', 'Dom');
    wpisanieWstrzymuje(miesiac, '3', '12');
    wpisanieWstrzymuje(screen.getByDisplayValue('2026'), '2027', '2026');
    fireEvent.change(kategoria, { target: { value: 'Auto' } });
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz budżet' }));
    await waitFor(() => expect(saNiezapisane()).toBe(false));
    expect(api.setBudget).toHaveBeenCalled();
    expect(kategoria).toHaveValue('Auto');
  });

  it.each([/Nazwa kategorii/, /[Pp]odkategori/, /Imię/])('Ustawienia: %s', (pole) => {
    render(<SettingsPanel kategorie={{ Wydatek: {}, Przychód: {} }} osoby={[]} transakcje={[]} />);
    wpisanieWstrzymuje(screen.getByPlaceholderText(pole));
  });

  it('nowa reguła rozpoznawania', async () => {
    render(<RulesPanel rules={[]} kategorie={{ Wydatek: {} }} />);
    await userEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    wpisanieWstrzymuje(screen.getAllByRole('textbox')[0]);
    wpisanieWstrzymuje(screen.getAllByRole('combobox')[0], 'Przychód', 'Wydatek');
  });

  it('„Anuluj” czyści nową regułę (#263)', async () => {
    render(<RulesPanel rules={[]} kategorie={{ Wydatek: {} }} />);
    await userEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    await userEvent.type(screen.getByRole('textbox'), 'sklep');
    await userEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    expect(saNiezapisane()).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('„Anuluj” w trakcie zapisu reguły nie czyści: po błędzie jest co poprawić', async () => {
    let koniec;
    render(<RulesPanel rules={[]} kategorie={{ Wydatek: {} }} onAddRule={() => new Promise(r => { koniec = r; })} />);
    await userEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    await userEvent.type(screen.getByRole('textbox'), 'sklep');
    await userEvent.click(screen.getByRole('button', { name: 'Dodaj i zastosuj' }));
    await userEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    await act(async () => koniec(false));
    await userEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    expect(screen.getByRole('textbox')).toHaveValue('sklep');
  });

  it('logowanie i ustawianie nowego hasła', () => {
    useAuth.mockReturnValue({ setError: vi.fn(), setInfoMessage: vi.fn() });
    const { container, rerender } = render(<LoginPage />);
    wpisanieWstrzymuje(container.querySelector('input[type=email]'), 'demo@example.com');
    wpisanieWstrzymuje(container.querySelector('input[type=password]'));
    fireEvent.click(screen.getByRole('button', { name: /Zarejestruj się/ }));
    wpisanieWstrzymuje(container.querySelectorAll('input[type=password]')[1]);
    useAuth.mockReturnValue({ setError: vi.fn(), setInfoMessage: vi.fn(), isRecoveringPassword: true });
    rerender(<LoginPage />);
    expect(saNiezapisane()).toBe(true);
  });
});

it('wyszukiwarka transakcji: wstrzymuje samo przejście, tylko na ekranie, i nie jest niezapisaną zmianą (#263)', () => {
  const { result, rerender } = renderHook(({ widoczne }) => useTransactionFilters([], { widoczne }), { initialProps: { widoczne: true } });
  act(() => result.current.setSearchQuery('sklep'));
  expect(wolnoPrzeladowac()).toBe(false);
  expect(saNiezapisane()).toBe(false);
  rerender({ widoczne: false });
  expect(wolnoPrzeladowac()).toBe(true);
  rerender({ widoczne: true });
  expect(wolnoPrzeladowac()).toBe(false);
  act(() => result.current.clearFilters());
  expect(wolnoPrzeladowac()).toBe(true);
});

it('wysyłka zmian offline, od początku do końca', async () => {
  let wyslane;
  processQueue.mockReturnValue(new Promise(r => { wyslane = r; }));
  renderHook(() => usePendingOperations({ isOffline: false, userId: 'u1' }));
  await waitFor(() => expect(processQueue).toHaveBeenCalled());
  expect(saNiezapisane()).toBe(true);
  await act(async () => wyslane({ succeeded: 1 }));
  expect(saNiezapisane()).toBe(false);
});

it('otwarte okno, do zamknięcia', () => {
  const { unmount } = render(<ModalShell onClose={() => {}} ariaLabel="Okno">treść</ModalShell>);
  expect(saNiezapisane()).toBe(true);
  unmount();
  expect(saNiezapisane()).toBe(false);
});

it('formularz transakcji z listami zapamiętanymi na urządzeniu, do zamknięcia (#237)', () => {
  const { unmount } = render(<TransactionForm
    onSubmit={vi.fn()} onClose={vi.fn()} isOffline zPamieci={['kategorii', 'osób']}
    kategorie={{ Wydatek: { Dom: [] }, Przychód: {} }} osoby={['Ala']} />);
  fireEvent.change(screen.getByLabelText('Kwota (PLN)'), { target: { value: '12' } });
  fireEvent.change(screen.getByLabelText('Kategoria'), { target: { value: 'Dom' } });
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

it.each([
  ['/rest/v1/budzety', 'POST', true], ['/rest/v1/kategorie?id=eq.1', 'DELETE', true], ['/rest/v1/transakcje_dowody', 'POST', true],
  ['/rest/v1/transakcje', 'POST', false], ['/rest/v1/transakcje?id=eq.1', 'PATCH', false], ['/auth/v1/user', 'PUT', false], ['/rest/v1/budzety', 'GET', false],
  ['/rest/v1/rpc/zapisz_fakture', 'POST', true], ['/rest/v1/rpc/kandydaci_wydatku', 'POST', false],
])('„Wyloguj” uprzedza o zapisie innym niż transakcja: %s %s', async (sciezka, method, uprzedza) => {
  let odpowiedz;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(r => { odpowiedz = r; })));
  const zadanie = fetchSupabase(`https://x.supabase.co${sciezka}`, { method });
  expect(trwaInnyZapis()).toBe(uprzedza);
  odpowiedz(new Response('{}'));
  await zadanie;
  expect(trwaInnyZapis()).toBe(false);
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
