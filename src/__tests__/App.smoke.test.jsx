import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider } from 'react-router/dom';

// Test dymny złożenia App z hooków i komponentów: zalogowany użytkownik,
// API zamockowane, offline wyłączony.

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@test' },
    isAuthenticated: true,
    isLoading: false,
    isRecoveringPassword: false,
    logout: vi.fn(),
  }),
}));

vi.mock('../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: vi.fn() } };
});

vi.mock('../services/api', () => ({
  getAllData: vi.fn(),
  getBudgets: vi.fn().mockResolvedValue([]),
  getAvailableYears: vi.fn().mockResolvedValue([2026]),
  getUserProfile: vi.fn().mockResolvedValue({ household_id: 'h1' }),
  addTransakcja: vi.fn(),
  updateTransakcja: vi.fn(),
  deleteTransakcja: vi.fn(),
  getLicznikKolejki: vi.fn().mockResolvedValue(0),
}));

// Widok kolejki ma własne testy — tu tylko jego wpięcie w App.
vi.mock('../components/YearlySummary', () => ({ default: ({ year }) => <p>podsumowanie {year}</p> }));
vi.mock('../components/kolejka/Kolejka', () => ({
  default: ({ onDirtyChange }) => (
    <div>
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
import { ToastProvider } from '../contexts/ToastContext';
import { trasy } from '../nawigacja/trasy';
import { utworzRouter } from '../nawigacja/router';
import { getCurrentMonth } from '../utils/calculations';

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
const renderApp = (adres = '/') => {
  window.history.pushState(null, '', adres);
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
    expect(api.addTransakcja).toHaveBeenCalledWith(expect.objectContaining({ kwota: 12, kategoria: 'Transport', osoba: 'Paweł' }));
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
    await waitFor(() => expect(api.deleteTransakcja).toHaveBeenCalledWith('t1'));
  });

  it('kolejka: licznik w paskach i baner niepełnych sum miesiąca', async () => {
    api.getLicznikKolejki.mockImplementation(async (zakres) => (zakres ? 2 : 5));
    renderApp();
    await screen.findByText('Transakcje (3)');
    expect(await screen.findByText(/2 operacji z tego miesiąca czeka na rozliczenie — sumy są niepełne/)).toBeInTheDocument();
    expect(pasek().getByRole('link', { name: 'Do rozliczenia (5)' })).toBeInTheDocument();
    expect(dolny().getByRole('link', { name: 'Do rozliczenia (5)' })).toBeInTheDocument();
  });
});

describe('App — adresy i historia', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    api.getAllData.mockResolvedValue(dane());
    api.getLicznikKolejki.mockResolvedValue(0);
  });

  it.each(['/', '/nieznany', '/prad/pulpit', '/wydatki/miesiac', '/wydatki/miesiac/2026-13', '/wydatki/miesiac/abc'])(
    '%s → bieżący miesiąc', async (start) => {
      renderApp(start);
      await screen.findByText('Transakcje (3)');
      expect(adres()).toBe(`/wydatki/miesiac/${okres}`);
      expect(document.title).toBe('Miesiąc · Budżet Domowy');
    });

  it('wejście wprost na adres (odświeżenie) otwiera ten sam widok i okres', async () => {
    renderApp('/wydatki/miesiac/2025-03');
    await screen.findByText('Transakcje (3)');
    expect(adres()).toBe('/wydatki/miesiac/2025-03');
    expect(api.getAllData).toHaveBeenCalledWith(3, 2025);
    expect(screen.getByRole('button', { name: /marzec 2025 — wróć do bieżącego miesiąca/ })).toBeInTheDocument();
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

  it('offline: pozycje bez sieci wyszarzone, wejście z adresu pokazuje komunikat', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderApp('/wydatki/budzety');
    expect(await screen.findByText('Niedostępne offline')).toBeInTheDocument();
    expect(pasek().getByRole('link', { name: 'Budżety — niedostępne offline' })).toHaveAttribute('aria-disabled', 'true');
    expect(pasek().getByRole('link', { name: 'Miesiąc' })).toHaveAttribute('href');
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

  it('chwilowy brak sieci nie zamyka kolejki ze zmianami', async () => {
    await otworzZeZmianami();
    setOffline(true);
    nietkniete();
    setOffline(false);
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
