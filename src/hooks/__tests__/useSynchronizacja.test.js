import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const kanal = vi.hoisted(() => ({ props: null }));
vi.mock('../useRealtimeSync', () => ({ useRealtimeSync: (props) => { kanal.props = props; } }));

import { TABELE, poZmianie } from '../../lib/zmianyDanych';
import { useSynchronizacja } from '../useSynchronizacja';

let ogloszenia, wypisz, ukryta;
const czas = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));
const zdarzenie = (cel, nazwa) => act(() => { cel.dispatchEvent(new Event(nazwa)); });
const uruchom = (props = {}) => renderHook((p) => useSynchronizacja(p), {
  initialProps: { userId: 'u1', isOffline: false, wstrzymane: false, ...props },
});

beforeEach(() => {
  vi.useFakeTimers();
  ukryta = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => ukryta);
  ogloszenia = [];
  wypisz = poZmianie(TABELE, (t) => ogloszenia.push(t));
});
afterEach(() => {
  wypisz();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useSynchronizacja', () => {
  it('powrót do aplikacji: visibilitychange, pageshow i focus razem to jedno odświeżenie', async () => {
    uruchom();
    await czas(60_000);
    ukryta = true;
    zdarzenie(document, 'visibilitychange');
    await czas(60_000);
    expect(ogloszenia).toEqual([]);
    ukryta = false;
    zdarzenie(document, 'visibilitychange');
    zdarzenie(window, 'pageshow');
    zdarzenie(window, 'focus');
    await czas(60_000);
    expect(ogloszenia).toEqual([TABELE]);
  });

  it('samo focus wystarcza (iOS w trybie PWA)', async () => {
    uruchom();
    await czas(60_000);
    zdarzenie(window, 'focus');
    await czas(100);
    expect(ogloszenia).toEqual([TABELE]);
  });

  it('zmiany przy ukrytej karcie czekają na powrót', async () => {
    uruchom();
    await czas(60_000);
    ukryta = true;
    kanal.props.onZmiana('osoby');
    await czas(5_000);
    expect(ogloszenia).toEqual([]);
    ukryta = false;
    zdarzenie(document, 'visibilitychange');
    await czas(20_000);
    expect(ogloszenia.flat()).toContain('osoby');
  });

  it('powrót sieci: odświeża zestawiony kanał, a bez niego po 3 s', async () => {
    const { rerender } = uruchom();
    const p = { userId: 'u1', wstrzymane: false };
    await czas(60_000);
    rerender({ ...p, isOffline: true });
    zdarzenie(window, 'focus');
    await czas(60_000);
    expect(ogloszenia).toEqual([]);
    rerender({ ...p, isOffline: false });
    await czas(0);
    ogloszenia.length = 0;
    rerender({ ...p, isOffline: true });
    await czas(60_000);
    rerender({ ...p, isOffline: false });
    await czas(1000);
    expect(ogloszenia).toEqual([]);
    act(() => kanal.props.onPolaczono());
    await czas(0);
    expect(ogloszenia).toEqual([TABELE]);
    await czas(60_000);
    expect(ogloszenia).toHaveLength(1);

    rerender({ ...p, isOffline: true });
    rerender({ ...p, isOffline: false });
    await czas(2999);
    expect(ogloszenia).toHaveLength(1);
    await czas(1);
    expect(ogloszenia).toHaveLength(2);
  });

  it('w trakcie wysyłania zmian offline czeka, potem odświeża', async () => {
    const { rerender } = uruchom({ wstrzymane: true });
    kanal.props.onZmiana('transakcje');
    await czas(5_000);
    expect(ogloszenia).toEqual([]);
    rerender({ userId: 'u1', isOffline: false, wstrzymane: false });
    await czas(0);
    expect(ogloszenia).toEqual([['transakcje']]);
  });

  it('po odmontowaniu nic nie ogłasza', async () => {
    const { unmount } = uruchom();
    kanal.props.onZmiana('transakcje');
    unmount();
    zdarzenie(window, 'focus');
    await czas(60_000);
    expect(ogloszenia).toEqual([]);
  });
});
