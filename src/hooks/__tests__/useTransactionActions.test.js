import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../../services/api', () => ({
  addTransakcja: vi.fn(),
  updateTransakcja: vi.fn(),
  deleteTransakcja: vi.fn(),
}));
vi.mock('../../services/offlineQueue', () => ({
  addToQueue: vi.fn(), czekajacaWersja: vi.fn(() => null), zapiszEdycje: vi.fn(async () => 'brak'), zCzekajacymi: vi.fn((_, t) => t),
}));

import * as api from '../../services/api';
import { addToQueue, czekajacaWersja, zCzekajacymi, zapiszEdycje } from '../../services/offlineQueue';
import { ustawBezTokenu } from '../../lib/odswiezanieTokenu';
import { ustawBiezacego, zapiszWylogowanie } from '../../lib/wlasciciel';
import { cofnijUsuniete, useTransactionActions } from '../useTransactionActions';

const base = [{ id: 'a', kwota: 10, kategoria: 'X' }];
const otwarta = { ...base[0], podstawa: null, zListy: base[0] };

// Lista po n-tej zmianie stanu, liczona od `lista`.
const poZmianie = (deps, n = 0, lista = base) => deps.setTransakcje.mock.calls[n][0](lista);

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
    onZapis: vi.fn(),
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
    expect(api.addTransakcja).toHaveBeenCalledWith({ kwota: 5, id: expect.stringMatching(/^[0-9a-f-]{36}$/) }, 'u1');
    expect(deps.refresh).toHaveBeenCalled();
    expect(deps.addToast).toHaveBeenCalledWith('Transakcja została dodana');
    expect(result.current.isSaving).toBe(false);
  });

  it('błąd zapisu: toast błędu, false (formularz zostaje otwarty)', async () => {
    api.updateTransakcja.mockRejectedValue(new Error('net'));
    const { result, deps } = setup(false);
    let ok;
    await act(async () => { ok = await result.current.editTransaction(otwarta, { ...base[0], kwota: 1 }); });
    expect(ok).toBe(false);
    expect(deps.addToast).toHaveBeenCalledWith('Błąd podczas aktualizacji', 'error');
    expect(deps.refresh).not.toHaveBeenCalled();
  });
});

