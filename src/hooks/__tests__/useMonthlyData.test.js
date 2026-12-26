import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getAllData: vi.fn(),
  seedDefaultKategorie: vi.fn(),
  getKategorie: vi.fn(),
}));
vi.mock('../../utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import * as api from '../../services/api';
import { logger } from '../../utils/logger';
import { ustawBiezacego } from '../../lib/wlasciciel';
import { wczytajSlowniki, zapiszSlowniki } from '../../lib/pamiecSlownikow';
import { ustawBezTokenu } from '../../lib/odswiezanieTokenu';
import { useMonthlyData } from '../useMonthlyData';

const setOnline = (online) => {
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
};

describe('useMonthlyData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setOnline(true);
    // Domyślnie zasiew nic nie robi (gospodarstwo ma już kategorie).
    api.seedDefaultKategorie.mockResolvedValue({ success: true, seeded: 0 });
    api.getKategorie.mockResolvedValue({ Wydatek: {}, Przychód: {} });
  });

  afterEach(() => {
    setOnline(true);
  });

  it('pobiera dane i wypełnia stan', async () => {
    api.getAllData.mockResolvedValue({
      transakcje: [{ id: '1', kwota: 10 }],
      kategorie: { Wydatek: { Jedzenie: ['Lidl'] }, Przychód: {} },
      osoby: ['Jan'],
    });

    const { result } = renderHook(() => useMonthlyData({ month: 2, year: 2026 }));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.transakcje).toEqual([{ id: '1', kwota: 10 }]);
    expect(result.current.kategorie).toEqual({ Wydatek: { Jedzenie: ['Lidl'] }, Przychód: {} });
    expect(result.current.osoby).toEqual(['Jan']);
    expect(result.current.error).toBeNull();
    expect(api.getAllData).toHaveBeenCalledWith(2, 2026);
  });

  it('przy sieci, ale bez tokenu (#258) nie pyta i nie mówi o braku internetu', async () => {
    ustawBezTokenu(true);
    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    ustawBezTokenu(false);
    expect(result.current.error).toBe('Serwer logowania nie odpowiada.');
    expect(result.current.niepobrany).toBe(true);
    expect(api.getAllData).not.toHaveBeenCalled();
  });

  it('ustawia error i puste dane gdy offline', async () => {
    setOnline(false);
    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.error).toMatch(/połączenia/i);
    expect(result.current).toMatchObject({ wczytany: false, niepobrany: true });
    expect(api.getAllData).not.toHaveBeenCalled();
  });

  it('ustawia error i loguje przy wyjątku API', async () => {
    api.getAllData.mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.error).toMatch(/Nie udało się/);
    expect(logger.error).toHaveBeenCalled();
  });

  it('nie pobiera danych gdy enabled=false', () => {
    renderHook(() => useMonthlyData({ month: 1, year: 2026, enabled: false }));
    expect(api.getAllData).not.toHaveBeenCalled();
  });

  it('pobiera dane po przejściu enabled false -> true (logowanie)', async () => {
    api.getAllData.mockResolvedValue({
      transakcje: [],
      kategorie: { Wydatek: { Jedzenie: ['Lidl'] }, Przychód: {} },
      osoby: [],
    });

    const { result, rerender } = renderHook(
      ({ enabled }) => useMonthlyData({ month: 1, year: 2026, enabled }),
      { initialProps: { enabled: false } }
    );
    expect(api.getAllData).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(api.getAllData).toHaveBeenCalledTimes(1);
    expect(result.current.kategorie).toEqual({ Wydatek: { Jedzenie: ['Lidl'] }, Przychód: {} });
  });

  it('odpornie traktuje brak pól w odpowiedzi API', async () => {
    api.getAllData.mockResolvedValue({});
    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.transakcje).toEqual([]);
    expect(result.current.kategorie).toEqual({ Wydatek: {}, Przychód: {} });
    expect(result.current.osoby).toEqual([]);
  });

  it('zasiewa domyślne kategorie gdy gospodarstwo jest puste', async () => {
    api.getAllData.mockResolvedValue({
      transakcje: [],
      kategorie: { Wydatek: {}, Przychód: {} },
      osoby: [],
    });
    api.seedDefaultKategorie.mockResolvedValue({ success: true, seeded: 3 });
    api.getKategorie.mockResolvedValue({
      Wydatek: { Jedzenie: ['Zakupy domowe'] },
      Przychód: {},
    });

    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(api.seedDefaultKategorie).toHaveBeenCalledTimes(1);
    expect(result.current.kategorie).toEqual({
      Wydatek: { Jedzenie: ['Zakupy domowe'] },
      Przychód: {},
    });
  });

  it('ponawia getKategorie gdy słownik pusty mimo seeded=0 (przejściowy błąd)', async () => {
    // getAllData połknęło błąd getKategorie i zwróciło pusty słownik,
    // choć gospodarstwo ma kategorie (seed nic nie wstawia).
    api.getAllData.mockResolvedValue({
      transakcje: [{ id: '1', kwota: 10 }],
      kategorie: { Wydatek: {}, Przychód: {} },
      osoby: [],
    });
    api.seedDefaultKategorie.mockResolvedValue({ success: true, seeded: 0 });
    api.getKategorie.mockResolvedValue({
      Wydatek: { Jedzenie: ['Lidl'] },
      Przychód: {},
    });

    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(api.getKategorie).toHaveBeenCalledTimes(1);
    expect(result.current.kategorie).toEqual({
      Wydatek: { Jedzenie: ['Lidl'] },
      Przychód: {},
    });
  });

  it('nie zasiewa gdy kategorie już istnieją', async () => {
    api.getAllData.mockResolvedValue({
      transakcje: [],
      kategorie: { Wydatek: { Jedzenie: ['Lidl'] }, Przychód: {} },
      osoby: [],
    });

    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(api.seedDefaultKategorie).not.toHaveBeenCalled();
  });

  describe('nieudane pobranie (#219, #221)', () => {
    const KATEGORIE = { Wydatek: { Jedzenie: ['Lidl'] }, Przychód: {} };
    const pelne = { transakcje: [{ id: '1' }], kategorie: KATEGORIE, osoby: ['Osoba A'] };
    const uruchom = async () => {
      const r = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
      await waitFor(() => expect(r.result.current.isLoading).toBe(false));
      return r.result;
    };

    it('błąd słowników zostawia ostatnio wczytane i jest widoczny', async () => {
      api.getAllData.mockResolvedValue(pelne);
      const result = await uruchom();
      expect(result.current.error).toBeNull();
      api.getAllData.mockResolvedValue({ transakcje: [{ id: '2' }], kategorie: null, osoby: null });
      await act(() => result.current.refresh(false));
      expect(result.current).toMatchObject({ kategorie: KATEGORIE, osoby: ['Osoba A'], zaladowane: true, niepobrany: false });
      expect(result.current.transakcje).toEqual([{ id: '2' }]);
      expect(result.current.error).toBe('Nie udało się pobrać kategorii i osób.');
      expect(api.seedDefaultKategorie).not.toHaveBeenCalled();
    });

    it('słowniki są gotowe dopiero, gdy wczytano oba', async () => {
      api.getAllData.mockResolvedValue({ ...pelne, osoby: null });
      const result = await uruchom();
      expect(result.current).toMatchObject({ zaladowane: false, wczytany: true });
      api.getAllData.mockResolvedValue({ ...pelne, kategorie: null });
      await act(() => result.current.refresh(false));
      expect(result.current).toMatchObject({ zaladowane: true, kategorie: KATEGORIE, osoby: ['Osoba A'] });
    });

    it('miesiąc bez danych jest niewczytany, także po dopisaniu transakcji offline', async () => {
      api.getAllData.mockRejectedValue(new Error('500'));
      const result = await uruchom();
      expect(result.current).toMatchObject({ wczytany: false, niepobrany: true });
      act(() => result.current.setTransakcje(() => [{ id: 'offline' }]));
      expect(result.current.wczytany).toBe(false);
      api.getAllData.mockResolvedValue(pelne);
      await act(() => result.current.refresh());
      expect(result.current).toMatchObject({ wczytany: true, niepobrany: false });
    });

    it('nieudane odświeżenie zostawia dane i oznacza je jako niepobrane', async () => {
      api.getAllData.mockResolvedValue(pelne);
      const result = await uruchom();
      api.getAllData.mockRejectedValue(new Error('500'));
      await act(() => result.current.refresh(false));
      expect(result.current).toMatchObject({ wczytany: true, niepobrany: true, transakcje: [{ id: '1' }] });
    });

    it('401 bez wylogowania: rada zgodna z przyczyną, nie „Sprawdź połączenie” (#242)', async () => {
      api.getAllData.mockRejectedValue(Object.assign(new Error('JWT issued at future'), { code: 'PGRST303', brakSesji: true, odpowiedz401: true }));
      const result = await uruchom();
      expect(result.current.powod).toMatch(/Odczekaj minutę/);
      expect(result.current.error).not.toMatch(/połączenie/);
      api.getAllData.mockRejectedValue(Object.assign(new Error('Brak autoryzacji'), { brakSesji: true, odpowiedz401: true }));
      await act(() => result.current.refresh());
      expect(result.current.powod).toMatch(/^Serwer nie rozpoznał logowania/);
      // Wygasłego tokenu nie dało się odświeżyć: serwer w ogóle nie odpowiedział.
      api.getAllData.mockRejectedValue(Object.assign(new Error('Użytkownik nie zalogowany'), { brakSesji: true }));
      await act(() => result.current.refresh());
      expect(result.current.powod).toBe('Sprawdź połączenie i spróbuj ponownie.');
      expect(result.current.error).toBe('Nie udało się pobrać danych. Sprawdź połączenie i spróbuj ponownie.');
      api.getAllData.mockRejectedValue(new Error('500'));
      await act(() => result.current.refresh());
      expect(result.current.powod).toBeNull();
    });

    it('zasiew niesie autora z chwili pobrania, nie z chwili odpowiedzi (#230)', async () => {
      ustawBiezacego('u1');
      try {
        let oddaj;
        api.getAllData.mockReturnValue(new Promise(ok => { oddaj = ok; }));
        renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
        ustawBiezacego('u2');
        await act(async () => oddaj({ ...pelne, kategorie: { Wydatek: {}, Przychód: {} } }));
        expect(api.seedDefaultKategorie).toHaveBeenCalledWith('u1');
      } finally {
        ustawBiezacego(undefined);
      }
    });
  });

  describe('listy formularza (#237)', () => {
    const LISTY = { kategorie: { Wydatek: { Dom: [] }, Przychód: {} }, osoby: ['Ala'] };
    beforeEach(() => { localStorage.clear(); ustawBiezacego('u1'); });
    afterEach(() => ustawBiezacego(undefined));
    const start = async () => {
      const r = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
      await waitFor(() => expect(r.result.current.isLoading).toBe(false));
      return r.result;
    };

    it('wczytane są zapamiętywane; zimny start bez sieci bierze je tylko do formularza', async () => {
      api.getAllData.mockResolvedValue({ transakcje: [], ...LISTY });
      const pierwszy = await start();
      expect(pierwszy.current.listyFormularza).toEqual({ ...LISTY, zPamieci: [], brakuje: [] });
      act(() => pierwszy.current.setOsoby(['Ala', 'Ola'])); // zmiana w Ustawieniach
      expect(wczytajSlowniki('u1').osoby).toEqual(['Ala', 'Ola']);

      setOnline(false);
      const zimny = await start();
      expect(zimny.current.listyFormularza).toEqual({
        kategorie: LISTY.kategorie, osoby: ['Ala', 'Ola'], zPamieci: ['kategorii', 'osób'], brakuje: [],
      });
      expect(zimny.current).toMatchObject({ zaladowane: false, osoby: [] });
    });

    it('cudze listy: brakuje, nie z pamięci', async () => {
      zapiszSlowniki('u2', LISTY);
      setOnline(false);
      expect((await start()).current.listyFormularza).toMatchObject({ osoby: [], zPamieci: [], brakuje: ['kategorii', 'osób'] });
    });

    it('niepełne pobranie nie nadpisuje zapamiętanych', async () => {
      zapiszSlowniki('u1', LISTY);
      api.getAllData.mockResolvedValue({ transakcje: [], kategorie: { Wydatek: { Nowa: [] }, Przychód: {} }, osoby: null });
      const { listyFormularza } = (await start()).current;
      expect(listyFormularza).toMatchObject({ kategorie: { Wydatek: { Nowa: [] } }, osoby: ['Ala'], zPamieci: ['osób'] });
      expect(wczytajSlowniki('u1')).toEqual(LISTY);
    });
  });

  it('setTransakcje pozwala na optimistic update', async () => {
    api.getAllData.mockResolvedValue({ transakcje: [], kategorie: {}, osoby: [] });
    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    act(() => {
      result.current.setTransakcje(() => [{ id: 'x', kwota: 99 }]);
    });
    expect(result.current.transakcje).toEqual([{ id: 'x', kwota: 99 }]);
  });

  it('refresh(false) nie pokazuje spinnera', async () => {
    api.getAllData.mockResolvedValue({ transakcje: [], kategorie: {}, osoby: [] });
    const { result } = renderHook(() => useMonthlyData({ month: 1, year: 2026 }));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    let pending;
    await act(async () => {
      pending = result.current.refresh(false);
      await pending;
    });
    expect(result.current.isLoading).toBe(false);
  });
});
