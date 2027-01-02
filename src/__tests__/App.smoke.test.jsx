import { useSyncExternalStore } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider } from 'react-router/dom';

// Test dymny złożenia App z hooków i komponentów: zalogowany użytkownik,
// API zamockowane, offline wyłączony.

const auth = vi.hoisted(() => ({ user: null, powiadom: null, logout: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => {
    const user = useSyncExternalStore((fn) => { auth.powiadom = fn; return () => {}; }, () => auth.user);
    return { user, isAuthenticated: !!user, isLoading: false, isRecoveringPassword: false, logout: auth.logout };
  },
}));

const realtime = vi.hoisted(() => ({}));
vi.mock('../lib/supabase', () => {
  const channel = { on: (_z, { table }, fn) => { realtime[table] = fn; return channel; }, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), realtime: { setAuth: async () => {} } } };
});

vi.mock('../services/api', () => ({
  getAllData: vi.fn(),
  getTransakcja: vi.fn(),
  getBudgets: vi.fn().mockResolvedValue([]),
  getAvailableYears: vi.fn().mockResolvedValue([2026]),
  getUserProfile: vi.fn().mockResolvedValue({ household_id: 'h1' }),
  addTransakcja: vi.fn(),
  updateTransakcja: vi.fn(),
  deleteTransakcja: vi.fn(),
  getLicznikKolejki: vi.fn().mockResolvedValue(0),
  processOfflineOperation: vi.fn(),
}));

const kolejka = vi.hoisted(() => ({ czySesjaTrwa: null }));
// Widok kolejki ma własne testy — tu tylko jego wpięcie w App.
vi.mock('../services/media', () => ({ getMedia: async () => { throw new Error('atrapa'); } }));
vi.mock('../components/YearlySummary', () => ({
  default: ({ year, zmiany }) => <><p>podsumowanie {year}</p><p>niewysłanych w roku: {zmiany.operacje.length}</p></>,
}));
vi.mock('../components/prad/Prad', () => ({ default: ({ widok }) => <p>widok {widok}</p> }));
vi.mock('../components/kolejka/Kolejka', () => ({
  default: ({ onDirtyChange, czySesjaTrwa }) => (
    <div ref={() => { kolejka.czySesjaTrwa = czySesjaTrwa; }}>
      <h2>Widok kolejki</h2>
      <button onClick={() => onDirtyChange(true)}>edytuj kolejkę</button>
      <input aria-label="edycja" />
    </div>
  ),
}));

// Wykresy (recharts) nie są przedmiotem tego testu.
vi.mock('../components/CategoryCharts', () => ({
  default: ({ onSelectCategory }) => (
    <button onClick={() => onSelectCategory('Transport')}>wykres: Transport</button>
  ),
}));

import * as api from '../services/api';
import { addToQueue, getQueuedOperations } from '../services/offlineQueue';
import { naCzasZapisu } from '../lib/niezapisane';
import { oglosZmiany } from '../lib/zmianyDanych';
import { ToastProvider } from '../contexts/ToastContext';
import { RULES_STORAGE_KEY } from '../lib/lokalneReguly';
import { trasy } from '../nawigacja/trasy';
import { utworzRouter } from '../nawigacja/router';
import { getCurrentMonth } from '../utils/calculations';
import { wlaczBlokady } from '../test/blokady';

wlaczBlokady();

const { month, year } = getCurrentMonth();
const d = (day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

const dane = () => ({
  transakcje: [
    { id: 't1', data: d(2), typ: 'Wydatek', kwota: 40, kategoria: 'Jedzenie', podkategoria: null, osoba: 'Paweł', komentarz: 'Biedronka' },
    { id: 't2', data: d(1), typ: 'Wydatek', kwota: 10, kategoria: 'Transport', podkategoria: null, osoba: 'Paweł', komentarz: null },
    { id: 't3', data: d(1), typ: 'Przychód', kwota: 1000, kategoria: 'Wynagrodzenie', podkategoria: null, osoba: 'Paweł', komentarz: null },
  ],
  kategorie: { Wydatek: { Jedzenie: [], Transport: [] }, Przychód: { Wynagrodzenie: [] } },
  osoby: ['Paweł'],
});

// Prawdziwa historia przeglądarki (jsdom) — „wstecz" działa jak w aplikacji.
let router;
const renderApp = (adres = '/wydatki/miesiac', stan = null) => {
  auth.user = { id: 'u1', email: 'a@test' };
  window.history.pushState(stan, '', adres);
  router = utworzRouter(trasy);
  return render(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
};
const pasek = () => within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));
const dolny = () => within(screen.getByRole('navigation', { name: 'Skróty' }));
const adres = () => window.location.pathname;
const okres = `${year}-${String(month).padStart(2, '0')}`;

afterEach(async () => {
  cleanup();
  router?.dispose();
  // popstate po zamkniętych modalach nie może wpaść do następnego testu
  await new Promise(r => setTimeout(r, 20));
});
const setOffline = (offline) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(!offline);
  act(() => { window.dispatchEvent(new Event(offline ? 'offline' : 'online')); });
};

describe('App — złożenie po podziale', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    api.getAllData.mockResolvedValue(dane());
    api.getTransakcja.mockImplementation(async id => dane().transakcje.find(t => t.id === id) ?? null);
  });

  it('pokazuje podsumowanie i listę pogrupowaną po dniach', async () => {
    renderApp();
    expect(await screen.findByText('Transakcje (3)')).toBeInTheDocument();
    expect(screen.getByText('Biedronka')).toBeInTheDocument();
    expect(screen.getByText('Bilans')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(2); // dwa dni
  });

  it('klik w kategorię na wykresie filtruje listę', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await user.click(await screen.findByRole('button', { name: 'wykres: Transport' }));
    expect(screen.getByText('Transakcje (1 z 3)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Wyczyść filtr kategorii Transport' }));
    expect(screen.getByText('Transakcje (3)')).toBeInTheDocument();
  });

  it('dodanie transakcji: formularz → API → odświeżenie → zamknięcie', async () => {
    api.addTransakcja.mockResolvedValue({ success: true, id: 'n' });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');

    await user.click(screen.getAllByRole('button', { name: 'Dodaj' })[0]);
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Kwota (PLN)'), '12');
    await user.selectOptions(within(dialog).getByLabelText('Kategoria'), 'Transport');
    await user.click(within(dialog).getByRole('button', { name: /Dodaj transakcję/ }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.addTransakcja).toHaveBeenCalledWith(expect.objectContaining({ kwota: 12, kategoria: 'Transport', osoba: 'Paweł' }), 'u1');
    expect(api.getAllData).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Transakcja została dodana')).toBeInTheDocument();
  });

  it('usunięcie wymaga potwierdzenia', async () => {
    api.deleteTransakcja.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');

    await user.click(screen.getByRole('button', { name: /Usuń transakcję Jedzenie/ }));
    expect(api.deleteTransakcja).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Usuń' }));
    await waitFor(() => expect(api.deleteTransakcja).toHaveBeenCalledWith('t1', 'u1'));
  });

  it('kolejka: licznik w paskach i baner niepełnych sum miesiąca', async () => {
    api.getLicznikKolejki.mockImplementation(async (zakres) => (zakres ? 2 : 5));
    renderApp();
    await screen.findByText('Transakcje (3)');
    expect(await screen.findByText(/2 operacji z tego miesiąca czeka na rozliczenie — sumy są niepełne/)).toBeInTheDocument();
    expect(pasek().getByRole('link', { name: 'Do rozliczenia (5)' })).toBeInTheDocument();
    expect(dolny().getByRole('button', { name: 'Więcej (do rozliczenia: 5)' })).toBeInTheDocument();
  });
});

