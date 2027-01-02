import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// Prawdziwa kolejka w localStorage, zamockowane samo API.
vi.mock('../../services/api', () => ({ processOfflineOperation: vi.fn() }));

import { processOfflineOperation } from '../../services/api';
import { addToQueue, getQueuedOperations } from '../../services/offlineQueue';
import { usePendingOperations } from '../usePendingOperations';
import { wlaczBlokady } from '../../test/blokady';

wlaczBlokady();

const blad = (httpStatus) => Object.assign(new Error('x'), { httpStatus });
const dodaj = (id, userId = 'u1') => addToQueue({ action: 'addTransakcja', userId, payload: { transakcja: { id } } });
const zmien = (id) => addToQueue({ action: 'updateTransakcja', userId: 'u1', payload: { id, transakcja: {} } });
const proby = () => processOfflineOperation.mock.calls.length;
const mija = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let ukryta;
const pokazKarte = (widoczna) => act(async () => {
  ukryta = !widoczna;
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
});

const uruchom = async (poczatkowe = {}) => {
  const onSynced = vi.fn().mockResolvedValue();
  const addToast = vi.fn();
  const hook = renderHook((p) => usePendingOperations({ onSynced, addToast, ...p }), {
    initialProps: { isOffline: false, userId: 'u1', ...poczatkowe },
  });
  await mija(0);
  return { ...hook, onSynced, addToast, stan: () => hook.result.current };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  ukryta = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => ukryta);
  processOfflineOperation.mockReset().mockResolvedValue({ success: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('kiedy rusza wysyłka', () => {
  it('po zalogowaniu wysyła zaległe zmiany tylko tego użytkownika i odświeża dane', async () => {
    dodaj('1'); dodaj('2'); dodaj('3', 'u2');
    const { stan, onSynced, addToast, rerender } = await uruchom();
    expect(proby()).toBe(2);
    expect(stan()).toMatchObject({ pendingCount: 0, isSyncing: false });
    expect(getQueuedOperations('u2')).toHaveLength(1);
    expect(onSynced).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls).toEqual([['Wysłano 2 zmiany']]);
    rerender({ isOffline: false, userId: 'u1' });
    await mija(60_000);
    expect(proby()).toBe(2);
  });

  it('offline tylko liczy; po powrocie sieci wysyła', async () => {
    dodaj('1');
    const { stan, rerender } = await uruchom({ isOffline: true });
    await mija(60_000);
    expect(proby()).toBe(0);
    expect(stan().pendingCount).toBe(1);
    rerender({ isOffline: false, userId: 'u1' });
    await mija(0);
    expect(proby()).toBe(1);
    expect(stan().pendingCount).toBe(0);
  });

  it('pusta kolejka po powrocie sieci: dane i tak się odświeżają', async () => {
    const { rerender, onSynced } = await uruchom({ isOffline: true });
    rerender({ isOffline: false, userId: 'u1' });
    await mija(0);
    expect(proby()).toBe(0);
    expect(onSynced).toHaveBeenCalledTimes(1);
  });

  it('zmiana dopisana w trakcie wysyłki idzie zaraz po niej', async () => {
    dodaj('1');
    processOfflineOperation.mockImplementationOnce(async () => { zmien('1'); });
    const { stan } = await uruchom();
    await mija(1000);
    expect(proby()).toBe(2);
    expect(stan().pendingCount).toBe(0);
  });

  it('po odmontowaniu (wylogowanie) przerywa, nie odświeża i nie ponawia (#200)', async () => {
    dodaj('1'); dodaj('2');
    let zwolnij;
    processOfflineOperation.mockReturnValueOnce(new Promise(ok => { zwolnij = ok; }));
    const { unmount, onSynced } = await uruchom();
    unmount();
    zwolnij();
    await mija(600_000);
    expect(proby()).toBe(1);
    expect(onSynced).not.toHaveBeenCalled();
  });
});

describe('ponawianie', () => {
  it('błąd przejściowy: 15 s, 30 s, 1 min… najwyżej co 5 min, bez powiadomień', async () => {
    dodaj('1');
    processOfflineOperation.mockRejectedValue(blad(503));
    const { stan, addToast, onSynced } = await uruchom();
    expect(proby()).toBe(1);
    let ile = 1;
    for (const s of [15, 30, 60, 120, 240, 300, 300]) {
      await mija(s * 1000 - 1);
      expect(proby()).toBe(ile);
      await mija(1);
      expect(proby()).toBe(++ile);
    }
    expect(stan().pendingCount).toBe(1);
    expect(addToast).not.toHaveBeenCalled();
    expect(onSynced).not.toHaveBeenCalled();

    processOfflineOperation.mockResolvedValue({ success: true });
    await mija(300_000);
    expect(stan().pendingCount).toBe(0);
    expect(onSynced).toHaveBeenCalledTimes(1);
  });

  it('wyjątek z samej kolejki też się ponawia i nie zostawia „Wysyłanie…”', async () => {
    dodaj('1');
    const request = vi.spyOn(navigator.locks, 'request').mockImplementationOnce(async (_n, _o, fn) => { fn(null); throw new Error('x'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { stan } = await uruchom();
    expect(proby()).toBe(0);
    expect(stan().isSyncing).toBe(false);
    await mija(15_000);
    expect(proby()).toBe(1);
    request.mockRestore();
  });

  it('po sukcesie odstęp liczy się od nowa', async () => {
    dodaj('1');
    processOfflineOperation.mockImplementation(async (op) => {
      if (op.payload.transakcja.id === '1') throw blad(503);
    });
    await uruchom();
    await mija(15_000);
    await mija(30_000); // następna za minutę
    dodaj('2');
    await mija(60_000);
    expect(getQueuedOperations('u1')).toHaveLength(1);
    const ile = proby();
    await mija(14_999);
    expect(proby()).toBe(ile);
    await mija(1);
    expect(proby()).toBe(ile + 1);
  });

  it('odrzucona czeka na użytkownika; „Wyślij ponownie" próbuje też jej', async () => {
    dodaj('1');
    processOfflineOperation.mockRejectedValue(blad(400));
    const { stan, addToast } = await uruchom();
    await mija(3_600_000);
    expect(proby()).toBe(1);
    expect(stan().operacje).toEqual([expect.objectContaining({ blad: 'dane' })]);
    expect(addToast).not.toHaveBeenCalled();
    await act(async () => { await stan().wyslij({ reczna: true }); });
    expect(proby()).toBe(2);
    expect(addToast).toHaveBeenCalledWith(expect.stringContaining('Nie udało się wysłać zmiany (1)'), 'error');
  });

  it('w ukrytej karcie nie ponawia; rusza po powrocie do niej', async () => {
    dodaj('1');
    processOfflineOperation.mockRejectedValue(blad(0));
    await uruchom();
    await pokazKarte(false);
    await mija(3_600_000);
    expect(proby()).toBe(1);
    await pokazKarte(true);
    expect(proby()).toBe(2);
  });

  it('utrata sieci odwołuje ponowienie', async () => {
    dodaj('1');
    processOfflineOperation.mockRejectedValue(blad(0));
    const { rerender } = await uruchom();
    rerender({ isOffline: true, userId: 'u1' });
    await mija(3_600_000);
    expect(proby()).toBe(1);
  });

  it('wysyłka w toku: „Wyślij ponownie" nie zaczyna drugiej', async () => {
    dodaj('1');
    let zwolnij;
    processOfflineOperation.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    const { stan } = await uruchom();
    expect(stan().isSyncing).toBe(true);
    await act(async () => { await stan().wyslij({ reczna: true }); });
    expect(proby()).toBe(1);
    await act(async () => { zwolnij(); });
    expect(stan().isSyncing).toBe(false);
  });

  it('kolejka zmieniona w innej karcie: licznik od razu, wysyłka po odstępie', async () => {
    const { stan } = await uruchom();
    dodaj('1');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'budget_offline_queue' })); });
    expect(stan().pendingCount).toBe(1);
    expect(proby()).toBe(0);
    await mija(15_000);
    expect(proby()).toBe(1);
  });
});

