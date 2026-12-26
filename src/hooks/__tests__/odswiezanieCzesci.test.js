import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getAllData: vi.fn(),
  getKategorie: vi.fn(),
  seedDefaultKategorie: vi.fn(),
  getBudgets: vi.fn(),
  getAllBudgetsForYear: vi.fn(),
  getLicznikKolejki: vi.fn(),
  getTransakcjeForYear: vi.fn(),
  getAvailableYears: vi.fn(),
}));
vi.mock('../../utils/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import * as api from '../../services/api';
import { wersjaDanych, zapisz } from '../../lib/pamiecRoku';
import { TABELE, oglosZmiany } from '../../lib/zmianyDanych';
import { odroczone } from '../../test/odroczone';
import { useBudgets } from '../useBudgets';
import { useBudzetyRoku } from '../useBudzetyRoku';
import { useKolejkaLicznik } from '../useKolejkaLicznik';
import { useMonthlyData } from '../useMonthlyData';
import { useYearlyData } from '../useYearlyData';

// Odświeżanie po zmianie na innym urządzeniu (#188): tylko to, czego dotyczy.
const GRUDZIEN = { month: 12, year: 2026 };
const kat = (nazwa) => ({ Wydatek: { [nazwa]: [] }, Przychód: {} });
const oglos = (...tabele) => act(async () => { oglosZmiany(tabele); });

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe('useMonthlyData', () => {
  let zapytania;
  beforeEach(() => { zapytania = odroczone(api.getAllData); });
  const oddaj = (...a) => act(async () => zapytania.oddaj(...a));
  const PELNE = { transakcje: [{ id: 1 }], kategorie: kat('A'), osoby: ['O'] };

  it('po cichu pobiera tylko zmienione, reszty nie rusza', async () => {
    const { result } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
    await oddaj('12/2026', PELNE);
    await oglos('osoby');
    expect(zapytania.klucze()).toEqual(['12/2026/osoby']);
    expect(result.current).toMatchObject({ isLoading: false, transakcje: [{ id: 1 }] });
    await oddaj('12/2026/osoby', { osoby: ['O', 'P'] });
    expect(result.current).toMatchObject({ osoby: ['O', 'P'], transakcje: [{ id: 1 }], kategorie: kat('A'), error: null });
    await oglos('budzety', 'transakcje_dowody', 'zobowiazania');
    expect(zapytania.klucze()).toEqual([]);
  });

  it('zmiana w trakcie pierwszego pobierania nie gubi słowników', async () => {
    const { result } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
    await oglos('transakcje');
    expect(zapytania.klucze()).toEqual(['12/2026', '12/2026']);
    await act(async () => zapytania.oddajOstatnie(PELNE));
    await oddaj('12/2026', { transakcje: [], kategorie: kat('stara'), osoby: [] });
    expect(result.current).toMatchObject({ zaladowane: true, transakcje: [{ id: 1 }], osoby: ['O'] });
  });

  describe('wszystkie kategorie usunięte na innym urządzeniu: bez zasiewu domyślnych', () => {
    const PUSTE = { Wydatek: {}, Przychód: {} };

    it('po zdarzeniu i przy późniejszych pobraniach', async () => {
      const { result, rerender } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
      await oddaj('12/2026', PELNE);
      await oglos('kategorie');
      await oddaj('12/2026/kategorie', { kategorie: PUSTE });
      expect(result.current).toMatchObject({ kategorie: PUSTE, error: null, zaladowane: true });
      rerender({ month: 11, year: 2026 });
      await oddaj('11/2026', { ...PELNE, kategorie: PUSTE });
      expect(api.seedDefaultKategorie).not.toHaveBeenCalled();
    });

    it('także w tle po nieudanym pierwszym wczytaniu; ręczne ponowienie zasiewa', async () => {
      api.seedDefaultKategorie.mockResolvedValue({ success: true });
      api.getKategorie.mockResolvedValue(kat('domyślna'));
      for (const [ponow, ile] of [[() => oglos(...TABELE), 0], [(r) => act(async () => { r.current.refresh(); }), 1]]) {
        const { result, unmount } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
        await act(async () => zapytania.odrzuc('12/2026'));
        await ponow(result);
        await oddaj('12/2026', { ...PELNE, kategorie: PUSTE });
        expect(api.seedDefaultKategorie).toHaveBeenCalledTimes(ile);
        unmount();
      }
    });
  });

  it('nieudany zasiew jest widoczny; tło go nie powtarza ani nie udaje pustej listy, ponowienie tak (#237)', async () => {
    const PUSTE = { Wydatek: {}, Przychód: {} };
    api.seedDefaultKategorie.mockRejectedValueOnce(new Error('500'));
    const { result } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
    await oddaj('12/2026', { ...PELNE, kategorie: PUSTE });
    const nieudany = { error: 'Nie udało się pobrać kategorii.', niepobraneSlowniki: ['kategorii'], zaladowane: false, wczytany: true };
    expect(result.current).toMatchObject(nieudany);

    await oglos('transakcje');
    await oddaj('12/2026/transakcje,kategorie', { transakcje: [], kategorie: PUSTE });
    expect(result.current).toMatchObject(nieudany);
    expect(api.seedDefaultKategorie).toHaveBeenCalledTimes(1);

    api.seedDefaultKategorie.mockResolvedValue({ success: true });
    api.getKategorie.mockResolvedValue(kat('domyślna'));
    act(() => { result.current.refresh(); });
    await oddaj('12/2026', { ...PELNE, kategorie: PUSTE });
    expect(api.seedDefaultKategorie).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ error: null, zaladowane: true, kategorie: kat('domyślna') });
  });

  it('błąd kategorii przy pierwszym wczytaniu: tło nie zasiewa', async () => {
    renderHook(useMonthlyData, { initialProps: GRUDZIEN });
    await oddaj('12/2026', { ...PELNE, kategorie: null });
    await oglos('kategorie');
    await oddaj('12/2026/kategorie', { kategorie: { Wydatek: {}, Przychód: {} } });
    expect(api.seedDefaultKategorie).not.toHaveBeenCalled();
  });

  it('po błędzie słownika następne ciche odświeżenie pobiera też jego', async () => {
    const { result } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
    await oddaj('12/2026', { ...PELNE, osoby: null });
    expect(result.current.error).toBe('Nie udało się pobrać osób.');
    await oglos('transakcje');
    expect(result.current.error).toBe('Nie udało się pobrać osób.'); // nie mruga
    await oddaj('12/2026/transakcje,osoby', { transakcje: [], osoby: ['O'] });
    expect(result.current).toMatchObject({ error: null, osoby: ['O'], zaladowane: true });
  });

  it('nieudane ciche odświeżenie zostawia dane i ponawia te same części', async () => {
    const { result } = renderHook(useMonthlyData, { initialProps: GRUDZIEN });
    await oddaj('12/2026', PELNE);
    await oglos('transakcje');
    await act(async () => zapytania.odrzuc('12/2026/transakcje'));
    expect(result.current).toMatchObject({ transakcje: [{ id: 1 }], wczytany: true, niepobrany: true });
    await oglos('osoby');
    await oddaj('12/2026/transakcje,osoby', { transakcje: [{ id: 2 }], osoby: ['O'] });
    expect(result.current).toMatchObject({ transakcje: [{ id: 2 }], niepobrany: false, error: null });
  });
});