describe('dodanie, które nie doczekało się tokenu (#271)', () => {
  const nieWyszlo = () => Object.assign(new Error('x'), { name: 'BezTokenu' });
  afterEach(() => ustawBezTokenu(false));
  beforeEach(() => {
    vi.clearAllMocks();
    api.addTransakcja.mockReset();
  });
  const zapisane = () => addToQueue.mock.calls.map(([op]) => [op.action, op.userId, op.payload.transakcja.id ?? op.payload.id, op.payload.transakcja.kwota]);

  it('od razu trafia do kolejki, raz, pod tym samym id i osobą', async () => {
    api.addTransakcja.mockRejectedValue(nieWyszlo());
    ustawBezTokenu(true);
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

describe('zapis, który nie dostał tokenu (#278)', () => {
  const bledy = [
    ['awaria: żądanie nie wyszło', Object.assign(new Error('x'), { name: 'BezTokenu' })],
    ['odmowa: sesja znikła przed wysłaniem', { message: 'ZmianaKonta: x', httpStatus: 0 }],
    ['odmowa po 401', { code: 'PGRST301', message: 'JWT expired', httpStatus: 401, brakSesji: true }],
  ];
  const akcje = {
    dodanie: ['addTransakcja', (r) => r.addTransaction({ id: 'n', kwota: 5 })],
    edycja: ['updateTransakcja', (r) => r.editTransaction(otwarta, { ...base[0], kwota: 5 })],
    usunięcie: ['deleteTransakcja', (r) => r.deleteTransaction('a')],
  };
  const przypadki = Object.entries(akcje).flatMap(([nazwa, [akcja, wykonaj]]) => bledy.map(([opis, blad]) => [nazwa, opis, akcja, wykonaj, blad]));
  const wykonajZ = async (result, wykonaj) => {
    let ok;
    await act(async () => { ok = await wykonaj(result.current); });
    return ok;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    ustawBiezacego('u1', 't');
  });
  afterEach(() => {
    ustawBiezacego(undefined);
    ustawBezTokenu(false);
  });

  it.each(przypadki)('%s, %s: raz do kolejki osoby z chwili kliknięcia', async (_, _opis, akcja, wykonaj, blad) => {
    api[akcja].mockReset().mockImplementation(async () => {
      ustawBiezacego(null); // w trakcie czekania sesja się skończyła
      throw blad;
    });
    const { result, deps } = setup(false);
    expect(await wykonajZ(result, wykonaj)).toBe(true);
    expect(api[akcja]).toHaveBeenCalledTimes(1);
    expect(api[akcja].mock.calls[0].at(-1)).toBe('u1');
    expect(addToQueue.mock.calls.map(([op]) => [op.action, op.userId])).toEqual([[akcja, 'u1']]);
    expect(deps.addToast).not.toHaveBeenCalled(); // powie o tym ekran logowania
    expect(deps.wyslijKolejke).not.toHaveBeenCalled();
  });

  it.each(Object.entries(akcje))('%s bez połączenia z logowaniem: do kolejki, a gdy połączenie jest, od razu wysyłka', async (_, [akcja, wykonaj]) => {
    api[akcja].mockReset().mockRejectedValue(bledy[0][1]);
    ustawBezTokenu(true);
    const { result, deps } = setup(false);
    await wykonajZ(result, wykonaj);
    expect(deps.addToast.mock.calls).toEqual([[expect.stringContaining('zsynchronizuje się po połączeniu')]]);
    expect(deps.wyslijKolejke).not.toHaveBeenCalled();
    ustawBezTokenu(false);
    await wykonajZ(result, wykonaj);
    expect(deps.addToast).toHaveBeenLastCalledWith('Zmiana czeka na wysłanie', 'info');
    expect(deps.wyslijKolejke).toHaveBeenCalledTimes(1);
  });

  it.each(Object.entries(akcje))('%s: „Wyloguj” w trakcie czekania niczego nie zostawia na urządzeniu', async (_, [akcja, wykonaj]) => {
    api[akcja].mockReset().mockImplementation(async () => {
      zapiszWylogowanie();
      ustawBiezacego(null);
      throw bledy[1][1];
    });
    expect(await wykonajZ(setup(false).result, wykonaj)).toBe(false);
    expect(addToQueue).not.toHaveBeenCalled();
  });

  it.each([['z tamtej karty', false, 'budzet_wylogowanie', '1'], ['samo zniknięcie klucza', true, 'budzet_wylogowanie', null], ['inny klucz', true, 'inny', '1']])(
    '„Wyloguj” w innej karcie, zdarzenie: %s', async (_, wKolejce, key, newValue) => {
      api.updateTransakcja.mockReset().mockImplementation(async () => {
        window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
        ustawBiezacego(null);
        throw bledy[1][1];
      });
      expect(await wykonajZ(setup(false).result, akcje.edycja[1])).toBe(wKolejce);
      expect(addToQueue).toHaveBeenCalledTimes(wKolejce ? 1 : 0);
    });

  it.each(Object.entries(akcje))('%s liczy się jako trwające tylko do odpowiedzi', async (_, [akcja, wykonaj]) => {
    let zwolnij;
    let odswiezone;
    api[akcja].mockReset().mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    const { result, deps } = setup(false);
    deps.refresh.mockReturnValue(new Promise(ok => { odswiezone = ok; }));
    let zapis;
    act(() => { zapis = wykonaj(result.current); });
    expect(result.current.wToku).toBe(1);
    await act(async () => { zwolnij({ success: true, id: 'n' }); });
    expect(result.current.wToku).toBe(0);
    await act(async () => { odswiezone(); await zapis; });
  });

  it.each(Object.entries(akcje))('%s bez odpowiedzi serwera: mogło dotrzeć, więc nie trafia do kolejki', async (_, [akcja, wykonaj]) => {
    api[akcja].mockReset().mockRejectedValue({ message: 'Failed to fetch', httpStatus: 0 });
    expect(await wykonajZ(setup(false).result, wykonaj)).toBe(false);
    expect(addToQueue).not.toHaveBeenCalled();
  });

  it('usunięcie kliknięte dwa razy: w kolejce jedno', async () => {
    api.deleteTransakcja.mockReset().mockRejectedValue(bledy[0][1]);
    czekajacaWersja.mockReturnValueOnce(null).mockReturnValueOnce({ usuwana: true });
    const { result, deps } = setup(false);
    expect(await wykonajZ(result, akcje['usunięcie'][1])).toBe(true);
    expect(addToQueue).not.toHaveBeenCalled();
    expect(deps.addToast).not.toHaveBeenCalled();
  });

  it('edycja, gdy inna karta dopisała w tym czasie swoją: nie nadpisuje jej', async () => {
    api.updateTransakcja.mockReset().mockRejectedValue(bledy[0][1]);
    zapiszEdycje.mockResolvedValueOnce('inna');
    expect(await wykonajZ(setup(false).result, akcje.edycja[1])).toBe(false);
    expect(addToQueue).not.toHaveBeenCalled();
  });
});

describe('edycja zapisuje tylko zmienione pola (#255)', () => {
  const pelna = { id: 'a', data: '2026-12-02', typ: 'Wydatek', kwota: 40, kategoria: 'Jedzenie', podkategoria: null, osoba: 'Ala', komentarz: null };
  const start = { ...pelna, podstawa: null, zListy: pelna };
  const { id: _id, ...bezId } = pelna;
  const formularz = (zmiany) => ({ ...bezId, podkategoria: '', komentarz: '', ...zmiany });
  const zapisz = async (result, zmiany, edytowana = start) => {
    let ok;
    await act(async () => { ok = await result.current.editTransaction(edytowana, formularz(zmiany)); });
    return ok;
  };
  const wyslane = () => api.updateTransakcja.mock.calls.map(([, t]) => t.zmienione);
  beforeEach(() => {
    vi.clearAllMocks();
    zapiszEdycje.mockReset().mockResolvedValue('brak');
    api.updateTransakcja.mockReset().mockResolvedValue({ success: true });
  });

  it('online: pełna treść i lista zmienionych pól', async () => {
    const { result, deps } = setup(false);
    expect(await zapisz(result, { kwota: 50 })).toBe(true);
    expect(api.updateTransakcja).toHaveBeenCalledWith('a', { ...formularz({ kwota: 50 }), zmienione: ['kwota'] }, 'u1');
    expect(deps.onZapis).toHaveBeenCalledWith('a', expect.objectContaining({ zmienione: ['kwota'] }));
  });

  it.each([['online', false], ['offline', true]])('bez zmian (%s): żadnego żądania ani wpisu', async (_, isOffline) => {
    const { result, deps } = setup(isOffline);
    expect(await zapisz(result, {})).toBe(true);
    expect(deps.addToast.mock.calls).toEqual([['Nic nie zmieniono', 'info']]);
    for (const fn of [api.updateTransakcja, addToQueue, zapiszEdycje, deps.onZapis, deps.setTransakcje, deps.refresh]) expect(fn).not.toHaveBeenCalled();
  });

  it('po próbie o nieznanym wyniku pole przywrócone też się wysyła, a po odmowie nie', async () => {
    const { result } = setup(false);
    api.updateTransakcja.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'LIMIT_CZASU' }));
    await zapisz(result, { kwota: 50 });
    await zapisz(result, { osoba: 'Ola' });
    expect(wyslane()).toEqual([['kwota'], ['kwota', 'osoba']]);
    // Nowy formularz nie pamięta prób z poprzedniego.
    api.updateTransakcja.mockRejectedValueOnce(Object.assign(new Error('x'), { httpStatus: 400 }));
    const nowy = { ...start };
    await zapisz(result, { kwota: 60 }, nowy);
    await zapisz(result, { komentarz: 'x' }, nowy);
    expect(wyslane().slice(2)).toEqual([['kwota'], ['komentarz']]);
  });

  it('offline: do kolejki z listą pól, a na liście miesiąca bez niej', async () => {
    const { result, deps } = setup(true);
    await zapisz(result, { komentarz: 'x' });
    expect(addToQueue.mock.calls[0][0].payload).toEqual({ action: 'updateTransakcja', id: 'a', transakcja: { ...formularz({ komentarz: 'x' }), zmienione: ['komentarz'] } });
    expect(poZmianie(deps)).toEqual([{ ...base[0], komentarz: 'x', _offline: true }]);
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
    expect(api.addTransakcja.mock.calls).toEqual([[{ id: 'n', kwota: 5 }, 'u1'], [{ id: 'n', kwota: 5 }, 'u1']]);
    expect(api.updateTransakcja).not.toHaveBeenCalled();
  });

  it('z poprawioną kwotą: dosyła edycję z bieżącą treścią, także gdy sama edycja się urwała', async () => {
    api.addTransakcja.mockRejectedValueOnce(limit()).mockResolvedValue(juzJest);
    api.updateTransakcja.mockRejectedValueOnce(limit());
    const { result } = setup(false);
    await dodaj(result, { id: 'n', kwota: 5 });
    expect(await dodaj(result, { id: 'n', kwota: 7 })).toBe(false);
    expect(await dodaj(result, { id: 'n', kwota: 7 })).toBe(true);
    expect(api.updateTransakcja.mock.calls).toEqual([1, 2].map(() => ['n', { kwota: 7, zmienione: ['kwota'] }, 'u1']));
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
    expect(poZmianie(deps, 0, lista)).toEqual([base[0], { id: 'n', kwota: 7, _offline: true }]);
  });
});