describe('App — adresy i historia', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    api.getAllData.mockResolvedValue(dane());
    api.getTransakcja.mockImplementation(async id => dane().transakcje.find(t => t.id === id) ?? null);
    api.getLicznikKolejki.mockResolvedValue(0);
  });

  it.each(['/wydatki/miesiac', '/wydatki/miesiac/2026-13', '/wydatki/miesiac/abc'])(
    '%s → bieżący miesiąc', async (start) => {
      renderApp(start);
      await screen.findByText('Transakcje (3)');
      expect(adres()).toBe(`/wydatki/miesiac/${okres}`);
      expect(document.title).toBe('Miesiąc · Budżet Domowy');
    });

  it.each(['/', '/nieznany', '/prad', '/prad/nieznany'])('%s → Pulpit', async (start) => {
    renderApp(start);
    expect(await screen.findByRole('heading', { name: 'Pulpit' })).toBeInTheDocument();
    expect(adres()).toBe('/pulpit');
    expect(document.title).toBe('Pulpit · Budżet Domowy');
  });

  it('wejście wprost na adres (odświeżenie) otwiera ten sam widok i okres', async () => {
    renderApp('/wydatki/miesiac/2025-03');
    await screen.findByText('Transakcje (3)');
    expect(adres()).toBe('/wydatki/miesiac/2025-03');
    expect(api.getAllData).toHaveBeenCalledWith(3, 2025);
    expect(screen.getByRole('button', { name: /marzec 2025 — wróć do bieżącego miesiąca/ })).toBeInTheDocument();
  });

  it('/prad/* otwiera moduł Prąd, nieznany widok modułu nie', async () => {
    renderApp('/prad/pulpit'); // stary adres
    expect(await screen.findByText('widok prad-podsumowanie')).toBeInTheDocument();
    expect(adres()).toBe('/prad/podsumowanie');
    expect(document.title).toBe('Podsumowanie · Budżet Domowy');
    expect(dolny().getByRole('link', { name: 'Energia' })).toHaveAttribute('aria-current', 'page');
  });

  it('moduł zwinięty w lewym pasku jest zwinięty także w „Więcej"', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await user.click(pasek().getByRole('button', { name: 'Finanse' }));
    await user.click(dolny().getByRole('button', { name: /^Więcej/ }));
    const menu = within(screen.getByRole('dialog', { name: 'Więcej' }));
    expect(menu.getByRole('button', { name: 'Finanse' })).toHaveAttribute('aria-expanded', 'false');
    await user.click(menu.getByRole('button', { name: 'Prąd' }));
    expect(JSON.parse(localStorage.getItem('nawigacja_zwiniete_moduly'))).toEqual(['wydatki', 'prad']);
  });

  it('rok z adresu; niepoprawny → bieżący rok', async () => {
    renderApp('/wydatki/rok/2024');
    expect(await screen.findByText('podsumowanie 2024')).toBeInTheDocument();
    act(() => { router.navigate('/wydatki/rok/20x4'); });
    await waitFor(() => expect(adres()).toBe('/wydatki/rok/2024'));
  });

  it('strzałki zmieniają okres w adresie, „wstecz" wraca do poprzedniego widoku', async () => {
    const user = userEvent.setup();
    renderApp('/wydatki/rok/2025');
    await screen.findByText('podsumowanie 2025');
    await user.click(pasek().getByRole('link', { name: 'Miesiąc' }));
    await screen.findByText('Transakcje (3)');
    await user.click(screen.getByRole('button', { name: 'Poprzedni miesiąc' }));
    await user.click(screen.getByRole('button', { name: 'Poprzedni miesiąc' }));
    await waitFor(() => expect(adres()).not.toBe(`/wydatki/miesiac/${okres}`));
    const ogladany = adres();

    // Okres przeżywa wyjście do innego widoku.
    await user.click(pasek().getByRole('link', { name: 'Rok' }));
    expect(pasek().getByRole('link', { name: 'Miesiąc' })).toHaveAttribute('href', ogladany);

    act(() => window.history.back());
    await waitFor(() => expect(adres()).toBe(ogladany));
    act(() => window.history.back());
    await waitFor(() => expect(adres()).toBe('/wydatki/rok/2025'));
    expect(await screen.findByText('podsumowanie 2025')).toBeInTheDocument();
  });

  it('szybkie dotknięcia strzałki nie giną, gdy render nie nadąża', async () => {
    renderApp('/wydatki/miesiac/2026-12');
    await screen.findByText('Transakcje (3)');
    const wstecz = screen.getByRole('button', { name: 'Poprzedni miesiąc' });
    await act(async () => {
      for (let i = 0; i < 6; i++) {
        wstecz.click();
        await Promise.resolve();
      }
    });
    await waitFor(() => expect(adres()).toBe('/wydatki/miesiac/2026-06'));
  });

  it('szybkie dotknięcia strzałki roku też nie giną', async () => {
    api.getAvailableYears.mockResolvedValueOnce([2026, 2025, 2024, 2023, 2022, 2021, 2020]);
    renderApp('/wydatki/rok/2026');
    await screen.findByText('podsumowanie 2026');
    const wstecz = screen.getByRole('button', { name: 'Poprzedni rok' });
    await waitFor(() => expect(wstecz).toBeEnabled());
    await act(async () => {
      for (let i = 0; i < 4; i++) {
        wstecz.click();
        await Promise.resolve();
      }
    });
    expect(await screen.findByText('podsumowanie 2022')).toBeInTheDocument();
    expect(adres()).toBe('/wydatki/rok/2022');
  });

  it('formularz otwarty bez sieci: po powrocie połączenia osoba jest zaznaczona i zapisana', async () => {
    const siec = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    api.addTransakcja.mockResolvedValue({ success: true, id: 'n' });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Dodaj' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('button', { name: 'Paweł' })).not.toBeInTheDocument();
    siec.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(await dialog.findByRole('button', { name: 'Paweł' })).toHaveClass('bg-indigo-500');
    await user.type(dialog.getByLabelText('Kwota (PLN)'), '12');
    await user.selectOptions(dialog.getByLabelText('Kategoria'), 'Transport');
    await user.click(dialog.getByRole('button', { name: /Dodaj transakcję/ }));
    await waitFor(() => expect(api.addTransakcja).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Paweł', kategoria: 'Transport' }), 'u1'));
  });

  it('start bez sieci: po powrocie połączenia dociąga słowniki i otwiera widok', async () => {
    const siec = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderApp('/ustawienia');
    expect(await screen.findByText('Niedostępne offline')).toBeInTheDocument();
    expect(api.getAllData).not.toHaveBeenCalled();
    siec.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(await screen.findByRole('button', { name: 'Usuń kategorię Transport' })).toBeInTheDocument();
  });

  it('nieudane pobranie słowników: ponowienie zamiast pustego widoku', async () => {
    api.getAllData.mockRejectedValueOnce(new Error('sieć'));
    const user = userEvent.setup();
    renderApp('/ustawienia');
    await user.click(await screen.findByRole('button', { name: 'Spróbuj ponownie' }));
    expect(await screen.findByRole('button', { name: 'Usuń kategorię Transport' })).toBeInTheDocument();
  });

  it('odświeżenie przy otwartym modalu: wpis historii przestaje być modalem', async () => {
    renderApp('/wydatki/rok/2025', { idx: 2, modal: true });
    await screen.findByText('podsumowanie 2025');
    expect(window.history.state.modal).toBeUndefined();
    expect(window.history.state.idx).toBe(2);
  });

  it('inne konto startuje z czystym stanem', async () => {
    renderApp('/ustawienia');
    await screen.findByRole('button', { name: 'Usuń kategorię Transport' });
    api.getAllData.mockReturnValue(new Promise(() => {}));
    act(() => {
      auth.user = { id: 'u2', email: 'b@test' };
      auth.powiadom();
    });
    expect(screen.queryByRole('button', { name: 'Usuń kategorię Transport' })).not.toBeInTheDocument();
    expect(screen.getByText('Ładowanie danych...')).toBeInTheDocument();
  });

  it('offline: pozycje bez sieci wyszarzone, wejście z adresu pokazuje komunikat', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderApp('/wydatki/budzety');
    expect(await screen.findByText('Niedostępne offline')).toBeInTheDocument();
    expect(pasek().getByRole('link', { name: 'Budżety — niedostępne offline' })).toHaveAttribute('aria-disabled', 'true');
    expect(pasek().getByRole('link', { name: 'Miesiąc' })).toHaveAttribute('href');
  });
});

