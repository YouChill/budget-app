import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../../services/offlineQueue', () => ({
  getQueuedOperations: vi.fn(),
  processQueue: vi.fn(),
}));

import { getQueuedOperations, processQueue } from '../../services/offlineQueue';
import { usePendingOperations } from '../usePendingOperations';

describe('usePendingOperations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getQueuedOperations.mockReturnValue([]);
  });

  it('zwraca początkową liczbę oczekujących operacji', () => {
    getQueuedOperations.mockReturnValue([{}, {}, {}]);
    const { result } = renderHook(() =>
      usePendingOperations({ isOffline: false, onSynced: vi.fn(), addToast: vi.fn() })
    );
    expect(result.current.pendingCount).toBe(3);
    expect(result.current.isSyncing).toBe(false);
  });

  it('nie uruchamia sync gdy zawsze online (żadna zmiana offline→online)', async () => {
    const { result } = renderHook(() =>
      usePendingOperations({ isOffline: false, onSynced: vi.fn(), addToast: vi.fn() })
    );
    await new Promise(r => setTimeout(r, 0));
    expect(processQueue).not.toHaveBeenCalled();
    expect(result.current.isSyncing).toBe(false);
  });

  it('uruchamia processQueue po zmianie offline→online z niepustą kolejką', async () => {
    getQueuedOperations.mockReturnValue([{ id: 1 }, { id: 2 }]);
    processQueue.mockImplementation(async () => {
      getQueuedOperations.mockReturnValue([]); // wysłane znikają z kolejki
      return { succeeded: 2, failed: 0 };
    });
    const onSynced = vi.fn().mockResolvedValue();
    const addToast = vi.fn();

    const { rerender, result } = renderHook(
      ({ isOffline }) => usePendingOperations({ isOffline, onSynced, addToast }),
      { initialProps: { isOffline: true } }
    );

    rerender({ isOffline: false });

    await waitFor(() => {
      expect(processQueue).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(onSynced).toHaveBeenCalled();
    });
    expect(addToast).toHaveBeenCalledWith(expect.stringContaining('2'));
    expect(result.current.pendingCount).toBe(0);
  });

  it('pusta kolejka po powrocie online: bez sync, ale dane do odświeżenia', async () => {
    const onSynced = vi.fn();
    getQueuedOperations.mockReturnValue([]);
    const { rerender } = renderHook(
      ({ isOffline }) => usePendingOperations({ isOffline, onSynced, addToast: vi.fn() }),
      { initialProps: { isOffline: true } }
    );
    rerender({ isOffline: false });
    await new Promise(r => setTimeout(r, 10));
    expect(processQueue).not.toHaveBeenCalled();
    await waitFor(() => expect(onSynced).toHaveBeenCalledTimes(1));
  });

  it('wyświetla toast błędu gdy część operacji nie powiodła się', async () => {
    getQueuedOperations.mockReturnValue([{ id: 1 }, { id: 2 }]);
    processQueue.mockResolvedValue({ succeeded: 1, failed: 1 });
    const addToast = vi.fn();

    const { rerender } = renderHook(
      ({ isOffline }) => usePendingOperations({ isOffline, onSynced: vi.fn(), addToast }),
      { initialProps: { isOffline: true } }
    );
    rerender({ isOffline: false });

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(expect.stringContaining('1'), 'error');
    });
  });

  it('refreshPendingCount aktualizuje licznik z aktualnego stanu kolejki', () => {
    getQueuedOperations.mockReturnValue([]);
    const { result } = renderHook(() =>
      usePendingOperations({ isOffline: false, onSynced: vi.fn(), addToast: vi.fn() })
    );
    expect(result.current.pendingCount).toBe(0);
    getQueuedOperations.mockReturnValue([{}, {}]);
    act(() => {
      result.current.refreshPendingCount();
    });
    expect(result.current.pendingCount).toBe(2);
  });

  it('po zalogowaniu (online) synchronizuje zaległe operacje tego użytkownika', async () => {
    getQueuedOperations.mockReturnValue([{ id: 1 }]);
    processQueue.mockResolvedValue({ succeeded: 1, failed: 0 });
    const onSynced = vi.fn().mockResolvedValue();

    const { rerender } = renderHook(
      ({ userId }) => usePendingOperations({ isOffline: false, userId, onSynced, addToast: vi.fn() }),
      { initialProps: { userId: undefined } }
    );
    expect(processQueue).not.toHaveBeenCalled();

    rerender({ userId: 'user-1' });
    await waitFor(() => expect(processQueue).toHaveBeenCalledWith('user-1', expect.anything()));
    expect(getQueuedOperations).toHaveBeenCalledWith('user-1');
    await waitFor(() => expect(onSynced).toHaveBeenCalled());

    // ponowny render z tym samym użytkownikiem nie synchronizuje drugi raz
    rerender({ userId: 'user-1' });
    await new Promise(r => setTimeout(r, 10));
    expect(processQueue).toHaveBeenCalledTimes(1);
  });

  it('licznik po wysyłce liczy to, co naprawdę zostało, także niewysłane przez brak sesji', async () => {
    getQueuedOperations.mockReturnValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
    processQueue.mockImplementation(async () => {
      getQueuedOperations.mockReturnValue([{ id: 2 }, { id: 3 }]); // przerwane po pierwszej
      return { succeeded: 1, failed: 0, dropped: 0 };
    });
    const { result } = renderHook(() =>
      usePendingOperations({ isOffline: false, userId: 'user-1', onSynced: vi.fn(), addToast: vi.fn() }));
    await waitFor(() => expect(result.current.isSyncing).toBe(false));
    await waitFor(() => expect(processQueue).toHaveBeenCalled());
    await waitFor(() => expect(result.current.pendingCount).toBe(2));
  });

  it('po odmontowaniu (wylogowanie) każe przerwać wysyłkę i nie odświeża danych (#200)', async () => {
    getQueuedOperations.mockReturnValue([{ id: 1 }]);
    let zwolnij;
    processQueue.mockReturnValue(new Promise(ok => { zwolnij = ok; }));
    const onSynced = vi.fn();
    const { unmount } = renderHook(() =>
      usePendingOperations({ isOffline: false, userId: 'user-1', onSynced, addToast: vi.fn() }));
    await waitFor(() => expect(processQueue).toHaveBeenCalled());
    const { przerwij } = processQueue.mock.lastCall[1];
    expect(przerwij()).toBe(false);
    unmount();
    expect(przerwij()).toBe(true);
    await act(async () => { zwolnij({ succeeded: 1, failed: 0 }); });
    expect(onSynced).not.toHaveBeenCalled();
  });
});
