import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getBudgets: vi.fn(),
  getAllBudgetsForYear: vi.fn(),
  getLicznikKolejki: vi.fn(),
  getTransakcjeForYear: vi.fn(),
  getAvailableYears: vi.fn(),
}));
vi.mock('../../utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import * as api from '../../services/api';
import { odroczone } from '../../test/odroczone';
import { useBudgets } from '../useBudgets';
import { useBudzetyRoku } from '../useBudzetyRoku';
import { useKolejkaLicznik } from '../useKolejkaLicznik';
import { useYearlyData } from '../useYearlyData';

// Odpowiedzi w odwróconej kolejności poza widokiem Miesiąc (#213).
const GRUDZIEN = { month: 12, year: 2026 };
const LISTOPAD = { month: 11, year: 2026 };

beforeEach(() => vi.clearAllMocks());

describe('useBudgets', () => {
  let zapytania;
  beforeEach(() => { zapytania = odroczone(api.getBudgets); });

  it('spóźnione budżety poprzedniego miesiąca są pomijane', async () => {
    const { result, rerender } = renderHook(useBudgets, { initialProps: GRUDZIEN });
    rerender(LISTOPAD);
    await act(async () => zapytania.oddaj('11/2026', ['lis']));
    await act(async () => zapytania.oddaj('12/2026', ['gru']));
    expect(result.current.budgets).toEqual(['lis']);
  });

  it('nieudane pobranie nie zostawia budżetów poprzedniego miesiąca', async () => {
    const { result, rerender } = renderHook(useBudgets, { initialProps: GRUDZIEN });
    await act(async () => zapytania.oddaj('12/2026', ['gru']));
    rerender(LISTOPAD);
    await act(async () => zapytania.odrzuc('11/2026'));
    expect(result.current.budgets).toEqual([]);
  });

  it('refresh sprzed zmiany miesiąca pobiera wybrany miesiąc', async () => {
    const { result, rerender } = renderHook(useBudgets, { initialProps: GRUDZIEN });
    const stary = result.current.refresh;
    rerender(LISTOPAD);
    act(() => { stary(); });
    expect(zapytania.klucze()).toEqual(['12/2026', '11/2026', '11/2026']);
  });
});

describe('useBudzetyRoku', () => {
  let zapytania;
  beforeEach(() => { zapytania = odroczone(api.getAllBudgetsForYear); });

  it('spóźnione budżety innego roku są pomijane i nie kończą ładowania', async () => {
    const { result, rerender } = renderHook(useBudzetyRoku, { initialProps: 2026 });
    rerender(2025);
    await act(async () => zapytania.oddaj('2026', ['2026']));
    expect(result.current).toMatchObject({ budzety: [], isLoading: true });
    await act(async () => zapytania.oddaj('2025', ['2025']));
    expect(result.current).toMatchObject({ budzety: ['2025'], isLoading: false, blad: false });
  });

  it('błąd pobrania jest zgłaszany, a ponowienie go kasuje', async () => {
    const { result } = renderHook(useBudzetyRoku, { initialProps: 2026 });
    await act(async () => zapytania.odrzuc('2026'));
    expect(result.current).toMatchObject({ budzety: [], isLoading: false, blad: true });
    act(() => { result.current.refresh(); });
    await act(async () => zapytania.oddaj('2026', ['b']));
    expect(result.current).toMatchObject({ budzety: ['b'], isLoading: false, blad: false });
  });
});

describe('useKolejkaLicznik', () => {
  it('spóźniony licznik poprzedniego miesiąca nie trafia pod wybrany', async () => {
    const czekajace = {};
    api.getLicznikKolejki.mockImplementation((zakres) =>
      zakres ? new Promise(ok => { czekajace[zakres.od] = ok; }) : Promise.resolve(9));
    const { result, rerender } = renderHook(useKolejkaLicznik, { initialProps: GRUDZIEN });
    rerender(LISTOPAD);
    await act(async () => czekajace['2026-11-01'](1));
    await act(async () => czekajace['2026-12-01'](7));
    expect(result.current).toMatchObject({ wszystkie: 9, wMiesiacu: 1 });
    // Do czasu odpowiedzi licznik miesiąca jest nieznany, łączny zostaje.
    rerender(GRUDZIEN);
    expect(result.current).toMatchObject({ wszystkie: 9, wMiesiacu: null });
  });
});

describe('useYearlyData', () => {
  const tx = (rok, kwota) => [{ id: `${rok}`, data: `${rok}-01-15`, typ: 'Wydatek', kwota, kategoria: 'Jedzenie', osoba: 'Osoba A' }];
  let zapytania;
  beforeEach(() => {
    zapytania = odroczone(api.getTransakcjeForYear);
    api.getAvailableYears.mockResolvedValue([2026, 2025, 2024, 2023]);
  });

  it('spóźniony rok nie zmienia sum, a żaden render nie łączy roku z danymi innego', async () => {
    const rendery = [];
    const { result, rerender } = renderHook((rok) => {
      const d = useYearlyData(rok);
      rendery.push({ rok, isLoading: d.isLoading, suma: d.totalExpenses });
      return d;
    }, { initialProps: 2026 });
    await act(async () => { zapytania.oddaj('2026', tx(2026, 6)); zapytania.oddaj('2025', []); });
    rerender(2025);
    rerender(2024);
    await act(async () => {
      zapytania.oddaj('2024', tx(2024, 4)); // poprzedni rok dla 2025
      zapytania.oddaj('2024', tx(2024, 4)); // rok bazowy 2024
      zapytania.oddaj('2023', []);
    });
    await act(async () => zapytania.oddaj('2025', tx(2025, 5)));
    expect(result.current).toMatchObject({ isLoading: false, totalExpenses: 4 });
    expect(rendery.filter(r => !r.isLoading && r.suma !== r.rok - 2020)).toEqual([]);
  });

  it('porównanie: spóźniony rok pominięty, żaden render nie podpisuje danych innym rokiem', async () => {
    const rendery = [];
    const { result } = renderHook(() => {
      const d = useYearlyData(2026);
      rendery.push({ rok: d.compareYear, isLoading: d.isLoadingCompare, suma: d.compareTotalExpenses });
      return d;
    });
    await act(async () => { zapytania.oddaj('2026', []); zapytania.oddaj('2025', []); });
    act(() => result.current.setCompareYear(2025));
    act(() => result.current.setCompareYear(2024));
    await act(async () => zapytania.oddaj('2024', tx(2024, 4)));
    await act(async () => zapytania.oddaj('2025', tx(2025, 5)));
    expect(result.current).toMatchObject({ compareYear: 2024, isLoadingCompare: false, compareTotalExpenses: 4 });
    act(() => result.current.setCompareYear(2023));
    expect(rendery.filter(r => r.rok && !r.isLoading && r.suma !== r.rok - 2020)).toEqual([]);
  });

  it('zmiana roku bazowego w trakcie porównania nie zostawia porównania w ładowaniu', async () => {
    const { result, rerender } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => { zapytania.oddaj('2026', []); zapytania.oddaj('2025', []); });
    act(() => result.current.setCompareYear(2024));
    rerender(2025);
    expect(result.current).toMatchObject({ compareYear: null, isLoadingCompare: false });
  });
});
