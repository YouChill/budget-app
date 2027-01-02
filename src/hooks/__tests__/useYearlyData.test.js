import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getTransakcjeForYear: vi.fn(),
  getAvailableYears: vi.fn(),
}));

import * as api from '../../services/api';
import { pobranaOd } from '../../lib/chwilaPytania';
import { uniewaznij, wersjaDanych, zapisz } from '../../lib/pamiecRoku';
import { useYearlyData } from '../useYearlyData';

const mkTx = (id, month, typ, kwota, kategoria = 'Jedzenie', osoba = 'Jan') => ({
  id: String(id),
  data: `2026-${String(month).padStart(2, '0')}-15`,
  typ,
  kwota,
  kategoria,
  osoba,
});

describe('useYearlyData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getAvailableYears.mockResolvedValue([2026, 2025, 2024]);
  });

  it('niewysłane zmiany liczą się do sum roku, którego dotyczą (#243)', async () => {
    api.getTransakcjeForYear.mockImplementation(async year => (year === 2026 ? [mkTx(1, 1, 'Wydatek', 100), mkTx(2, 2, 'Wydatek', 50)] : []));
    const op = (action, payload) => ({ id: action, action, payload });
    const zmiany = {
      operacje: [
        op('addTransakcja', { transakcja: mkTx('n', 3, 'Wydatek', 7) }),
        op('addTransakcja', { transakcja: { ...mkTx('p', 3, 'Przychód', 30), data: '2025-03-15' } }),
        op('updateTransakcja', { id: '1', transakcja: { ...mkTx(1, 1, 'Wydatek', 120), zmienione: ['kwota'] } }),
        op('deleteTransakcja', { id: '2' }),
      ],
      wyslane: [],
    };
    const { result } = renderHook(() => useYearlyData(2026, zmiany));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.totalExpenses).toBe(127);
    expect(result.current.totalIncome).toBe(0);
    await waitFor(() => expect(result.current.prevYearData.map(t => t.id)).toEqual(['p']));
  });

  it('rok z pamięci nowszy niż wysłana zmiana nie wraca do starej kwoty, a starszy ją dostaje (#243)', () => {
    api.getTransakcjeForYear.mockReturnValue(new Promise(() => {}));
    const wyslana = { op: { id: 'o', action: 'updateTransakcja', payload: { id: '1', transakcja: { ...mkTx(1, 1, 'Wydatek', 110), zmienione: ['kwota'] } } }, czas: 2000 };
    const suma = (kwota, od) => {
      sessionStorage.clear();
      zapisz(undefined, 2026, pobranaOd([mkTx(1, 1, 'Wydatek', kwota)], od), wersjaDanych());
      const zmiany = { operacje: [], wyslane: [wyslana] };
      const { result, unmount } = renderHook(() => useYearlyData(2026, zmiany));
      const { totalExpenses } = result.current;
      unmount();
      return totalExpenses;
    };
    expect(suma(200, 3000)).toBe(200);
    expect(suma(100, 1000)).toBe(110);
    sessionStorage.clear();
  });

  it('ładuje dane bieżącego i poprzedniego roku oraz listę lat', async () => {
    api.getTransakcjeForYear.mockImplementation(year => {
      if (year === 2026) return Promise.resolve([mkTx(1, 1, 'Przychód', 1000)]);
      if (year === 2025) return Promise.resolve([mkTx(2, 1, 'Przychód', 500)]);
      return Promise.resolve([]);
    });

    const { result } = renderHook(() => useYearlyData(2026));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.availableYears).toEqual([2026, 2025, 2024]);
    expect(result.current.totalIncome).toBe(1000);
    expect(result.current.monthlyData).toHaveLength(12);
  });

  it('oblicza YoY na podstawie danych z poprzedniego roku', async () => {
    api.getTransakcjeForYear.mockImplementation(year => {
      if (year === 2026) return Promise.resolve([mkTx(1, 1, 'Przychód', 1000)]);
      if (year === 2025) return Promise.resolve([mkTx(2, 1, 'Przychód', 500)]);
      return Promise.resolve([]);
    });
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.yoyIncome.change).toBe(500);
    expect(result.current.yoyIncome.percent).toBe(100);
  });

  it('oblicza totalBalance i avgMonthlyExpense', async () => {
    api.getTransakcjeForYear.mockImplementation(year => {
      if (year === 2026) return Promise.resolve([
        mkTx(1, 1, 'Przychód', 1200),
        mkTx(2, 1, 'Wydatek', 600),
      ]);
      return Promise.resolve([]);
    });
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.totalIncome).toBe(1200);
    expect(result.current.totalExpenses).toBe(600);
    expect(result.current.totalBalance).toBe(600);
    expect(result.current.avgMonthlyExpense).toBe(50);
  });

  it('ustawia puste tablice gdy fetch się nie powiedzie', async () => {
    api.getTransakcjeForYear.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.yearData).toEqual([]);
    expect(result.current.prevYearData).toEqual([]);
  });

  it('nie pobiera compareData dopóki compareYear jest null', async () => {
    api.getTransakcjeForYear.mockResolvedValue([]);
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.compareYear).toBeNull();
    expect(result.current.compareChartData).toEqual([]);
    expect(result.current.categoryCompareTable).toEqual([]);
    // Pierwszy fetch: rok bieżący + poprzedni = 2 wywołania
    expect(api.getTransakcjeForYear).toHaveBeenCalledTimes(2);
  });

  it('pobiera compareData po ustawieniu compareYear i buduje compareChartData', async () => {
    api.getTransakcjeForYear.mockImplementation(year => {
      if (year === 2026) return Promise.resolve([mkTx(1, 2, 'Wydatek', 300)]);
      if (year === 2024) return Promise.resolve([mkTx(2, 2, 'Wydatek', 200)]);
      return Promise.resolve([]);
    });
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    act(() => {
      result.current.setCompareYear(2024);
    });

    await waitFor(() => {
      expect(result.current.compareTotalExpenses).toBe(200);
    });
    expect(result.current.compareChartData).toHaveLength(12);
    const feb = result.current.compareChartData[1];
    expect(feb['Wydatki 2026']).toBe(300);
    expect(feb['Wydatki 2024']).toBe(200);
  });

  it('buduje categoryCompareTable z odpowiednim sortowaniem i zmianą', async () => {
    api.getTransakcjeForYear.mockImplementation(year => {
      if (year === 2026) return Promise.resolve([
        mkTx(1, 1, 'Wydatek', 500, 'Jedzenie'),
        mkTx(2, 1, 'Wydatek', 100, 'Transport'),
      ]);
      if (year === 2024) return Promise.resolve([
        mkTx(3, 1, 'Wydatek', 300, 'Jedzenie'),
        mkTx(4, 1, 'Wydatek', 50, 'Rozrywka'),
      ]);
      return Promise.resolve([]);
    });
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    act(() => {
      result.current.setCompareYear(2024);
    });
    await waitFor(() => {
      expect(result.current.compareTotalExpenses).toBe(350);
    });
    const table = result.current.categoryCompareTable;
    expect(table[0].name).toBe('Jedzenie');
    expect(table[0].base).toBe(500);
    expect(table[0].compare).toBe(300);
    expect(table[0].change).toBe(200);
    const rozrywka = table.find(r => r.name === 'Rozrywka');
    expect(rozrywka).toEqual({ name: 'Rozrywka', base: 0, compare: 50, change: -50 });
  });

  it('cumulativeSavings kumuluje różnicę przychody-wydatki po miesiącach', async () => {
    api.getTransakcjeForYear.mockImplementation(year => {
      if (year === 2026) return Promise.resolve([
        mkTx(1, 1, 'Przychód', 1000),
        mkTx(2, 1, 'Wydatek', 400),
        mkTx(3, 2, 'Przychód', 500),
        mkTx(4, 2, 'Wydatek', 200),
      ]);
      return Promise.resolve([]);
    });
    const { result } = renderHook(() => useYearlyData(2026));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.cumulativeSavings[0].savings).toBe(600);
    expect(result.current.cumulativeSavings[1].savings).toBe(900);
    expect(result.current.cumulativeSavings[11].savings).toBe(900);
  });

  describe('błędy i odświeżanie (#219, #220)', () => {
    const lata = (zle) => api.getTransakcjeForYear.mockImplementation(rok => (
      zle.includes(rok) ? Promise.reject(new Error('500')) : Promise.resolve([mkTx(rok, 1, 'Wydatek', rok - 2000)])));
    const uruchom = async () => {
      const { result } = renderHook(() => useYearlyData(2026));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      return result;
    };

    it('błąd roku bazowego: niewczytany; ponowienie go pobiera', async () => {
      lata([2026]);
      const result = await uruchom();
      expect(result.current).toMatchObject({ wczytany: false, blad: true, bladPoprzedniego: false });
      lata([]);
      act(() => result.current.odswiez());
      expect(result.current.isLoading).toBe(true);
      await waitFor(() => expect(result.current).toMatchObject({ wczytany: true, blad: false, totalExpenses: 26 }));
    });

    it('błąd poprzedniego i porównywanego roku jest oznaczony, a rok bazowy zostaje', async () => {
      lata([2025, 2024]);
      const result = await uruchom();
      expect(result.current).toMatchObject({ wczytany: true, blad: false, bladPoprzedniego: true, wczytanyPoprzedni: false, totalExpenses: 26 });
      act(() => result.current.setCompareYear(2024));
      await waitFor(() => expect(result.current.bladPorownania).toBe(true));
      expect(result.current).toMatchObject({ wczytanePorownanie: false, isLoadingCompare: false });
    });

    it('ponowienie poprzedniego roku i listy lat nie zasłania wczytanego roku', async () => {
      lata([2025]);
      api.getAvailableYears.mockRejectedValue(new Error('500'));
      const rendery = [];
      const { result } = renderHook(() => {
        const d = useYearlyData(2026);
        rendery.push(d.isLoading);
        return d;
      });
      await waitFor(() => expect(result.current).toMatchObject({ isLoading: false, bladPoprzedniego: true, bladLat: true }));
      expect(result.current.availableYears).toEqual([2026]);
      rendery.length = 0;

      let oddaj;
      api.getAvailableYears.mockReturnValue(new Promise(ok => { oddaj = ok; }));
      act(() => result.current.odswiez()); // przycisk w ostrzeżeniu
      await act(async () => {});
      api.getAvailableYears.mockClear();
      act(() => uniewaznij()); // zmiana z innego urządzenia
      await waitFor(() => expect(api.getAvailableYears).toHaveBeenCalled());
      await act(async () => oddaj([2026, 2025]));
      expect(result.current).toMatchObject({ bladLat: false, availableYears: [2026, 2025], bladPoprzedniego: true, totalExpenses: 26 });
      expect(rendery).not.toContain(true);
    });

    it('zmiany danych odświeżają otwarty rok raz, w tle; błąd zostawia dane', async () => {
      lata([]);
      const result = await uruchom();
      act(() => result.current.setCompareYear(2024));
      await waitFor(() => expect(result.current.compareTotalExpenses).toBe(24));
      api.getTransakcjeForYear.mockClear();
      api.getTransakcjeForYear.mockResolvedValue([mkTx(1, 1, 'Wydatek', 500)]);
      act(() => { uniewaznij(); uniewaznij(); uniewaznij(); });
      expect(result.current.isLoading).toBe(false);
      await waitFor(() => expect(result.current).toMatchObject({ totalExpenses: 500, compareTotalExpenses: 500 }));
      expect(api.getTransakcjeForYear.mock.calls.map(([r]) => r)).toEqual([2026, 2025, 2024]);

      api.getTransakcjeForYear.mockRejectedValue(new Error('500'));
      act(() => uniewaznij());
      await waitFor(() => expect(result.current.blad).toBe(true));
      expect(result.current).toMatchObject({ wczytany: true, isLoading: false, totalExpenses: 500 });
    });
  });

  it('resetuje compareYear przy zmianie roku bazowego', async () => {
    api.getTransakcjeForYear.mockResolvedValue([]);
    const { result, rerender } = renderHook(({ year }) => useYearlyData(year), {
      initialProps: { year: 2026 },
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    act(() => {
      result.current.setCompareYear(2024);
    });
    rerender({ year: 2025 });
    await waitFor(() => {
      expect(result.current.compareYear).toBeNull();
    });
  });
});