describe('co już dotarło, a lista może tego nie mieć (#243)', () => {
  const zmianaObok = () => act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'budget_offline_queue' })); });
  const wyslane = (stan) => stan().wyslane.map(({ op }) => op.payload.transakcja.id);

  it('wysłane stąd, po kolei; odrzucone i usunięte przez użytkownika nie', async () => {
    dodaj('1'); dodaj('2'); dodaj('3');
    processOfflineOperation.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(blad(400)).mockResolvedValueOnce({ success: true });
    const { stan } = await uruchom();
    expect(wyslane(stan)).toEqual(['1', '3']);
    await act(async () => { await stan().usun(stan().operacje[0].id); });
    expect(wyslane(stan)).toEqual(['1', '3']);
  });

  it('wysłane przez inną kartę: zostają do pobrania nowej listy, jednego na całą serię', async () => {
    const { stan, onSynced } = await uruchom();
    dodaj('1'); dodaj('2');
    zmianaObok();
    for (const ile of [1, 0]) {
      localStorage.setItem('budget_offline_queue', JSON.stringify(getQueuedOperations().slice(-ile || 2)));
      zmianaObok();
    }
    expect(wyslane(stan)).toEqual(['1', '2']);
    expect(onSynced).not.toHaveBeenCalled();
    await mija(1000);
    expect(onSynced).toHaveBeenCalledTimes(1);
  });

  it('bez sieci zmiana znikająca w innej karcie została usunięta, nie wysłana', async () => {
    dodaj('1');
    const { stan, onSynced } = await uruchom({ isOffline: true });
    localStorage.clear();
    zmianaObok();
    await mija(5000);
    expect(stan()).toMatchObject({ pendingCount: 0, wyslane: [] });
    expect(onSynced).not.toHaveBeenCalled();
  });
});

