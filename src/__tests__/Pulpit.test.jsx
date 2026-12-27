import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider } from 'react-router/dom';

// Pulpit (#285) w całej aplikacji: te same dane co Miesiąc, każdy kafelek z własnym błędem.
const user = vi.hoisted(() => ({ id: 'u1', email: 'a@test' }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user, isAuthenticated: true, isLoading: false, isRecoveringPassword: false, logout: vi.fn() }),
}));
vi.mock('../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), realtime: { setAuth: async () => {} } } };
});
vi.mock('../services/api', () => ({
  getAllData: vi.fn(),
  getBudgets: vi.fn(),
  getAvailableYears: async () => [2026],
  getUserProfile: async () => ({ household_id: 'h1' }),
  getLicznikKolejki: vi.fn(),
}));
vi.mock('../services/energia', () => ({ getMiesieczne: vi.fn(), getStanDanych: vi.fn(), dzis: () => '2026-12-20' }));
vi.mock('../components/CategoryCharts', () => ({ default: () => null }));

import * as api from '../services/api';
import * as energia from '../services/energia';
import { oglosZmiany } from '../lib/zmianyDanych';
import { ToastProvider } from '../contexts/ToastContext';
import { trasy } from '../nawigacja/trasy';
import { utworzRouter } from '../nawigacja/router';

const tx = (id, kwota, typ = 'Wydatek', kategoria = 'Jedzenie') => ({ id, data: '2026-12-02', typ, kwota, kategoria, podkategoria: null, osoba: 'A', komentarz: null });
const slowniki = { kategorie: { Wydatek: { Jedzenie: [] }, Przychód: {} }, osoby: ['A'] };
const TRANSAKCJE = [tx('1', 300), tx('2', 100, 'Wydatek', 'Transport'), tx('3', 1000, 'Przychód')];
const odczyt = (miesiac, pobor, inne = {}) => ({
  miesiac, zrodlo: 'licznik_godzinowy', pobor_bil_kwh: pobor, oddanie_bil_kwh: 50, kompletnosc_bil_proc: 100,
  ogrzewanie_kwh: 100, cwu_kwh: 20, dni_miesiaca: 30, dni_ogrzewanie: 30, dni_cwu: 30, ...inne,
});
const MIESIECZNE = [odczyt('2025-11-01', 400), odczyt('2026-11-01', 300, { dni_cwu: 25 }), odczyt('2026-12-01', 99, { kompletnosc_bil_proc: 60 })];
const stan = (licznik, pompa) => [{ zrodlo: 'eLicznik', do: licznik }, { zrodlo: 'Aquarea', do: pompa }, { zrodlo: 'Pogoda', do: null }];

