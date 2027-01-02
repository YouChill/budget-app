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
import { ustawBezTokenu } from '../../lib/odswiezanieTokenu';
import { useDaneOkresu } from '../useDaneOkresu';
import { useBudgets } from '../useBudgets';
import { useBudzetyRoku } from '../useBudzetyRoku';
import { useKolejkaLicznik } from '../useKolejkaLicznik';
import { useYearlyData } from '../useYearlyData';

// Odpowiedzi w odwróconej kolejności poza widokiem Miesiąc (#213).
const GRUDZIEN = { month: 12, year: 2026 };
const LISTOPAD = { month: 11, year: 2026 };

beforeEach(() => vi.clearAllMocks());

describe('useDaneOkresu', () => {
  let zapytania;
  const uruchom = () => {
    const pobierz = vi.fn();
    zapytania = odroczone(pobierz);
    return renderHook((klucz) => useDaneOkresu({ klucz, pobierz: () => pobierz(klucz) }), { initialProps: 'A' });
  };
  const oddaj = (...a) => act(async () => zapytania.oddaj(...a));
  const odrzuc = (...a) => act(async () => zapytania.odrzuc(...a));

  it('bez tokenu (#258) od razu zgłasza błąd, bez pytania', async () => {
    ustawBezTokenu(true);
    const pobierz = vi.fn();
    const { result } = renderHook(() => useDaneOkresu({ klucz: 'A', pobierz }));
    await act(async () => {});
    ustawBezTokenu(false);
    expect(result.current).toMatchObject({ dane: undefined, isLoading: false, blad: true });
    expect(pobierz).not.toHaveBeenCalled();
  });

  it('spóźniony błąd A w trakcie ładowania B nie kończy ładowania', async () => {
    const { result, rerender } = uruchom();
    rerender('B');
    await odrzuc('A');
    expect(result.current).toMatchObject({ dane: undefined, isLoading: true, blad: false });
    await oddaj('B', 'b');
    expect(result.current).toMatchObject({ dane: 'b', isLoading: false, blad: false });
  });

  it('popraw: widać zmianę od razu, starsza odpowiedź jej nie cofa, a nowsza wchodzi (#269)', async () => {
    const { result } = uruchom();
    await oddaj('A', ['stare']);
    act(() => { result.current.refresh(); }); // pytanie sprzed zapisu
    act(() => { result.current.popraw(dane => [...dane, 'zapisane']); });
    expect(result.current).toMatchObject({ dane: ['stare', 'zapisane'], isLoading: true });
    expect(zapytania.klucze()).toEqual(['A', 'A']);
    await oddaj('A', ['stare']);
    expect(result.current.dane).toEqual(['stare', 'zapisane']);
    await oddaj('A', ['z serwera']);
    expect(result.current).toMatchObject({ dane: ['z serwera'], isLoading: false });
  });

  it('popraw po zmianie okresu nie rusza danych poprzedniego', async () => {
    const { result, rerender } = uruchom();
    await oddaj('A', ['a']);
    rerender('B');
    act(() => { result.current.popraw(dane => [...dane, 'b']); });
    rerender('A');
    expect(result.current.dane).toEqual(['a']);
  });

  it('błąd B zostaje, gdy potem przyjdzie odpowiedź albo błąd A', async () => {
    for (const spozniona of [() => oddaj('A', 'a'), () => odrzuc('A')]) {
      const { result, rerender, unmount } = uruchom();
      rerender('B');
      await odrzuc('B');
      await spozniona();
      expect(result.current).toMatchObject({ dane: undefined, isLoading: false, blad: true });
      unmount();
    }
  });

  it('A → B → A: odpowiedź B nie zabiera widocznych danych A', async () => {
    const { result, rerender } = uruchom();
    await oddaj('A', 'a');
    rerender('B');
    rerender('A');
    await oddaj('B', 'b');
    expect(result.current).toMatchObject({ dane: 'a', ostatnie: 'b', isLoading: true });
    await oddaj('A', 'a2');
    expect(result.current).toMatchObject({ dane: 'a2', isLoading: false });
  });

  it('ten sam okres: starsze żądanie nie kończy ładowania ani nie zgłasza błędu za nowsze', async () => {
    const { result } = uruchom();
    act(() => { result.current.refresh(); });
    act(() => { result.current.refresh(); });
    await oddaj('A', 'a1');
    expect(result.current).toMatchObject({ dane: 'a1', isLoading: true });
    await odrzuc('A');
    expect(result.current).toMatchObject({ dane: 'a1', isLoading: true, blad: false });
    await oddaj('A', 'a3');
    expect(result.current).toMatchObject({ dane: 'a3', isLoading: false, blad: false });
  });
});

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

  it('błąd wybranego roku zostaje, gdy potem przyjdzie odpowiedź poprzedniego', async () => {
    const { result, rerender } = renderHook(useBudzetyRoku, { initialProps: 2026 });
    rerender(2025);
    await act(async () => zapytania.odrzuc('2025'));
    await act(async () => zapytania.oddaj('2026', ['2026']));
    expect(result.current).toMatchObject({ budzety: [], isLoading: false, blad: true });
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
    act(() => result.current.setCompareYear(2024));
    act(() => result.current.setCompareYear(2023));
    await act(async () => zapytania.oddaj('2023', tx(2023, 3)));
    await act(async () => zapytania.oddaj('2024', tx(2024, 4)));
    expect(result.current).toMatchObject({ compareYear: 2023, isLoadingCompare: false, compareTotalExpenses: 3 });
    act(() => result.current.setCompareYear(2022));
    expect(rendery.filter(r => r.rok && !r.isLoading && r.suma !== r.rok - 2020)).toEqual([]);
  });

  it('porównanie z rokiem poprzednim nie pobiera go drugi raz, także przy odświeżeniu (#238)', async () => {
    const { result } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => { zapytania.oddaj('2026', []); zapytania.oddaj('2025', tx(2025, 5)); });
    act(() => result.current.setCompareYear(2025));
    expect(result.current).toMatchObject({ isLoadingCompare: false, wczytanePorownanie: true, compareTotalExpenses: 5 });
    expect(zapytania.klucze()).toEqual([]);
    act(() => result.current.odswiez());
    expect(zapytania.klucze()).toEqual(['2026', '2025']);
    await act(async () => { zapytania.oddaj('2026', []); zapytania.oddaj('2025', tx(2025, 7)); });
    expect(result.current.compareTotalExpenses).toBe(7);
  });

  it('zmiana roku bazowego w trakcie porównania nie zostawia porównania w ładowaniu', async () => {
    const { result, rerender } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => { zapytania.oddaj('2026', []); zapytania.oddaj('2025', []); });
    act(() => result.current.setCompareYear(2024));
    rerender(2025);
    expect(result.current).toMatchObject({ compareYear: null, isLoadingCompare: false });
  });
});