it('edycja usuniętej na innym urządzeniu: mówi o tym, odświeża listę, formularz zostaje (#247)', async () => {
  api.updateTransakcja.mockRejectedValueOnce(Object.assign(new Error('x'), { brakTransakcji: true }));
  const { result, deps } = setup(false);
  let ok;
  await act(async () => { ok = await result.current.editTransaction(otwarta, { ...base[0], kwota: 1 }); });
  expect(ok).toBe(false);
  expect(deps.addToast).toHaveBeenLastCalledWith(expect.stringContaining('nie ma już w budżecie'), 'error');
  expect(deps.refresh).toHaveBeenCalledWith(false);
});

describe('useTransactionActions — offline', () => {
  beforeEach(() => vi.clearAllMocks());

  it('dodanie: UUID od razu, optymistycznie w stanie i w kolejce z userId', async () => {
    const { result, deps } = setup(true);
    await act(async () => { await result.current.addTransaction({ kwota: 7 }); });

    const next = poZmianie(deps);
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
    await act(async () => { await result.current.editTransaction(otwarta, { ...base[0], kwota: 11 }); });
    await act(async () => { await result.current.deleteTransaction('a'); });

    expect(poZmianie(deps)).toEqual([{ id: 'a', kwota: 11, kategoria: 'X', _offline: true }]);
    expect(poZmianie(deps, 1)).toEqual([]);
    expect(addToQueue.mock.calls.map(c => [c[0].action, c[0].payload.id])).toEqual([
      ['updateTransakcja', 'a'],
      ['deleteTransakcja', 'a'],
    ]);
  });
});