let router;
const otworz = (adres = '/') => {
  window.history.pushState(null, '', adres);
  router = utworzRouter(trasy);
  return render(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
};
const kafelek = (tytul) => screen.getByRole('region', { name: tytul });
const tekst = (tytul) => kafelek(tytul).textContent.replace(/\s+/g, ' ');
const maTekst = (tytul, wzor) => waitFor(() => expect(tekst(tytul)).toMatch(wzor));
const siec = (jest) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(jest);
  act(() => { window.dispatchEvent(new Event(jest ? 'online' : 'offline')); });
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z'), toFake: ['Date'] });
  api.getAllData.mockReset().mockResolvedValue({ transakcje: TRANSAKCJE, ...slowniki });
  api.getBudgets.mockReset().mockResolvedValue([{ kategoria: 'Jedzenie', limit: 600, zakres: 'yearly', miesiac: null, rok: 2026 }]);
  api.getLicznikKolejki.mockReset().mockImplementation(async (zakres) => (zakres ? 2 : 5));
  energia.getMiesieczne.mockReset().mockResolvedValue(MIESIECZNE);
  energia.getStanDanych.mockReset().mockResolvedValue(stan('2026-12-18', '2026-12-17'));
});
afterEach(() => {
  cleanup();
  router?.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Pulpit', () => {
  it('liczby bieżącego miesiąca, kolejki i ostatniego pełnego miesiąca prądu', async () => {
    otworz();
    await maTekst('Wydatki', /grudzień 2026400,00 złPrzychody: 1000,00 złBudżet: 50% \(300,00 zł z 600,00 zł/);
    await maTekst('Wydatki', /2 operacje z tego miesiąca czekają na rozliczenie — sumy są niepełne/);
    await maTekst('Do rozliczenia', /5 operacjiw tym z bieżącego miesiąca: 2/);
    await maTekst('Prąd', /listopad 2026300 kWhpobór z sieci, rok temu 400 kWh \(-25%\)Oddanie50 kWhPompa ciepła120 kWh/);
    expect(tekst('Prąd')).toMatch(/Pompa: dane z 25 z 30 dni\.Dane: licznik do 18\.12\.2026, pompa do 17\.12\.2026\./);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.getAllData).toHaveBeenCalledTimes(1);
    expect(within(kafelek('Wydatki')).getByRole('link')).toHaveAttribute('href', '/wydatki/miesiac/2026-12');
  });

  it('po obejrzeniu innego miesiąca nadal bieżący, a Miesiąc wraca do oglądanego', async () => {
    api.getAllData.mockImplementation(async (m) => ({ transakcje: m === 12 ? TRANSAKCJE : [tx('9', 7)], ...slowniki }));
    otworz('/wydatki/miesiac/2026-03');
    await screen.findByText('Transakcje (1)');
    await act(() => router.navigate('/pulpit'));
    await maTekst('Wydatki', /grudzień 2026400,00 zł/);
    const pasek = within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));
    await userEvent.click(pasek.getByRole('link', { name: 'Miesiąc' }));
    expect(await screen.findByText('Transakcje (1)')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/wydatki/miesiac/2026-03');
  });

  it.each([
    ['Wydatki', () => api.getAllData, /Nie udało się wczytać tego miesiąca/, /400,00 zł/],
    ['Do rozliczenia', () => api.getLicznikKolejki, /Nie udało się pobrać liczby operacji/, /5 operacji/],
    ['Prąd', () => energia.getMiesieczne, /Nie udało się wczytać danych o prądzie/, /300 kWh/],
  ])('błąd kafelka %s nie psuje reszty, ponowienie go wczytuje', async (tytul, fn, komunikat, liczba) => {
    fn().mockRejectedValueOnce(new Error('500'));
    otworz();
    await maTekst(tytul, komunikat);
    expect(tekst(tytul)).not.toMatch(liczba);
    for (const [inny, wzor] of [['Wydatki', /400,00 zł/], ['Do rozliczenia', /5 operacji/], ['Prąd', /300 kWh/]]) {
      if (inny !== tytul) await maTekst(inny, wzor);
    }
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await userEvent.click(within(kafelek(tytul)).getByRole('button', { name: 'Spróbuj ponownie' }));
    await maTekst(tytul, liczba);
  });

  it('bez limitów i licznika suma ma zastrzeżenie', async () => {
    api.getBudgets.mockRejectedValueOnce(new Error('500'));
    api.getLicznikKolejki.mockRejectedValueOnce(new Error('500'));
    otworz();
    await maTekst('Wydatki', /400,00 zł.*Nie udało się pobrać limitów budżetów i liczby operacji do rozliczenia\. Sumy mogą być niepełne\./);
    await userEvent.click(within(kafelek('Wydatki')).getByRole('button', { name: 'Spróbuj ponownie' }));
    await maTekst('Wydatki', /Budżet: 50%/);
    await waitFor(() => expect(tekst('Wydatki')).not.toMatch(/Nie udało się/));
    expect(api.getAllData).toHaveBeenCalledTimes(1);
  });

  it('utrata sieci: wydatki zostają z dopiskiem, reszta mówi o sieci; po powrocie wraca', async () => {
    otworz();
    await maTekst('Wydatki', /400,00 zł/);
    await maTekst('Prąd', /300 kWh/);
    siec(false);
    expect(tekst('Wydatki')).toMatch(/400,00 zł.*Dane mogą być nieaktualne\. Brak połączenia z internetem\./);
    expect(tekst('Prąd')).toMatch(/Te dane wymagają sieci/);
    expect(tekst('Do rozliczenia')).toMatch(/Ta liczba wymaga sieci/);
    expect(within(kafelek('Prąd')).queryByRole('link')).not.toBeInTheDocument();
    siec(true);
    await maTekst('Prąd', /300 kWh/);
    await maTekst('Do rozliczenia', /5 operacji/);
  });

  it('start bez sieci: bez zer i bez pytania serwera', async () => {
    siec(false);
    otworz();
    await maTekst('Wydatki', /Nie udało się wczytać tego miesiąca\. Brak połączenia z internetem\./);
    expect(tekst('Wydatki')).not.toMatch(/0,00/);
    expect(api.getAllData).not.toHaveBeenCalled();
    expect(energia.getMiesieczne).not.toHaveBeenCalled();
  });

  it('pusty miesiąc, pusta kolejka i brak danych o prądzie: zdania zamiast zer', async () => {
    api.getAllData.mockResolvedValue({ transakcje: [], ...slowniki });
    api.getLicznikKolejki.mockResolvedValue(0);
    energia.getMiesieczne.mockResolvedValue([]);
    energia.getStanDanych.mockResolvedValue(stan(null, null));
    otworz();
    await maTekst('Wydatki', /W tym miesiącu nie ma jeszcze żadnych transakcji/);
    await maTekst('Do rozliczenia', /Nic nie czeka na rozliczenie/);
    await maTekst('Prąd', /Nie ma jeszcze danych o prądzie/);
    expect(document.querySelector('main').textContent).not.toMatch(/0,00|0 kWh|0 operacji/);
  });

  it('nieświeże odczyty i niepełny miesiąc są oznaczone', async () => {
    energia.getMiesieczne.mockResolvedValue([odczyt('2026-11-01', 99, { kompletnosc_bil_proc: 60 })]);
    energia.getStanDanych.mockResolvedValue(stan('2026-11-18', '2026-12-17'));
    otworz();
    await maTekst('Prąd', /Nie ma jeszcze miesiąca z kompletem odczytów.*Dane nie są świeże: licznik do 18\.11\.2026/);
    expect(tekst('Prąd')).not.toMatch(/99 kWh/);
  });

  it('zmiana na innym urządzeniu odświeża wydatki, a powrót do aplikacji także prąd', async () => {
    otworz();
    await maTekst('Wydatki', /400,00 zł/);
    await maTekst('Prąd', /300 kWh/);
    api.getAllData.mockResolvedValue({ transakcje: [tx('1', 55)] });
    await act(async () => { oglosZmiany(['transakcje']); });
    await maTekst('Wydatki', /55,00 zł/);
    expect(energia.getMiesieczne).toHaveBeenCalledTimes(1);
    energia.getMiesieczne.mockResolvedValue([odczyt('2026-11-01', 310)]);
    await act(async () => { oglosZmiany(['energia']); });
    await maTekst('Prąd', /310 kWh/);
  });
});
