import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  addTransakcja: vi.fn(),
  updateTransakcja: vi.fn(),
  deleteTransakcja: vi.fn(),
}));
vi.mock('../../services/offlineQueue', () => ({
  addToQueue: vi.fn(), czekajacaWersja: vi.fn(() => null), zapiszEdycje: vi.fn(async () => 'brak'),
}));

import * as api from '../../services/api';
import { addToQueue, czekajacaWersja, zapiszEdycje } from '../../services/offlineQueue';
import { cofnijUsuniete, useTransactionActions } from '../useTransactionActions';

const base = [{ id: 'a', kwota: 10, kategoria: 'X' }];

function setup(isOffline) {
  const deps = {
    isOffline,
    userId: 'u1',
    transakcje: base,
    setTransakcje: vi.fn(),
    refresh: vi.fn().mockResolvedValue(),
    refreshPendingCount: vi.fn(),
    wyslijKolejke: vi.fn(),
    onUsuwana: vi.fn(),
    addToast: vi.fn(),
  };
  const { result } = renderHook(() => useTransactionActions(deps));
  return { result, deps };
}

describe('useTransactionActions — online', () => {
  beforeEach(() => vi.clearAllMocks());

  it('dodanie: API, odświeżenie, toast, true', async () => {
    api.addTransakcja.mockResolvedValue({ success: true, id: 'n' });
    const { result, deps } = setup(false);
    let ok;
    await act(async () => { ok = await result.current.addTransaction({ kwota: 5 }); });
    expect(ok).toBe(true);
    expect(api.addTransakcja).toHaveBeenCalledWith({ kwota: 5, id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(deps.refresh).toHaveBeenCalled();
    expect(deps.addToast).toHaveBeenCalledWith('Transakcja została dodana');
    expect(result.current.isSaving).toBe(false);
  });

  it('błąd zapisu: toast błędu, false (formularz zostaje otwarty)', async () => {
    api.updateTransakcja.mockRejectedValue(new Error('net'));
    const { result, deps } = setup(false);
    let ok;
    await act(async () => { ok = await result.current.editTransaction('a', { kwota: 1 }); });
    expect(ok).toBe(false);
    expect(deps.addToast).toHaveBeenCalledWith('Błąd podczas aktualizacji', 'error');
    expect(deps.refresh).not.toHaveBeenCalled();
  });
});

describe('dodanie, które nie doczekało się tokenu (#271)', () => {
  const nieWyszlo = () => Object.assign(new Error('x'), { name: 'BezTokenu' });
  beforeEach(() => {
    vi.clearAllMocks();
    api.addTransakcja.mockReset();
  });
  const zapisane = () => addToQueue.mock.calls.map(([op]) => [op.action, op.userId, op.payload.transakcja.id ?? op.payload.id, op.payload.transakcja.kwota]);

  it('od razu trafia do kolejki, raz, pod tym samym id i osobą', async () => {
    api.addTransakcja.mockRejectedValue(nieWyszlo());
    const { result, deps } = setup(false);
    let ok;
    await act(async () => { ok = await result.current.addTransaction({ id: 'n', kwota: 5 }); });
    expect(ok).toBe(true);
    expect(zapisane()).toEqual([['addTransakcja', 'u1', 'n', 5]]);
    expect(deps.addToast.mock.calls).toEqual([['Transakcja zapisana offline — zsynchronizuje się po połączeniu']]);
    expect(result.current.isSaving).toBe(false);
  });

  it('po wcześniejszej próbie o nieznanym wyniku: dodanie z tym samym id i poprawka jako edycja', async () => {
    api.addTransakcja.mockRejectedValueOnce(Object.assign(new Error('x'), { httpStatus: 0 })).mockRejectedValueOnce(nieWyszlo());
    const { result } = setup(false);
    await act(async () => { await result.current.addTransaction({ id: 'n', kwota: 5 }); });
    expect(addToQueue).not.toHaveBeenCalled(); // mogło dotrzeć
    await act(async () => { await result.current.addTransaction({ id: 'n', kwota: 6 }); });
    expect(zapisane()).toEqual([['addTransakcja', 'u1', 'n', 6], ['updateTransakcja', 'u1', 'n', 6]]);
  });
});

describe('dodanie ponowione z tego samego formularza (#248)', () => {
  const limit = () => Object.assign(new Error('x'), { code: 'LIMIT_CZASU' });
  const juzJest = { success: true, id: 'n', duplicate: true };
  const dodaj = async (result, transakcja) => {
    let ok;
    await act(async () => { ok = await result.current.addTransaction(transakcja); });
    return ok;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    api.updateTransakcja.mockReset().mockResolvedValue({ success: true });
  });

  it.each([
    ['limit czasu', limit(), 'Serwer nie odpowiedział na czas i nie wiadomo, czy zmiana dotarła'],
    ['zerwane połączenie', Object.assign(new Error('x'), { httpStatus: 0 }), 'nie wiadomo, czy zmiana dotarła'],
    ['odmowa serwera', Object.assign(new Error('x'), { httpStatus: 400 }), 'Błąd podczas zapisywania'],
  ])('%s: mówi prawdę o wyniku', async (_, blad, tekst) => {
    api.addTransakcja.mockRejectedValueOnce(blad);
    const { result, deps } = setup(false);
    expect(await dodaj(result, { id: 'n', kwota: 5 })).toBe(false);
    expect(deps.addToast).toHaveBeenLastCalledWith(expect.stringContaining(tekst), 'error');
  });

  it('bez zmian: zapisane za pierwszym razem, nic więcej nie wysyła', async () => {
    api.addTransakcja.mockRejectedValueOnce(limit()).mockResolvedValueOnce(juzJest);
    const { result } = setup(false);
    await dodaj(result, { id: 'n', kwota: 5 });
    expect(await dodaj(result, { id: 'n', kwota: 5 })).toBe(true);
    expect(api.addTransakcja.mock.calls).toEqual([[{ id: 'n', kwota: 5 }], [{ id: 'n', kwota: 5 }]]);
    expect(api.updateTransakcja).not.toHaveBeenCalled();
  });

  it('z poprawioną kwotą: dosyła edycję z bieżącą treścią, także gdy sama edycja się urwała', async () => {
    api.addTransakcja.mockRejectedValueOnce(limit()).mockResolvedValue(juzJest);
    api.updateTransakcja.mockRejectedValueOnce(limit());
    const { result } = setup(false);
    await dodaj(result, { id: 'n', kwota: 5 });
    expect(await dodaj(result, { id: 'n', kwota: 7 })).toBe(false);
    expect(await dodaj(result, { id: 'n', kwota: 7 })).toBe(true);
    expect(api.updateTransakcja.mock.calls).toEqual([['n', { kwota: 7 }], ['n', { kwota: 7 }]]);
  });

  it('pierwsze nie dotarło: poprawione dodanie wystarcza', async () => {
    api.addTransakcja.mockRejectedValueOnce(limit()).mockResolvedValueOnce({ success: true, id: 'n' });
    const { result } = setup(false);
    await dodaj(result, { id: 'n', kwota: 5 });
    expect(await dodaj(result, { id: 'n', kwota: 7 })).toBe(true);
    expect(api.updateTransakcja).not.toHaveBeenCalled();
  });

  it('sieć znikła przed ponowieniem: do kolejki idzie dodanie z tym samym id i edycja', async () => {
    api.addTransakcja.mockRejectedValueOnce(limit());
    const deps = { ...setup(false).deps };
    const { result, rerender } = renderHook((p) => useTransactionActions({ ...deps, ...p }), { initialProps: { isOffline: false } });
    await dodaj(result, { id: 'n', kwota: 5 });
    rerender({ isOffline: true });
    expect(await dodaj(result, { id: 'n', kwota: 7 })).toBe(true);
    expect(addToQueue.mock.calls.map(([op]) => [op.action, op.payload.id ?? op.payload.transakcja.id, op.payload.transakcja.kwota]))
      .toEqual([['addTransakcja', 'n', 7], ['updateTransakcja', 'n', 7]]);
  });

  it('zapisana mimo limitu jest już na liście: offline nie pojawia się drugi raz', async () => {
    const { deps } = setup(true);
    const lista = [...base, { id: 'n', kwota: 5 }];
    const { result } = renderHook(() => useTransactionActions({ ...deps, transakcje: lista }));
    await dodaj(result, { id: 'n', kwota: 7 });
    expect(deps.setTransakcje).toHaveBeenCalledWith([base[0], { id: 'n', kwota: 7, _offline: true }]);
  });
});

it('edycja usuniętej na innym urządzeniu: mówi o tym, odświeża listę, formularz zostaje (#247)', async () => {
  api.updateTransakcja.mockRejectedValueOnce(Object.assign(new Error('x'), { brakTransakcji: true }));
  const { result, deps } = setup(false);
  let ok;
  await act(async () => { ok = await result.current.editTransaction('a', { kwota: 1 }); });
  expect(ok).toBe(false);
  expect(deps.addToast).toHaveBeenLastCalledWith(expect.stringContaining('nie ma już w budżecie'), 'error');
  expect(deps.refresh).toHaveBeenCalledWith(false);
});

describe('useTransactionActions — offline', () => {
  beforeEach(() => vi.clearAllMocks());

  it('dodanie: UUID od razu, optymistycznie w stanie i w kolejce z userId', async () => {
    const { result, deps } = setup(true);
    await act(async () => { await result.current.addTransaction({ kwota: 7 }); });

    const [[next]] = deps.setTransakcje.mock.calls;
    const added = next[1];
    expect(added).toMatchObject({ kwota: 7, _offline: true });
    expect(added.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(addToQueue).toHaveBeenCalledWith({
      action: 'addTransakcja',
      userId: 'u1',
      payload: { action: 'addTransakcja', transakcja: { kwota: 7, id: added.id } },
    });
    expect(deps.refreshPendingCount).toHaveBeenCalled();
    expect(api.addTransakcja).not.toHaveBeenCalled();
  });

  it('edycja i usunięcie trafiają do kolejki z id', async () => {
    const { result, deps } = setup(true);
    await act(async () => { await result.current.editTransaction('a', { kwota: 11 }); });
    await act(async () => { await result.current.deleteTransaction('a'); });

    expect(deps.setTransakcje.mock.calls[0][0]).toEqual([{ id: 'a', kwota: 11, kategoria: 'X', _offline: true }]);
    expect(deps.setTransakcje.mock.calls[1][0]).toEqual([]);
    expect(addToQueue.mock.calls.map(c => [c[0].action, c[0].payload.id])).toEqual([
      ['updateTransakcja', 'a'],
      ['deleteTransakcja', 'a'],
    ]);
  });
});

describe('useTransactionActions — gdy czeka wcześniejsza zmiana tej transakcji (#249)', () => {
  const czekajaca = { kategoria: 'Dom', kwota: 10 };
  const edytuj = async (result, podstawa = czekajaca) => {
    let ok;
    await act(async () => { ok = await result.current.editTransaction('a', { kwota: 11 }, podstawa); });
    return ok;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    czekajacaWersja.mockReturnValue({ wersja: czekajaca });
    zapiszEdycje.mockResolvedValue('zapisana');
    api.updateTransakcja.mockReset().mockResolvedValue({ success: true });
  });
  afterEach(() => { czekajacaWersja.mockReset().mockReturnValue(null); });

  it('edycja online idzie przez kolejkę z wersją, z którą otwarto formularz', async () => {
    const { result, deps } = setup(false);
    expect(await edytuj(result)).toBe(true);
    expect(zapiszEdycje).toHaveBeenCalledWith({ userId: 'u1', id: 'a', transakcja: { kwota: 11 }, podstawa: czekajaca, przed: base[0] });
    expect(api.updateTransakcja).not.toHaveBeenCalled();
    expect(deps.wyslijKolejke).toHaveBeenCalledTimes(1);
    expect(result.current.isSaving).toBe(false);
  });

  it('wysłała się przy otwartym formularzu: online wprost do bazy, offline do kolejki', async () => {
    zapiszEdycje.mockResolvedValue('brak');
    expect(await edytuj(setup(false).result)).toBe(true);
    expect(api.updateTransakcja).toHaveBeenCalledWith('a', { kwota: 11 });
    expect(await edytuj(setup(true).result)).toBe(true);
    expect(addToQueue).toHaveBeenCalledTimes(1);
  });

  it.each([['inna', 'w innej karcie'], ['usuwana', null]])('%s: nic nie zapisuje, formularz zostaje', async (wynik, tekst) => {
    zapiszEdycje.mockResolvedValue(wynik);
    const { result, deps } = setup(false);
    expect(await edytuj(result)).toBe(false);
    expect(api.updateTransakcja).not.toHaveBeenCalled();
    expect(deps.setTransakcje).not.toHaveBeenCalled();
    if (tekst) expect(deps.addToast).toHaveBeenCalledWith(expect.stringContaining(tekst), 'error');
    else expect(deps.onUsuwana).toHaveBeenCalledWith('a');
  });

  it('usunięcie staje za czekającą zmianą i pamięta jej treść', async () => {
    const { result, deps } = setup(false);
    await act(async () => { await result.current.deleteTransaction('a'); });
    expect(api.deleteTransakcja).not.toHaveBeenCalled();
    expect(addToQueue).toHaveBeenCalledWith(expect.objectContaining({ action: 'deleteTransakcja', przed: { id: 'a', kwota: 10, kategoria: 'Dom' } }));
    expect(deps.wyslijKolejke).toHaveBeenCalledTimes(1);
  });

  it('drugie usunięcie tej samej transakcji nie trafia do kolejki', async () => {
    czekajacaWersja.mockReturnValue({ usuwana: true });
    const { result, deps } = setup(true);
    await act(async () => { await result.current.deleteTransaction('a'); });
    expect(addToQueue).not.toHaveBeenCalled();
    expect(deps.onUsuwana).toHaveBeenCalledWith('a');
  });
});

it('pełna pamięć przeglądarki: błąd, a formularz i lista zostają bez zmian', async () => {
  addToQueue.mockImplementationOnce(() => { throw new Error('quota'); });
  const { result, deps } = setup(true);
  let ok;
  await act(async () => { ok = await result.current.addTransaction({ kwota: 7 }); });
  expect(ok).toBe(false);
  expect(deps.setTransakcje).not.toHaveBeenCalled();
  expect(deps.addToast).toHaveBeenCalledWith(expect.stringContaining('Nie udało się zapisać'), 'error');
});

describe('cofnijUsuniete — lista miesiąca po usunięciu zmian bez sieci', () => {
  const okres = { month: 12, year: 2026 };
  const przed = { id: 'a', data: '2026-12-02', kwota: 10 };
  const op = (action, timestamp, payload = { id: 'a' }) => ({ action, timestamp, payload, przed });

  it('dodanie znika z listy', () => {
    const usuniete = [{ action: 'addTransakcja', payload: { transakcja: { id: 'n' } } }];
    expect(cofnijUsuniete([przed, { id: 'n' }], usuniete, [], okres)).toEqual([przed]);
  });

  it('edycja wraca do stanu sprzed niej, chyba że czeka następna', () => {
    const lista = [{ id: 'a', data: '2026-12-02', kwota: 99 }];
    expect(cofnijUsuniete(lista, [op('updateTransakcja', 1)], [], okres)).toEqual([przed]);
    expect(cofnijUsuniete(lista, [op('updateTransakcja', 1)], [op('updateTransakcja', 2)], okres)).toEqual(lista);
  });

  it('usunięta transakcja wraca tylko na listę swojego miesiąca', () => {
    expect(cofnijUsuniete([], [op('deleteTransakcja', 1)], [], okres)).toEqual([przed]);
    expect(cofnijUsuniete([], [op('deleteTransakcja', 1)], [], { month: 11, year: 2026 })).toEqual([]);
  });
});