describe('budżety i licznik kolejki', () => {
  it.each([
    ['useBudgets', useBudgets, 'getBudgets', GRUDZIEN, 'budzety'],
    ['useBudzetyRoku', useBudzetyRoku, 'getAllBudgetsForYear', 2026, 'budzety'],
    ['useKolejkaLicznik', useKolejkaLicznik, 'getLicznikKolejki', GRUDZIEN, 'transakcje_dowody'],
  ])('%s odświeża się po zmianie swojej tabeli', async (_, hook, metoda, props, tabela) => {
    api[metoda].mockResolvedValue([]);
    renderHook(hook, { initialProps: props });
    await act(async () => {});
    api[metoda].mockClear();
    await oglos(...TABELE.filter(t => t !== tabela));
    expect(api[metoda]).not.toHaveBeenCalled();
    await oglos(tabela);
    expect(api[metoda]).toHaveBeenCalled();
  });

  it.each([
    ['useBudgets', useBudgets, 'getBudgets'],
    ['useKolejkaLicznik', useKolejkaLicznik, 'getLicznikKolejki'],
  ])('%s zgłasza błąd, a ponowienie go kasuje (#239)', async (_, hook, metoda) => {
    api[metoda].mockRejectedValueOnce(new Error('500')).mockResolvedValue([]);
    const { result } = renderHook(hook, { initialProps: GRUDZIEN });
    await act(async () => {});
    expect(result.current.blad).toBe(true);
    await act(() => result.current.refresh());
    expect(result.current.blad).toBe(false);
  });

  it('bez sieci nie pobierają', async () => {
    renderHook(useBudgets, { initialProps: { ...GRUDZIEN, enabled: false } });
    await oglos('budzety');
    expect(api.getBudgets).not.toHaveBeenCalled();
  });

  it('ciche odświeżenie budżetów nie pokazuje wczytywania', async () => {
    const zapytania = odroczone(api.getAllBudgetsForYear);
    const { result } = renderHook(useBudzetyRoku, { initialProps: 2026 });
    await act(async () => zapytania.oddaj('2026', ['a']));
    await oglos('budzety');
    expect(result.current).toMatchObject({ budzety: ['a'], isLoading: false });
    await act(async () => zapytania.oddaj('2026', ['b']));
    expect(result.current).toMatchObject({ budzety: ['b'], isLoading: false });
  });
});

