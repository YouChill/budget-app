import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  getAllData: vi.fn(),
  seedDefaultKategorie: vi.fn(),
  getKategorie: vi.fn(),
}));
vi.mock('../../utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import * as api from '../../services/api';
import { odroczone } from '../../test/odroczone';
import { useMonthlyData } from '../useMonthlyData';

// Odpowiedzi w odwróconej kolejności (#213): 12 = grudzień, 11 = listopad.
const GRUDZIEN = { month: 12, year: 2026 };
const LISTOPAD = { month: 11, year: 2026 };
const KATEGORIE = { Wydatek: { Jedzenie: [] }, Przychód: {} };
const dane = (id, kategorie = KATEGORIE) => ({ transakcje: [{ id }], kategorie, osoby: ['Osoba A'] });
const ids = (result) => result.current.transakcje.map(t => t.id);

describe('useMonthlyData — kolejność odpowiedzi (#213)', () => {
  let zapytania;
  let rendery;
  const uruchom = () => {
    rendery = [];
    return renderHook((okres) => {
      const stan = useMonthlyData(okres);
      rendery.push({ ...okres, isLoading: stan.isLoading, ids: stan.transakcje.map(t => t.id) });
      return stan;
    }, { initialProps: GRUDZIEN });
  };
  const oddaj = (...a) => act(async () => zapytania.oddaj(...a));
  const odrzuc = (...a) => act(async () => zapytania.odrzuc(...a));

  beforeEach(() => {
    vi.clearAllMocks();
    zapytania = odroczone(api.getAllData);
    api.seedDefaultKategorie.mockResolvedValue({ success: true, seeded: 0 });
    api.getKategorie.mockResolvedValue(KATEGORIE);
  });
  afterEach(() => vi.restoreAllMocks());

  it('spóźniona odpowiedź poprzedniego miesiąca nie zmienia widoku', async () => {
    const { result, rerender } = uruchom();
    rerender(LISTOPAD);
    await oddaj('11/2026', dane('lis'));
    await oddaj('12/2026', dane('gru'));
    expect(ids(result)).toEqual(['lis']);
  });

  it('odpowiedź poprzedniego miesiąca nie kończy ładowania wybranego', async () => {
    const { result, rerender } = uruchom();
    rerender(LISTOPAD);
    await oddaj('12/2026', dane('gru'));
    expect(result.current.isLoading).toBe(true);
    expect(ids(result)).toEqual([]);
    // Słowniki nie zależą od miesiąca, więc są już gotowe.
    expect(result.current.zaladowane).toBe(true);
    await oddaj('11/2026', dane('lis'));
    expect(result.current.isLoading).toBe(false);
    expect(ids(result)).toEqual(['lis']);
  });

  it('spóźniony błąd poprzedniego miesiąca nie pokazuje komunikatu', async () => {
    const { result, rerender } = uruchom();
    rerender(LISTOPAD);
    await odrzuc('12/2026');
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(true);
    await oddaj('11/2026', dane('lis'));
    expect(result.current.error).toBeNull();
    expect(ids(result)).toEqual(['lis']);
  });

  it('błąd wybranego miesiąca zostaje, gdy potem przyjdzie odpowiedź poprzedniego', async () => {
    const { result, rerender } = uruchom();
    rerender(LISTOPAD);
    await odrzuc('11/2026');
    await oddaj('12/2026', dane('gru'));
    expect(result.current.error).toMatch(/Nie udało się/);
    expect(result.current.isLoading).toBe(false);
    expect(ids(result)).toEqual([]);
  });

  it('nieudane pobranie nie zostawia pod nowym miesiącem danych poprzedniego', async () => {
    const { result, rerender } = uruchom();
    await oddaj('12/2026', dane('gru'));
    rerender(LISTOPAD);
    await odrzuc('11/2026');
    expect(result.current.error).toMatch(/Nie udało się/);
    expect(result.current.isLoading).toBe(false);
    expect(ids(result)).toEqual([]);
  });

  it('zmiana miesiąca bez sieci: brak cudzych danych, po powrocie te z tej sesji', async () => {
    const { result, rerender } = uruchom();
    await oddaj('12/2026', dane('gru'));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    rerender(LISTOPAD);
    expect(result.current.error).toMatch(/połączenia/);
    expect(ids(result)).toEqual([]);
    // Dopisane offline trafia do oglądanego miesiąca, nie do grudnia.
    act(() => result.current.setTransakcje(() => [{ id: 'offline' }]));
    expect(ids(result)).toEqual(['offline']);
    rerender(GRUDZIEN);
    expect(ids(result)).toEqual(['gru']);
    rerender(LISTOPAD);
    expect(ids(result)).toEqual(['offline']);
  });

  it('zapis czekający od poprzedniego miesiąca zmienia jego aktualną listę, a nie oglądany', async () => {
    const { result, rerender } = uruchom();
    await oddaj('12/2026', dane('gru'));
    const zGrudnia = result.current.setTransakcje;
    act(() => result.current.setTransakcje(lista => [...lista, { id: 'nowsza' }]));
    rerender(LISTOPAD);
    await oddaj('11/2026', dane('lis'));
    act(() => zGrudnia(lista => lista.filter(t => t.id !== 'gru')));
    expect(ids(result)).toEqual(['lis']);
    rerender(GRUDZIEN);
    expect(ids(result)).toEqual(['nowsza']);
  });

  it('żaden render nie łączy nowego miesiąca z danymi poprzedniego', async () => {
    const { rerender } = uruchom();
    await oddaj('12/2026', dane('gru'));
    rerender(LISTOPAD);
    await oddaj('11/2026', dane('lis'));
    const bledne = rendery.filter(r => !r.isLoading && r.ids[0] !== (r.month === 12 ? 'gru' : 'lis'));
    expect(bledne).toEqual([]);
  });

  it('refresh trzymany sprzed zmiany miesiąca (zapis, kolejka, powrót sieci) pobiera wybrany', async () => {
    const { result, rerender } = uruchom();
    await oddaj('12/2026', dane('gru'));
    const staryRefresh = result.current.refresh;
    rerender(LISTOPAD);
    await oddaj('11/2026', dane('lis'));
    let koniec;
    act(() => { koniec = staryRefresh(false); });
    expect(zapytania.klucze()).toEqual(['11/2026']);
    await oddaj('11/2026', dane('lis-po-zapisie'));
    await act(() => koniec);
    expect(ids(result)).toEqual(['lis-po-zapisie']);
  });

  it('ten sam miesiąc: starsza odpowiedź nie cofa nowszej ani jej nie zastępuje błędem', async () => {
    const { result } = uruchom();
    act(() => { result.current.refresh(false); });
    expect(zapytania.klucze()).toEqual(['12/2026', '12/2026']);
    await act(async () => { zapytania.oddajOstatnie(dane('nowe')); });
    expect(ids(result)).toEqual(['nowe']);
    expect(result.current.isLoading).toBe(false);
    await odrzuc('12/2026');
    expect(result.current.error).toBeNull();
    expect(ids(result)).toEqual(['nowe']);
  });

  it('słowniki ze starszego zapytania nie zastępują nowszych', async () => {
    const { result, rerender } = uruchom();
    rerender(LISTOPAD);
    const nowsze = { Wydatek: { Jedzenie: [], Nowa: [] }, Przychód: {} };
    await oddaj('11/2026', dane('lis', nowsze));
    await oddaj('12/2026', dane('gru'));
    expect(result.current.kategorie).toEqual(nowsze);
  });

  it('pusta odpowiedź sprzed zasiewu, która przyszła po nim, nie kasuje kategorii (#221)', async () => {
    let zasiane;
    api.seedDefaultKategorie.mockReturnValue(new Promise(ok => { zasiane = ok; }));
    const puste = { Wydatek: {}, Przychód: {} };
    const { result, rerender } = uruchom();
    await oddaj('12/2026', dane('gru', puste));
    rerender(LISTOPAD);
    await act(async () => zasiane({ success: true, seeded: 1 }));
    await oddaj('11/2026', dane('lis', puste));
    expect(result.current.kategorie).toEqual(KATEGORIE);
    expect(result.current.error).toBeNull();
    // Pusty słownik z zapytania wysłanego po zasiewie jest prawdziwy.
    act(() => { result.current.refresh(false); });
    await oddaj('11/2026', dane('lis', puste));
    expect(result.current.kategorie).toEqual(puste);
  });

  it('nowe gospodarstwo: zmiana miesiąca w trakcie zasiewu nie gubi kategorii', async () => {
    let zasiane;
    api.seedDefaultKategorie.mockReturnValue(new Promise(ok => { zasiane = ok; }));
    const puste = { Wydatek: {}, Przychód: {} };
    const { result, rerender } = uruchom();
    await oddaj('12/2026', dane('gru', puste));
    rerender(LISTOPAD);
    await oddaj('11/2026', dane('lis', puste));
    await act(async () => zasiane({ success: true, seeded: 1 }));
    expect(api.seedDefaultKategorie).toHaveBeenCalledTimes(1);
    expect(result.current.kategorie).toEqual(KATEGORIE);
    expect(result.current.isLoading).toBe(false);
    expect(ids(result)).toEqual(['lis']);
  });
});