describe('usuwanie z listy', () => {
  it('usuwa, odświeża dane i wysyła to, co czekało za usuniętą', async () => {
    zmien('1');
    processOfflineOperation.mockRejectedValueOnce(blad(400));
    const { stan, onSynced } = await uruchom();
    zmien('1');
    act(() => stan().refreshPendingCount());
    expect(stan().pendingCount).toBe(2);
    await act(async () => { await stan().usun(stan().operacje[0].id); });
    await mija(0);
    expect(proby()).toBe(2);
    expect(stan().pendingCount).toBe(0);
    expect(onSynced).toHaveBeenCalled();
  });

  it('ponowienie odwołane przez utratę sieci nie wstrzymuje zmiany czekającej za usuniętą', async () => {
    zmien('1'); zmien('1'); dodaj('x');
    processOfflineOperation.mockImplementation(async (op) => {
      if (op.action === 'addTransakcja') throw blad(500);
      if (proby() === 1) throw blad(422);
    });
    const { stan, rerender } = await uruchom();
    expect(stan().operacje.map(op => op.blad)).toEqual(['dane', undefined, 'serwer']);
    rerender({ isOffline: true, userId: 'u1' });
    await act(async () => { await stan().usun(stan().operacje[2].id); });
    rerender({ isOffline: false, userId: 'u1' });
    await mija(0);
    expect(stan().pendingCount).toBe(2);
    await act(async () => { await stan().usun(stan().operacje[0].id); });
    await mija(0);
    expect(stan().pendingCount).toBe(0);
  });

  it('w trakcie wysyłki odmawia', async () => {
    dodaj('1');
    processOfflineOperation.mockReturnValue(new Promise(() => {}));
    const { stan, addToast } = await uruchom();
    await act(async () => { expect(await stan().usun(stan().operacje[0].id)).toEqual([]); });
    expect(stan().pendingCount).toBe(1);
    expect(addToast).toHaveBeenCalledWith('Trwa wysyłanie. Spróbuj usunąć za chwilę.', 'error');
  });
});