// Między kliknięciem a zapisem listę mogło zmienić odświeżenie z innego urządzenia (#280).
it.each([
  ['dodanie', (r) => r.addTransaction({ id: 'n', kwota: 5 }), ['b', 'a', 'n']],
  ['edycja', (r) => r.editTransaction(otwarta, { ...base[0], kwota: 99 }), ['b', 'a']],
  ['usunięcie', (r) => r.deleteTransaction('a'), ['b']],
])('offline, %s: lista liczona od aktualnego stanu, nie z chwili kliknięcia', async (_, wykonaj, ids) => {
  vi.clearAllMocks();
  const { result, deps } = setup(true);
  await act(async () => { await wykonaj(result.current); });
  const obok = { id: 'b', kwota: 7 };
  const lista = poZmianie(deps, 0, [obok, { ...base[0], komentarz: 'z innego urządzenia' }]);
  expect(lista.map(t => t.id)).toEqual(ids);
  expect(lista[0]).toBe(obok);
  if (ids.length === 2) expect(lista[1]).toMatchObject({ kwota: 99, komentarz: 'z innego urządzenia' });
});

describe('useTransactionActions — gdy czeka wcześniejsza zmiana tej transakcji (#249)', () => {
  const czekajaca = { kategoria: 'Dom', kwota: 10 };
  const edytuj = async (result, podstawa = czekajaca) => {
    let ok;
    const start = { ...base[0], ...podstawa };
    await act(async () => { ok = await result.current.editTransaction({ ...start, podstawa }, { ...start, kwota: 11 }); });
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
    expect(zapiszEdycje).toHaveBeenCalledWith({ userId: 'u1', id: 'a', transakcja: { id: 'a', kategoria: 'Dom', kwota: 11, zmienione: ['kwota'] }, podstawa: czekajaca, przed: base[0] });
    expect(api.updateTransakcja).not.toHaveBeenCalled();
    expect(deps.wyslijKolejke).toHaveBeenCalledTimes(1);
    expect(result.current.isSaving).toBe(false);
  });

  it('wysłała się przy otwartym formularzu: online wprost do bazy, offline do kolejki', async () => {
    zapiszEdycje.mockResolvedValue('brak');
    expect(await edytuj(setup(false).result)).toBe(true);
    expect(api.updateTransakcja).toHaveBeenCalledWith('a', expect.objectContaining({ kwota: 11, zmienione: ['kwota'] }), 'u1');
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
    zCzekajacymi.mockImplementationOnce((_, t) => ({ ...t, ...czekajaca }));
    const { result, deps } = setup(false);
    await act(async () => { await result.current.deleteTransaction('a'); });
    expect(api.deleteTransakcja).not.toHaveBeenCalled();
    expect(addToQueue).toHaveBeenCalledWith(expect.objectContaining({ action: 'deleteTransakcja', przed: { id: 'a', kwota: 10, kategoria: 'Dom' } }));
    expect(zCzekajacymi).toHaveBeenCalledWith('u1', base[0]);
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
    const nastepna = op('updateTransakcja', 2, { id: 'a', transakcja: { kwota: 10, komentarz: 'b', zmienione: ['komentarz'] } });
    expect(cofnijUsuniete(lista, [op('updateTransakcja', 1)], [nastepna], okres)).toEqual([{ id: 'a', data: '2026-12-02', kwota: 10, komentarz: 'b' }]);
    expect(cofnijUsuniete([], [op('updateTransakcja', 1)], [nastepna, op('deleteTransakcja', 3)], okres)).toEqual([]);
  });

  it('usunięta transakcja wraca tylko na listę swojego miesiąca', () => {
    expect(cofnijUsuniete([], [op('deleteTransakcja', 1)], [], okres)).toEqual([przed]);
    expect(cofnijUsuniete([], [op('deleteTransakcja', 1)], [], { month: 11, year: 2026 })).toEqual([]);
  });
});