describe('Rok z pamięci (#245)', () => {
  const tx = (kwota) => [{ id: 'x', data: '2026-01-05', typ: 'Wydatek', kwota, kategoria: 'A', osoba: 'O' }];

  it('pokazuje zapamiętany od razu i odświeża z serwera', async () => {
    zapisz(undefined, 2026, tx(10), wersjaDanych());
    zapisz(undefined, 2025, [], wersjaDanych());
    api.getAvailableYears.mockResolvedValue([2026, 2025]);
    const zapytania = odroczone(api.getTransakcjeForYear);
    const { result } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => {});
    expect(result.current).toMatchObject({ isLoading: false, totalExpenses: 10 });
    expect(zapytania.klucze()).toEqual(['2026', '2025']);
    await act(async () => zapytania.oddaj('2026', tx(25)));
    expect(result.current).toMatchObject({ isLoading: false, totalExpenses: 25 });
  });

  it('nieudane odświeżenie zostawia zapamiętany i zgłasza błąd', async () => {
    zapisz(undefined, 2026, tx(10), wersjaDanych());
    api.getAvailableYears.mockResolvedValue([2026]);
    api.getTransakcjeForYear.mockRejectedValue(new Error('500'));
    const { result } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => {});
    expect(result.current).toMatchObject({ isLoading: false, totalExpenses: 10, wczytany: true, blad: true });
  });

  it('rok z pamięci nie czeka na niezapamiętany poprzedni, także po odpowiedzi serwera (#238)', async () => {
    zapisz(undefined, 2026, tx(10), wersjaDanych());
    api.getAvailableYears.mockResolvedValue([2026]);
    const zapytania = odroczone(api.getTransakcjeForYear);
    const { result } = renderHook(useYearlyData, { initialProps: 2026 });
    expect(result.current).toMatchObject({ isLoading: false, totalExpenses: 10 });
    await act(async () => zapytania.oddaj('2026', tx(12)));
    expect(result.current).toMatchObject({ isLoading: false, totalExpenses: 12 });
  });

  it('bez sieci: rok z pamięci albo błąd od razu, bez zapytań (#238)', async () => {
    const siec = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onTestFinished(() => siec.mockRestore());
    zapisz(undefined, 2026, tx(10), wersjaDanych());
    const { result, rerender } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => {});
    expect(result.current).toMatchObject({ isLoading: false, wczytany: true, blad: true, bladPoprzedniego: true });
    rerender(2024);
    await act(async () => {});
    expect(result.current).toMatchObject({ isLoading: false, wczytany: false, blad: true });
    expect(api.getTransakcjeForYear).not.toHaveBeenCalled();
  });

  it('pierwsze pobranie czeka też na poprzedni rok', async () => {
    api.getAvailableYears.mockResolvedValue([2026]);
    const zapytania = odroczone(api.getTransakcjeForYear);
    const { result } = renderHook(useYearlyData, { initialProps: 2026 });
    await act(async () => zapytania.oddaj('2026', tx(10)));
    expect(result.current.isLoading).toBe(true);
    await act(async () => zapytania.oddaj('2025', []));
    expect(result.current.isLoading).toBe(false);
  });
});