describe('App — niewysłane zmiany (#236, #240)', () => {
  const blad = (httpStatus) => Object.assign(new Error('x'), { httpStatus });
  const niewyslana = (action, payload, inne = {}) => addToQueue({ action, userId: 'u1', payload, ...inne });
  const nowa = { id: 'n1', data: d(3), typ: 'Wydatek', kwota: 25, kategoria: 'Jedzenie', osoba: 'Paweł', komentarz: 'Piekarnia' };
  const lista = () => screen.queryByRole('dialog', { name: /Niewysłane zmiany/ });
  const wierszZ = (oznaczenie) => within(screen.getByText(oznaczenie).closest('.group'));

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    api.getAllData.mockResolvedValue(dane());
    api.getTransakcja.mockImplementation(async id => dane().transakcje.find(t => t.id === id) ?? null);
    api.getLicznikKolejki.mockResolvedValue(0);
  });

  it('online: pasek z liczbą, lista z powodami, „wstecz" zamyka', async () => {
    api.processOfflineOperation.mockImplementation(async (op) => { throw blad(op.action === 'addTransakcja' ? 400 : 503); });
    niewyslana('addTransakcja', { transakcja: nowa });
    niewyslana('updateTransakcja', { id: 'n1', transakcja: { ...nowa, kwota: 30 } });
    niewyslana('deleteTransakcja', { id: 't9' });
    addToQueue({ action: 'deleteTransakcja', userId: 'u2', payload: { id: 'cudza' } });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: '3 zmiany niewysłane' }));
    const pozycje = within(lista()).getAllByRole('listitem');
    expect(pozycje).toHaveLength(3);
    expect(pozycje[0]).toHaveTextContent(/Dodanie.*25,00.*Piekarnia.*dane tej transakcji są nieprawidłowe/);
    expect(pozycje[1]).toHaveTextContent(/Edycja.*30,00.*Czeka, aż wyśle się dodanie/);
    expect(pozycje[2]).toHaveTextContent(/Usunięcie.*bez zapisanych szczegółów.*Serwer chwilowo nie działa/);
    act(() => window.history.back());
    await waitFor(() => expect(lista()).not.toBeInTheDocument());
    expect(adres()).toBe(`/wydatki/miesiac/${okres}`);
  });

  it('usunięcie dodania pyta, mówi o zależnych i zabiera je; „Anuluj" niczego nie rusza', async () => {
    api.processOfflineOperation.mockRejectedValue(blad(400));
    niewyslana('addTransakcja', { transakcja: nowa });
    niewyslana('updateTransakcja', { id: 'n1', transakcja: nowa });
    niewyslana('deleteTransakcja', { id: 'n1' });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: '3 zmiany niewysłane' }));
    const usun = () => screen.getByRole('button', { name: /^Usuń: Dodanie, Piekarnia/ });
    await user.click(usun());
    const pytanie = screen.getByRole('dialog', { name: 'Usunąć niewysłaną zmianę?' });
    expect(pytanie).toHaveTextContent('Razem z nią znikną 2 późniejsze niewysłane zmiany tej transakcji');
    await user.click(within(pytanie).getByRole('button', { name: 'Anuluj' }));
    expect(getQueuedOperations('u1')).toHaveLength(3);
    expect(usun()).toHaveFocus();
    await user.click(usun());
    await user.click(screen.getByRole('button', { name: 'Usuń' }));
    expect(await screen.findByText('Nic nie czeka na wysłanie.')).toBeInTheDocument();
    expect(getQueuedOperations('u1')).toEqual([]);
    expect(within(lista()).getByRole('heading')).toHaveFocus();
    expect(screen.queryByRole('button', { name: /niewysłan/ })).not.toBeInTheDocument();
  });

  describe('na liście miesiąca i w sumach (#243)', () => {
    const suma = (tytul) => screen.getByText(tytul).closest('div').parentElement.textContent.replace(/\s/g, ' ');

    it('dodanie, edycja i usunięcie są oznaczone i policzone także po ponownym otwarciu aplikacji', async () => {
      api.processOfflineOperation.mockRejectedValue(blad(503));
      renderApp();
      await screen.findByText('Transakcje (3)');
      const przed = suma('Wydatki');
      cleanup();
      niewyslana('addTransakcja', { transakcja: { ...nowa, kwota: 1000 } });
      niewyslana('updateTransakcja', { id: 't1', transakcja: { ...dane().transakcje[0], kwota: 340 } });
      renderApp();
      expect(await screen.findByText('Transakcje (4)')).toBeInTheDocument();
      expect(wierszZ('niewysłane').getByText(/1\s?000,00/)).toBeInTheDocument();
      expect(wierszZ('edycja niewysłana').getByText(/340,00/)).toBeInTheDocument();
      expect(suma('Wydatki')).not.toBe(przed);
      cleanup();
      localStorage.clear();
      for (const id of ['t1']) niewyslana('deleteTransakcja', { id });
      renderApp();
      expect(await screen.findByText('Transakcje (2)')).toBeInTheDocument();
      expect(wierszZ('usunięcie niewysłane').getByText(/40,00/)).toHaveClass('line-through');
    });

    it('Rok też je dostaje (sumy: useYearlyData.test.js)', async () => {
      api.processOfflineOperation.mockRejectedValue(blad(503));
      niewyslana('addTransakcja', { transakcja: nowa });
      renderApp('/wydatki/rok/2026');
      expect(await screen.findByText('niewysłanych w roku: 1')).toBeInTheDocument();
    });

    it('po wysłaniu wpis nie znika z listy, dopóki nie przyjdzie nowa z serwera', async () => {
      api.processOfflineOperation.mockRejectedValueOnce(blad(503));
      niewyslana('addTransakcja', { transakcja: nowa });
      const user = userEvent.setup();
      renderApp();
      expect(await screen.findByText('niewysłane')).toBeInTheDocument();
      await screen.findByRole('button', { name: 'Wyślij ponownie' });
      let zwolnij;
      api.getAllData.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
      api.processOfflineOperation.mockResolvedValue({ success: true });
      await user.click(screen.getByRole('button', { name: 'Wyślij ponownie' }));
      await screen.findByText('Wysłano 1 zmianę');
      expect(screen.queryByText('niewysłane')).not.toBeInTheDocument();
      expect(screen.getByText('Transakcje (4)')).toBeInTheDocument();
      await act(async () => { zwolnij({ ...dane(), transakcje: [...dane().transakcje, nowa] }); });
      expect(screen.getByText('Transakcje (4)')).toBeInTheDocument();
    });
  });

  it('„Wyślij ponownie" wysyła odrzuconą i odświeża miesiąc', async () => {
    api.processOfflineOperation.mockRejectedValueOnce(blad(403));
    niewyslana('deleteTransakcja', { id: 't1' });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (2)');
    const pobran = api.getAllData.mock.calls.length;
    api.processOfflineOperation.mockResolvedValue({ success: true });
    await user.click(await screen.findByRole('button', { name: 'Wyślij ponownie' }));
    expect(await screen.findByText('Wysłano 1 zmianę')).toBeInTheDocument();
    await waitFor(() => expect(api.getAllData.mock.calls.length).toBe(pobran + 1));
    expect(screen.queryByRole('button', { name: 'Wyślij ponownie' })).not.toBeInTheDocument();
  });

  it('edycja online za czekającą zmianą od razu rusza wysyłkę kolejki', async () => {
    api.processOfflineOperation.mockRejectedValueOnce(blad(503));
    niewyslana('updateTransakcja', { id: 't1', transakcja: { ...nowa, id: 't1' } });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await screen.findByRole('button', { name: 'Wyślij ponownie' });
    api.processOfflineOperation.mockResolvedValue({ success: true });
    await user.click(screen.getByRole('button', { name: /^Edytuj transakcję Jedzenie/ }));
    await user.type(screen.getByLabelText('Komentarz (opcjonalnie)'), 'x');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Zapisz/ }));
    expect(await screen.findByText('Wysłano 1 zmianę')).toBeInTheDocument();
    expect(api.updateTransakcja).not.toHaveBeenCalled();
  });

  it('formularz startuje z czekającej wersji i mówi o niej; po wysłaniu w trakcie edycji informacja znika (#249)', async () => {
    api.processOfflineOperation.mockRejectedValueOnce(blad(503));
    niewyslana('updateTransakcja', { id: 't1', transakcja: { ...nowa, id: 't1', kategoria: 'Transport' } });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await screen.findByRole('button', { name: 'Wyślij ponownie' });
    await user.click(wierszZ('edycja niewysłana').getByRole('button', { name: /^Edytuj/ }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Kategoria')).toHaveValue('Transport');
    const informacja = () => dialog.queryByText(/Wcześniejsza zmiana tej transakcji nie jest jeszcze wysłana/);
    expect(informacja()).toBeInTheDocument();
    api.processOfflineOperation.mockResolvedValue({ success: true });
    await user.click(screen.getByText('Wyślij ponownie'));
    await waitFor(() => expect(informacja()).not.toBeInTheDocument());
    expect(dialog.getByLabelText('Kategoria')).toHaveValue('Transport');

    api.updateTransakcja.mockResolvedValue({ success: true });
    await user.clear(dialog.getByLabelText('Kwota (PLN)'));
    await user.type(dialog.getByLabelText('Kwota (PLN)'), '99');
    await user.click(dialog.getByRole('button', { name: /Zapisz/ }));
    await waitFor(() => expect(api.updateTransakcja).toHaveBeenCalledWith('t1', expect.objectContaining({ kategoria: 'Transport', kwota: 99, zmienione: ['kwota'] }), 'u1'));
  });

  it('formularz z czekającą zmianą bierze pozostałe pola z serwera, a nie z chwili tamtej edycji (#255)', async () => {
    api.processOfflineOperation.mockRejectedValue(blad(503));
    niewyslana('updateTransakcja', { id: 't1', transakcja: { ...nowa, id: 't1', kwota: 77, komentarz: 'stary', zmienione: ['kwota'] } });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await user.click(await screen.findByRole('button', { name: /^Edytuj transakcję Jedzenie/ }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Kwota (PLN)')).toHaveValue(77);
    expect(dialog.getByLabelText('Komentarz (opcjonalnie)')).toHaveValue('Biedronka');
    const przed = getQueuedOperations('u1').map(op => op.payload);
    await user.click(dialog.getByRole('button', { name: /Zapisz/ }));
    expect(await screen.findByText('Nic nie zmieniono')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getQueuedOperations('u1').map(op => op.payload)).toEqual(przed);
    expect(api.updateTransakcja).not.toHaveBeenCalled();
  });

  describe('zmiana z innej karty przy otwartym formularzu', () => {
    const KOL = 'budget_offline_queue';
    const zdarzenie = (newValue) => act(() => { window.dispatchEvent(new StorageEvent('storage', { key: KOL, newValue })); });
    // Druga karta dopisuje zmianę i od razu ją wysyła. Zdarzenia dochodzą po
    // fakcie: w localStorage nic już wtedy nie ma.
    const zInnejKarty = (dopisz, { wyslana = true } = {}) => {
      dopisz();
      const zapis = localStorage.getItem(KOL);
      if (wyslana) localStorage.removeItem(KOL);
      zdarzenie(zapis);
      if (wyslana) zdarzenie(null);
    };
    const otworzEdycje = async () => {
      const user = userEvent.setup();
      renderApp();
      await screen.findByText('Transakcje (3)');
      const zmieniona = screen.queryByText('edycja niewysłana');
      await user.click(zmieniona ? wierszZ('edycja niewysłana').getByRole('button', { name: /^Edytuj/ })
        : screen.getByRole('button', { name: /^Edytuj transakcję Jedzenie/ }));
      const dialog = within(screen.getByRole('dialog'));
      const zapisz = () => user.click(dialog.getByRole('button', { name: /Zapisz/ }));
      return { user, dialog, zapisz, poprawKomentarz: () => user.type(dialog.getByLabelText('Komentarz (opcjonalnie)'), '!') };
    };
    const edycjaObok = (inne = {}) => niewyslana('updateTransakcja', { id: 't1', transakcja: { ...nowa, id: 't1', kategoria: 'Transport', ...inne } });
    beforeEach(() => { api.updateTransakcja.mockResolvedValue({ success: true }); });

    it.each([
      ['edycja, już wysłana', edycjaObok, true],
      ['edycja, jeszcze czeka', edycjaObok, false],
      ['usunięcie, już wysłane', () => niewyslana('deleteTransakcja', { id: 't1' }), true],
      ['usunięcie, jeszcze czeka', () => niewyslana('deleteTransakcja', { id: 't1' }), false],
    ])('%s: mówi o tym do zamknięcia i nie zapisuje', async (_, dopisz, wyslana) => {
      const { user, dialog, zapisz } = await otworzEdycje();
      zInnejKarty(dopisz, { wyslana });
      const zostalo = getQueuedOperations('u1');
      expect(dialog.getByRole('alert')).toHaveTextContent('Tę transakcję zmieniono lub usunięto w innej karcie albo na innym urządzeniu. Otwórz edycję jeszcze raz.');
      expect(dialog.queryByText(/Formularz już ją zawiera/)).not.toBeInTheDocument();
      await zapisz();
      expect(api.updateTransakcja).not.toHaveBeenCalled();
      expect(getQueuedOperations('u1')).toEqual(zostalo);
      expect(dialog.getByRole('alert')).toBeInTheDocument();
      if (!wyslana) return;
      // Do nadejścia aktualnej listy nie ma z czego otworzyć edycji.
      let zwolnij;
      api.getAllData.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
      await user.click(dialog.getByRole('button', { name: 'Zamknij formularz' }));
      expect(screen.queryByRole('button', { name: /^Edytuj/ })).not.toBeInTheDocument();
      await act(async () => { zwolnij(dane()); });
      await user.click(await screen.findByRole('button', { name: /^Edytuj transakcję Jedzenie/ }));
      expect(within(screen.getByRole('dialog')).queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
      ['inna transakcja', () => niewyslana('updateTransakcja', { id: 't2', transakcja: nowa })],
      ['inna osoba', () => addToQueue({ action: 'deleteTransakcja', userId: 'u2', payload: { id: 't1' } })],
    ])('%s: nie przeszkadza', async (_, dopisz) => {
      const { dialog, zapisz, poprawKomentarz } = await otworzEdycje();
      await poprawKomentarz();
      zInnejKarty(dopisz);
      expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
      await zapisz();
      await waitFor(() => expect(api.updateTransakcja).toHaveBeenCalledTimes(1));
    });

    it('zmiana na innym urządzeniu: ostrzega; własny zapis przerwany limitem czasu nie', async () => {
      const { user, dialog, zapisz } = await otworzEdycje();
      const wBazie = (zmiany) => {
        const t = { ...dane().transakcje[0], ...zmiany };
        api.getTransakcja.mockResolvedValue(t);
        return act(async () => { oglosZmiany(['transakcje']); });
      };
      await user.clear(dialog.getByLabelText('Kwota (PLN)'));
      await user.type(dialog.getByLabelText('Kwota (PLN)'), '99');
      api.updateTransakcja.mockRejectedValue(Object.assign(new Error('czas'), { code: 'LIMIT_CZASU' }));
      await zapisz();
      await wBazie({ kwota: 99 }); // dotarł mimo limitu
      expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
      await wBazie({ kwota: 98 });
      expect(dialog.getByRole('alert')).toHaveTextContent('na innym urządzeniu');
      api.updateTransakcja.mockClear();
      await zapisz();
      expect(api.updateTransakcja).not.toHaveBeenCalled();
    });

    it('czekająca zmiana z formularza, wysłana albo odrzucona przez inną kartę, nie przeszkadza', async () => {
      api.processOfflineOperation.mockRejectedValueOnce(blad(503));
      edycjaObok();
      const { dialog, zapisz, poprawKomentarz } = await otworzEdycje();
      expect(dialog.getByText(/Formularz już ją zawiera/)).toBeInTheDocument();
      await poprawKomentarz();
      const [op] = JSON.parse(localStorage.getItem(KOL));
      const odrzucona = JSON.stringify([{ ...op, blad: 'dane', attempts: 2 }]);
      localStorage.setItem(KOL, odrzucona);
      zdarzenie(odrzucona);
      expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
      localStorage.removeItem(KOL);
      zdarzenie(null);
      expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
      expect(dialog.queryByText(/Formularz już ją zawiera/)).not.toBeInTheDocument();
      await zapisz();
      await waitFor(() => expect(api.updateTransakcja).toHaveBeenCalledWith('t1', expect.objectContaining({ kategoria: 'Transport', zmienione: ['komentarz'] }), 'u1'));
    });
  });

  describe('zapis kończy się, gdy użytkownik jest już gdzie indziej', () => {
    const czekajacy = (fn) => {
      const czekaja = [];
      fn.mockImplementation(() => new Promise((ok, zle) => czekaja.push({ ok, zle })));
      return czekaja;
    };
    const kwota = () => screen.getByLabelText('Kwota (PLN)');
    const edytuj = (user, ktora) => user.click(screen.getByRole('button', { name: new RegExp(`^Edytuj transakcję ${ktora}`) }));
    // Pierwszy formularz zapisuje i zostaje zamknięty, w drugim jest już wpisany tekst.
    const drugiFormularz = async (user, otworzDrugi) => {
      renderApp();
      await screen.findByText('Transakcje (3)');
      await edytuj(user, 'Jedzenie');
      await user.clear(kwota());
      await user.type(kwota(), '41');
      await user.click(screen.getByRole('button', { name: /Zapisz/ }));
      await user.click(screen.getByRole('button', { name: 'Zamknij formularz' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await otworzDrugi();
      await user.clear(kwota());
      await user.type(kwota(), '77');
    };

    it.each([
      ['inna edycja', (user) => edytuj(user, 'Transport'), 'udany', 'Transakcja została zaktualizowana'],
      ['dodawanie', (user) => user.click(screen.getByRole('button', { name: 'Dodaj' })), 'udany', 'Transakcja została zaktualizowana'],
      ['inna edycja', (user) => edytuj(user, 'Transport'), 'nieudany', 'Błąd podczas aktualizacji'],
    ])('otwarty drugi formularz (%s) zostaje z wpisanym tekstem, zapis %s', async (ktory, otworz, wynik, komunikat) => {
      const user = userEvent.setup();
      const zapisy = czekajacy(api.updateTransakcja);
      await drugiFormularz(user, () => otworz(user));
      await act(async () => { if (wynik === 'udany') zapisy[0].ok({ success: true }); else zapisy[0].zle(new Error('x')); });
      expect(await screen.findByText(komunikat)).toBeInTheDocument();
      expect(kwota()).toHaveValue(77);
      // Drugi zapisuje się i zamyka już normalnie.
      if (ktory !== 'inna edycja') return;
      await user.click(screen.getByRole('button', { name: /Zapisz/ }));
      await act(async () => { zapisy[1].ok({ success: true }); });
      expect(api.updateTransakcja).toHaveBeenLastCalledWith('t2', expect.objectContaining({ kwota: 77 }), 'u1');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('dwa usunięcia bez tokenu: na liście nie zostaje żadne', async () => {
      const user = userEvent.setup();
      api.processOfflineOperation.mockRejectedValue(blad(503));
      const zapisy = czekajacy(api.deleteTransakcja);
      renderApp();
      await screen.findByText('Transakcje (3)');
      for (const ktora of ['Jedzenie', 'Transport']) {
        await user.click(screen.getByRole('button', { name: new RegExp(`^Usuń transakcję ${ktora}`) }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Usuń' }));
      }
      for (const z of zapisy) await act(async () => { z.zle(Object.assign(new Error('x'), { name: 'BezTokenu' })); });
      expect(await screen.findByText('Transakcje (1)')).toBeInTheDocument();
      expect(getQueuedOperations('u1').map(op => op.payload.id)).toEqual(['t1', 't2']);
    });

    it('„Wyloguj” uprzedza o zapisie, który trwa albo czeka na token', async () => {
      const user = userEvent.setup();
      const zapisy = czekajacy(api.deleteTransakcja);
      renderApp();
      await screen.findByText('Transakcje (3)');
      await user.click(screen.getByRole('button', { name: /^Usuń transakcję Jedzenie/ }));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Usuń' }));
      await user.click(screen.getByRole('button', { name: 'Wyloguj się' }));
      expect(auth.logout).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Wylogować się i usunąć niewysłane zmiany?' }))
        .toHaveTextContent('jest właśnie wysyłana i mogła jeszcze nie dotrzeć. Wylogowanie przerwie wysyłanie');
      await act(async () => { zapisy[0].ok({ success: true }); });
      expect(await screen.findByRole('dialog', { name: 'Wylogować się?' })).toBeInTheDocument();
    });
  });

  it('zdarzenie z bazy w trakcie wysyłania zmian offline nie pobiera miesiąca przed końcem', async () => {
    let wyslano;
    api.processOfflineOperation.mockReturnValue(new Promise(ok => { wyslano = ok; }));
    niewyslana('updateTransakcja', { id: 't1', transakcja: nowa });
    renderApp();
    await waitFor(() => expect(api.processOfflineOperation).toHaveBeenCalled());
    await waitFor(() => expect(realtime.transakcje).toBeTruthy());
    await screen.findByText('Transakcje (3)');
    const pobran = api.getAllData.mock.calls.length;
    act(() => realtime.transakcje());
    await act(() => new Promise(r => setTimeout(r, 700))); // dłużej niż łączenie zdarzeń
    expect(api.getAllData).toHaveBeenCalledTimes(pobran);
    await act(async () => wyslano({ success: true }));
    await waitFor(() => expect(api.getAllData.mock.calls.length).toBeGreaterThan(pobran));
  });

  it('czekające zmiany innej osoby są niewidoczne w formularzu', async () => {
    addToQueue({ action: 'updateTransakcja', userId: 'u2', payload: { id: 't1', transakcja: { ...nowa, kategoria: 'Transport' } } });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await user.click(screen.getByRole('button', { name: /^Edytuj transakcję Jedzenie/ }));
    expect(screen.getByLabelText('Kategoria')).toHaveValue('Jedzenie');
    expect(screen.queryByText(/nie jest jeszcze wysłana/)).not.toBeInTheDocument();
  });

  it.each(['Edytuj', 'Usuń'])('czeka usunięcie: „%s" otwiera listę z wyjaśnieniem (#249)', async (akcja) => {
    api.processOfflineOperation.mockRejectedValueOnce(blad(503));
    niewyslana('deleteTransakcja', { id: 't1' });
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (2)');
    await screen.findByRole('button', { name: 'Wyślij ponownie' });
    await user.click(screen.getByRole('button', { name: new RegExp(`^${akcja} transakcję Jedzenie`) }));
    expect(within(lista()).getByRole('alert')).toHaveTextContent('Ta transakcja czeka na usunięcie');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.click(within(lista()).getByRole('button', { name: /^Usuń: Usunięcie/ }));
    await user.click(screen.getByRole('button', { name: 'Usuń' }));
    await waitFor(() => expect(within(lista()).queryByRole('alert')).not.toBeInTheDocument());
    expect(getQueuedOperations('u1')).toEqual([]);
  });

  it('pasek zniknął przy otwartej liście: po zamknięciu focus trafia na tytuł widoku', async () => {
    api.processOfflineOperation.mockRejectedValueOnce(blad(400));
    niewyslana('deleteTransakcja', { id: 't1' });
    const user = userEvent.setup();
    renderApp();
    const otworz = await screen.findByRole('button', { name: '1 zmiana niewysłana' });
    await user.click(otworz);
    await user.keyboard('{Escape}');
    expect(otworz).toHaveFocus();
    await user.click(otworz);
    api.processOfflineOperation.mockResolvedValue({ success: true });
    await user.click(within(lista()).getByRole('button', { name: 'Wyślij ponownie' }));
    await screen.findByText('Nic nie czeka na wysłanie.');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(lista()).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 1, name: 'Miesiąc' })).toHaveFocus();
  });

  it('offline: dawny komunikat z licznikiem otwiera listę; rezygnacja z usunięcia przywraca transakcję w miesiącu', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    setOffline(true);
    await user.click(screen.getByRole('button', { name: /Usuń transakcję Jedzenie/ }));
    await user.click(screen.getByRole('button', { name: 'Usuń' }));
    expect(await screen.findByText('Transakcje (2)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Tryb offline — zmiany transakcji zsynchronizują się po połączeniu.*1 do synchronizacji/ }));
    expect(within(lista()).getByRole('listitem')).toHaveTextContent(/Biedronka.*Wyśle się, gdy wróci połączenie/);
    expect(within(lista()).queryByRole('button', { name: 'Wyślij ponownie' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Usuń: Usunięcie, Biedronka/ }));
    await user.click(screen.getByRole('button', { name: 'Usuń' }));
    expect(await screen.findByText('Transakcje (3)')).toBeInTheDocument();
    expect(getQueuedOperations('u1')).toEqual([]);
  });
});

describe('App — strażnik niezatwierdzonych zmian kolejki', () => {
  const KOLEJKA = '/wydatki/do-rozliczenia';
  const pytanie = () => screen.queryByText('Porzucić niezatwierdzone zmiany?');

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    api.getAllData.mockResolvedValue(dane());
    api.getTransakcja.mockImplementation(async id => dane().transakcje.find(t => t.id === id) ?? null);
    api.getLicznikKolejki.mockResolvedValue(0);
  });

  const otworzZeZmianami = async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByText('Transakcje (3)');
    await user.click(pasek().getByRole('link', { name: 'Do rozliczenia' }));
    await user.click(await screen.findByText('edytuj kolejkę'));
    await user.type(screen.getByLabelText('edycja'), 'moje');
    return user;
  };
  const nietkniete = () => {
    expect(adres()).toBe(KOLEJKA);
    expect(screen.getByLabelText('edycja')).toHaveValue('moje');
  };

  it('klik w pasek: „Zostań" nie zmienia widoku ani adresu, „Porzuć" przechodzi', async () => {
    const user = await otworzZeZmianami();
    await user.click(pasek().getByRole('link', { name: 'Miesiąc' }));
    expect(pytanie()).toBeInTheDocument();
    nietkniete();
    await user.click(screen.getByRole('button', { name: 'Zostań' }));
    expect(pytanie()).not.toBeInTheDocument();
    nietkniete();

    await user.click(pasek().getByRole('link', { name: 'Miesiąc' }));
    await user.click(screen.getByRole('button', { name: 'Porzuć' }));
    expect(await screen.findByText('Transakcje (3)')).toBeInTheDocument();
    expect(adres()).toBe(`/wydatki/miesiac/${okres}`);
  });

  it('„wstecz" w przeglądarce: „Zostań" (także drugi raz) i „Porzuć"', async () => {
    const user = await otworzZeZmianami();
    for (let i = 0; i < 2; i++) {
      act(() => window.history.back());
      await waitFor(() => expect(pytanie()).toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: 'Zostań' }));
      await waitFor(() => expect(adres()).toBe(KOLEJKA));
      nietkniete();
    }

    act(() => window.history.back());
    await waitFor(() => expect(pytanie()).toBeInTheDocument());
    await waitFor(() => expect(adres()).toBe(KOLEJKA));
    await user.click(screen.getByRole('button', { name: 'Porzuć' }));
    expect(await screen.findByText('Transakcje (3)')).toBeInTheDocument();
    expect(adres()).toBe(`/wydatki/miesiac/${okres}`);
  });

  it('menu „Więcej" na telefonie: pyta po zamknięciu menu', async () => {
    const user = await otworzZeZmianami();
    await user.click(dolny().getByRole('button', { name: 'Więcej' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Więcej' })).getByRole('link', { name: 'Ustawienia' }));
    await waitFor(() => expect(pytanie()).toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: 'Więcej' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Zostań' }));
    nietkniete();
  });

  it('otwarcie i zamknięcie „Więcej" („wstecz") nie pyta', async () => {
    const user = await otworzZeZmianami();
    await user.click(dolny().getByRole('button', { name: 'Więcej' }));
    const menu = screen.getByRole('dialog', { name: 'Więcej' });
    act(() => window.history.back());
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    await act(() => new Promise(r => setTimeout(r, 30)));
    expect(pytanie()).not.toBeInTheDocument();
    nietkniete();
  });

  const wylogujZPaska = (user) => user.click(screen.getByRole('button', { name: 'Wyloguj się' }));
  const wylogujZMenu = async (user) => {
    await user.click(dolny().getByRole('button', { name: 'Więcej' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Więcej' })).getByRole('button', { name: 'Wyloguj się' }));
  };

  describe.each([['pasek boczny', wylogujZPaska], ['menu „Więcej"', wylogujZMenu]])('wylogowanie: %s', (_, wyloguj) => {
    it('„Zostań" anuluje i zachowuje zmiany, „Porzuć" wylogowuje', async () => {
      const user = await otworzZeZmianami();
      await wyloguj(user);
      await waitFor(() => expect(pytanie()).toBeInTheDocument());
      expect(screen.queryByRole('dialog', { name: 'Więcej' })).not.toBeInTheDocument();
      expect(auth.logout).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Zostań' }));
      expect(pytanie()).not.toBeInTheDocument();
      expect(auth.logout).not.toHaveBeenCalled();
      nietkniete();

      await waitFor(() => expect(window.history.state?.modal).toBeUndefined());
      await wyloguj(user);
      await waitFor(() => expect(pytanie()).toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: 'Porzuć' }));
      expect(auth.logout).toHaveBeenCalledTimes(1);
      expect(pytanie()).not.toBeInTheDocument();
    });

    it('„wstecz" przy pytaniu działa jak „Zostań"', async () => {
      const user = await otworzZeZmianami();
      await wyloguj(user);
      await waitFor(() => expect(pytanie()).toBeInTheDocument());
      act(() => window.history.back());
      await waitFor(() => expect(pytanie()).not.toBeInTheDocument());
      await act(() => new Promise(r => setTimeout(r, 30)));
      expect(pytanie()).not.toBeInTheDocument();
      expect(auth.logout).not.toHaveBeenCalled();
      nietkniete();
    });

    // Skok z listy historii przeglądarki (#204): przy otwartym pytaniu wpisy
    // to miesiąc, [ustawienia,] kolejka i okno — więc 2 i 3 opuszczają kolejkę.
    describe.each([2, 3])('skok o %i wpisy wstecz przy otwartym pytaniu', (ile) => {
      const skocz = async (user) => {
        await wyloguj(user);
        await waitFor(() => expect(pytanie()).toBeInTheDocument());
        await waitFor(() => expect(window.history.state?.modal).toBe(true));
        const idxKolejki = window.history.state.idx - 1;
        window.history.go(-ile);
        // Skok dotarł, blokada go zatrzymała i router wrócił na wpis kolejki.
        // Stan, a nie czas: przy obciążeniu skok trwa dłużej niż stałe czekanie.
        await vi.waitFor(() => {
          expect([...router.state.blockers.values()].map(b => b.state)).toContain('blocked');
          expect(window.history.state).toMatchObject({ idx: idxKolejki });
        });
        expect(pytanie()).toBeInTheDocument();
      };
      // Przeglądarka opróżnia mikrozadania między słuchaczami popstate, więc
      // React renderuje po routerze, a przed modalem. jsdom tego nie robi —
      // bez act() wokół każdego słuchacza usterki tu nie widać.
      beforeEach(() => {
        const opakowane = new Map();
        const dodaj = window.addEventListener.bind(window);
        const usun = window.removeEventListener.bind(window);
        vi.spyOn(window, 'addEventListener').mockImplementation((typ, fn, opcje) => {
          if (typ !== 'popstate') return dodaj(typ, fn, opcje);
          opakowane.set(fn, (e) => act(() => { fn(e); }));
          dodaj(typ, opakowane.get(fn), opcje);
        });
        vi.spyOn(window, 'removeEventListener').mockImplementation((typ, fn, opcje) =>
          usun(typ, typ === 'popstate' ? opakowane.get(fn) ?? fn : fn, opcje));
      });
      const otworzPrzezUstawienia = async () => {
        const user = userEvent.setup();
        renderApp();
        await screen.findByText('Transakcje (3)');
        await user.click(pasek().getByRole('link', { name: 'Ustawienia' }));
        await user.click(pasek().getByRole('link', { name: 'Do rozliczenia' }));
        await user.click(await screen.findByText('edytuj kolejkę'));
        await user.type(screen.getByLabelText('edycja'), 'moje');
        return user;
      };

      it('„Zostań" zamyka pytanie za pierwszym razem', async () => {
        const user = await otworzPrzezUstawienia();
        await skocz(user);
        await user.click(screen.getByRole('button', { name: 'Zostań' }));
        await new Promise(r => setTimeout(r, 60));
        expect(pytanie()).not.toBeInTheDocument();
        expect(auth.logout).not.toHaveBeenCalled();
        nietkniete();
      });

      it('„Porzuć" przechodzi do wybranego widoku i nie zostawia pytania', async () => {
        const user = await otworzPrzezUstawienia();
        await skocz(user);
        await user.click(screen.getByRole('button', { name: 'Porzuć' }));
        await waitFor(() => expect(adres()).toBe(ile === 2 ? '/ustawienia' : `/wydatki/miesiac/${okres}`));
        await new Promise(r => setTimeout(r, 60));
        expect(pytanie()).not.toBeInTheDocument();
        expect(auth.logout).not.toHaveBeenCalled();
      });
    });

    it('bez zmian wylogowuje od razu', async () => {
      const user = userEvent.setup();
      renderApp(KOLEJKA);
      await screen.findByText('edytuj kolejkę');
      await wyloguj(user);
      await waitFor(() => expect(auth.logout).toHaveBeenCalledTimes(1));
      expect(pytanie()).not.toBeInTheDocument();
    });
  });

  describe('wylogowanie z niewysłanymi zmianami offline (#200)', () => {
    const niewyslana = (userId = 'u1') => addToQueue({ action: 'deleteTransakcja', userId, payload: { id: 't1' } });
    const okno = () => screen.queryByRole('dialog', { name: 'Wylogować się i usunąć niewysłane zmiany?' });

    it.each([['pasek boczny', wylogujZPaska], ['menu „Więcej"', wylogujZMenu]])('%s: pyta, „Zostań" niczego nie zmienia, „Wyloguj i usuń" wylogowuje', async (_, wyloguj) => {
      const user = userEvent.setup();
      setOffline(true);
      niewyslana();
      niewyslana();
      renderApp();
      await screen.findByRole('navigation', { name: 'Skróty' });
      await wyloguj(user);
      await waitFor(() => expect(okno()).toBeInTheDocument());
      expect(okno()).toHaveTextContent('Zmiany transakcji zapisane offline (2) nie zostały jeszcze wysłane');
      expect(okno()).not.toHaveTextContent('kolejce');
      await user.click(screen.getByRole('button', { name: 'Zostań' }));
      expect(okno()).not.toBeInTheDocument();
      expect(auth.logout).not.toHaveBeenCalled();
      expect(getQueuedOperations('u1')).toHaveLength(2);

      await waitFor(() => expect(window.history.state?.modal).toBeUndefined());
      await wyloguj(user);
      await waitFor(() => expect(okno()).toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: 'Wyloguj i usuń' }));
      expect(auth.logout).toHaveBeenCalledTimes(1);
    });

    it('z edycjami w kolejce wymienia jedno i drugie', async () => {
      const user = await otworzZeZmianami();
      setOffline(true);
      niewyslana();
      await wylogujZPaska(user);
      expect(okno()).toHaveTextContent('Zmiana transakcji zapisana offline nie została jeszcze wysłana');
      expect(okno()).toHaveTextContent('W kolejce „Do rozliczenia” są niezatwierdzone zmiany');
    });

    it('stare reguły z urządzenia: pyta i mówi, co przepadnie (#215)', async () => {
      const user = userEvent.setup();
      localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify([
        { keyword: 'orlen', kategoria: 'Transport' }, { keyword: 'bp', kategoria: 'Transport' },
      ]));
      renderApp();
      await screen.findByText('Transakcje (3)');
      await wylogujZPaska(user);
      const pytanieORegulach = screen.getByRole('dialog', { name: 'Wylogować się i usunąć dane z tego urządzenia?' });
      expect(pytanieORegulach).toHaveTextContent('Reguły rozpoznawania z tego urządzenia (2) nie zostały przeniesione');
      expect(pytanieORegulach).not.toHaveTextContent('offline');
      await user.click(screen.getByRole('button', { name: 'Zostań' }));
      expect(auth.logout).not.toHaveBeenCalled();
      expect(localStorage.getItem(RULES_STORAGE_KEY)).not.toBeNull();
    });

    it('sieć wraca przy otwartym pytaniu: najpierw „są właśnie wysyłane", potem zwykłe pytanie', async () => {
      const user = userEvent.setup();
      let zwolnij;
      api.processOfflineOperation.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
      renderApp();
      await screen.findByText('Transakcje (3)');
      setOffline(true);
      niewyslana();
      await wylogujZPaska(user);
      expect(okno()).toHaveTextContent('nie została jeszcze wysłana');
      setOffline(false);
      await waitFor(() => expect(okno()).toHaveTextContent('Zmiana transakcji jest właśnie wysyłana i mogła jeszcze nie dotrzeć.'));
      await act(async () => { zwolnij({ success: true }); });
      const zwykle = await screen.findByRole('dialog', { name: 'Wylogować się?' });
      expect(zwykle).toHaveTextContent('Zmiany zapisane offline nie czekają już na wysłanie. Nic nie przepadnie.');
      expect(pytanie()).not.toBeInTheDocument();
      await user.click(within(zwykle).getByRole('button', { name: 'Wyloguj' }));
      expect(auth.logout).toHaveBeenCalledTimes(1);
    });

    it('trwa zapis budżetu albo ustawień: mówi o nim, a gdy się skończy, niczego nie straszy (#280)', async () => {
      const user = userEvent.setup();
      renderApp();
      await screen.findByText('Transakcje (3)');
      let zwolnij;
      const zapis = naCzasZapisu(() => new Promise(ok => { zwolnij = ok; }), { zapis: true });
      await wylogujZPaska(user);
      const pytanieOZapis = screen.getByRole('dialog', { name: 'Wylogować się?' });
      expect(pytanieOZapis).toHaveTextContent('Trwa zapis, który mógł jeszcze nie dotrzeć. Wylogowanie przerwie wysyłanie');
      expect(within(pytanieOZapis).getByRole('button', { name: 'Wyloguj' })).toBeInTheDocument();
      await act(async () => { zwolnij(); await zapis; });
      // Nie wiadomo, czy się udał, więc ani straszenia, ani obietnicy.
      expect(pytanieOZapis).not.toHaveTextContent(/Trwa zapis|przepadnie|offline/);
      await user.click(within(pytanieOZapis).getByRole('button', { name: 'Wyloguj' }));
      expect(auth.logout).toHaveBeenCalledTimes(1);
    });

    it('wysyłana zmiana nie jest opisana jako offline, a zapis obok jest wymieniony osobno (#280)', async () => {
      const user = userEvent.setup();
      api.processOfflineOperation.mockReturnValue(new Promise(() => {}));
      niewyslana();
      niewyslana();
      renderApp();
      await screen.findByText('Transakcje (2)');
      let zwolnij;
      const zapis = naCzasZapisu(() => new Promise(ok => { zwolnij = ok; }), { zapis: true });
      await wylogujZPaska(user);
      expect(okno()).toHaveTextContent('Zmiany transakcji (2) są właśnie wysyłane i mogły jeszcze nie dotrzeć. Trwa zapis, który mógł jeszcze nie dotrzeć.');
      expect(okno()).not.toHaveTextContent('offline');
      await act(async () => { zwolnij(); await zapis; });
    });

    it('zmiany innego konta nie wywołują pytania', async () => {
      const user = userEvent.setup();
      niewyslana('u2');
      renderApp();
      await screen.findByText('Transakcje (3)');
      await wylogujZPaska(user);
      expect(auth.logout).toHaveBeenCalledTimes(1);
    });
  });

  describe('koniec sesji bez „Wyloguj" (#214)', () => {
    const zaloguj = (id) => act(() => { auth.user = id && { id, email: `${id}@test` }; auth.powiadom(); });
    const powloka = () => screen.getByLabelText('edycja').closest('[inert]');

    it('zmiany w kolejce zostają pod oknem logowania i wracają po zalogowaniu na to samo konto', async () => {
      await otworzZeZmianami();
      const pobran = api.getAllData.mock.calls.length;
      zaloguj(null);
      expect(screen.getByRole('button', { name: 'Zaloguj się' })).toBeInTheDocument();
      expect(screen.getByText(/Niezatwierdzone zmiany w kolejce czekają/)).toBeInTheDocument();
      expect(powloka()).toHaveClass('invisible');
      nietkniete();
      // Bez sesji nic nie jest pobierane ani wysyłane, także po powrocie sieci.
      setOffline(true);
      setOffline(false);
      expect(api.getAllData).toHaveBeenCalledTimes(pobran);

      zaloguj('u1');
      expect(screen.queryByRole('button', { name: 'Zaloguj się' })).not.toBeInTheDocument();
      expect(powloka()).toBeNull();
      nietkniete();
      await waitFor(() => expect(api.getAllData).toHaveBeenCalledTimes(pobran + 1));
    });

    it('czySesjaTrwa: nie bez sesji i nie po zmianie konta, tak po powrocie', async () => {
      await otworzZeZmianami();
      const { czySesjaTrwa } = kolejka;
      expect(czySesjaTrwa()).toBe(true);
      zaloguj(null);
      expect(czySesjaTrwa()).toBe(false);
      zaloguj('u1');
      expect(czySesjaTrwa()).toBe(true);
      zaloguj(null);
      zaloguj('u2');
      expect(czySesjaTrwa()).toBe(false);
      await waitFor(() => expect(kolejka.czySesjaTrwa()).toBe(true));
    });

    it('zalogowanie na inne konto czyści wszystko', async () => {
      await otworzZeZmianami();
      zaloguj(null);
      zaloguj('u2');
      expect(await screen.findByLabelText('edycja')).toHaveValue('');
      zaloguj(null); // nowe konto nie ma zmian — nic nie zostaje w pamięci
      expect(screen.queryByLabelText('edycja')).not.toBeInTheDocument();
    });

    it('bez zmian jest zwykły ekran logowania', async () => {
      renderApp(KOLEJKA);
      await screen.findByLabelText('edycja');
      const { czySesjaTrwa } = kolejka;
      expect(czySesjaTrwa()).toBe(true);
      zaloguj(null);
      expect(czySesjaTrwa()).toBe(false); // odmontowana od razu, bez blokady
      expect(screen.queryByLabelText('edycja')).not.toBeInTheDocument();
      expect(screen.queryByText(/czekają/)).not.toBeInTheDocument();
    });

    it('po „Wyloguj" zmiany nie zostają w pamięci', async () => {
      const user = await otworzZeZmianami();
      auth.logout.mockImplementation(() => { auth.user = null; auth.powiadom(); });
      await wylogujZPaska(user);
      await user.click(screen.getByRole('button', { name: 'Porzuć' }));
      expect(screen.getByRole('button', { name: 'Zaloguj się' })).toBeInTheDocument();
      expect(screen.queryByLabelText('edycja')).not.toBeInTheDocument();
      expect(screen.queryByText(/czekają/)).not.toBeInTheDocument();
    });
  });

  it('chwilowy brak sieci nie zamyka kolejki ze zmianami', async () => {
    await otworzZeZmianami();
    setOffline(true);
    nietkniete();
    const pobran = api.getAllData.mock.calls.length;
    setOffline(false);
    await waitFor(() => expect(api.getAllData).toHaveBeenCalledTimes(pobran + 1));
    nietkniete();
  });

  it('wpis historii dodany poza routerem nie omija strażnika', async () => {
    renderApp();
    await screen.findByText('Transakcje (3)');
    // Tak supabase-js czyści token z adresu.
    act(() => { window.location.hash = '#x'; });
    await waitFor(() => expect(window.history.state?.idx).toBeGreaterThan(0));
    const user = userEvent.setup();
    await user.click(pasek().getByRole('link', { name: 'Do rozliczenia' }));
    await user.click(await screen.findByText('edytuj kolejkę'));
    act(() => window.history.back());
    await waitFor(() => expect(pytanie()).toBeInTheDocument());
    await waitFor(() => expect(adres()).toBe(KOLEJKA));
  });
});
