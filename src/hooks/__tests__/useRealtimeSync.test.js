import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const stan = vi.hoisted(() => ({ kanaly: [], setAuth: null }));
vi.mock('../../lib/supabase', () => ({
  supabase: {
    channel: (nazwa, opcje) => {
      const kanal = {
        nazwa, opcje, nasluchy: [], usuniety: false,
        on: (_typ, konfiguracja, fn) => { kanal.nasluchy.push({ ...konfiguracja, fn }); return kanal; },
        subscribe: (fn) => { kanal.status = fn; return kanal; },
      };
      stan.kanaly.push(kanal);
      return kanal;
    },
    // Jak w realtime-js: usunięcie zgłasza jeszcze CLOSED.
    removeChannel: async (kanal) => { kanal.usuniety = true; kanal.status('CLOSED'); },
    realtime: { setAuth: (...a) => stan.setAuth(...a) },
  },
}));
vi.mock('../../services/api', () => ({ getUserProfile: vi.fn() }));
vi.mock('../../utils/logger', () => ({ logger: { warn: vi.fn() } }));

import * as api from '../../services/api';
import { logger } from '../../utils/logger';
import { useRealtimeSync } from '../useRealtimeSync';

const czas = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const ostatni = () => stan.kanaly.at(-1);
const status = (...a) => act(async () => ostatni().status(...a));
const otwarte = () => stan.kanaly.filter(k => !k.usuniety);

let onZmiana, onPolaczono;
const uruchom = async (props = {}) => {
  const hook = renderHook((p) => useRealtimeSync({ onZmiana, onPolaczono, ...p }), {
    initialProps: { userId: 'u1', isOffline: false, ...props },
  });
  await czas();
  return hook;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  stan.kanaly = [];
  stan.setAuth = vi.fn().mockResolvedValue();
  api.getUserProfile.mockResolvedValue({ household_id: 'h1' });
  onZmiana = vi.fn();
  onPolaczono = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useRealtimeSync', () => {
  it('jeden kanał na sześć tabel budzet, z filtrem gospodarstwa', async () => {
    await uruchom();
    expect(stan.kanaly).toHaveLength(1);
    expect(ostatni().nasluchy.map(n => n.table).sort()).toEqual(
      ['budzety', 'kategorie', 'osoby', 'transakcje', 'transakcje_dowody', 'zobowiazania']);
    for (const n of ostatni().nasluchy) {
      expect(n).toMatchObject({ event: '*', schema: 'budzet', filter: 'household_id=eq.h1' });
    }
    ostatni().nasluchy.find(n => n.table === 'budzety').fn();
    expect(onZmiana.mock.calls).toEqual([['budzety']]);
  });

  it('dołącza dopiero z aktualnym tokenem', async () => {
    let gotowy;
    stan.setAuth.mockReturnValue(new Promise(ok => { gotowy = ok; }));
    await uruchom();
    expect(stan.kanaly).toHaveLength(0);
    await act(async () => gotowy());
    expect(stan.kanaly).toHaveLength(1);
  });

  it('ta sama osoba (odświeżony token) nie zrywa kanału, inna i wylogowanie tak', async () => {
    const { rerender } = await uruchom();
    rerender({ userId: 'u1', isOffline: false });
    await czas();
    expect(stan.kanaly).toHaveLength(1);
    api.getUserProfile.mockResolvedValue({ household_id: 'h2' });
    rerender({ userId: 'u2', isOffline: false });
    await czas();
    expect(otwarte()).toHaveLength(1);
    expect(ostatni().nasluchy[0].filter).toBe('household_id=eq.h2');
    rerender({ userId: undefined, isOffline: false });
    expect(otwarte()).toHaveLength(0);
    await czas(600_000);
    expect(otwarte()).toHaveLength(0);
  });

  it('zdarzenia zamkniętego kanału są pomijane', async () => {
    const { unmount } = await uruchom();
    const kanal = ostatni();
    unmount();
    kanal.nasluchy[0].fn();
    kanal.status('SUBSCRIBED');
    expect(onZmiana).not.toHaveBeenCalled();
    expect(onPolaczono).not.toHaveBeenCalled();
  });

  it('odmontowany, zanim wrócił profil, nie zakłada kanału', async () => {
    let oddaj;
    api.getUserProfile.mockReturnValue(new Promise(ok => { oddaj = ok; }));
    const { unmount } = await uruchom();
    unmount();
    await act(async () => oddaj({ household_id: 'h1' }));
    expect(stan.kanaly).toHaveLength(0);
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])('%s: nowy kanał, a po połączeniu jedno zgłoszenie', async (blad) => {
    await uruchom();
    await status('SUBSCRIBED');
    expect(onPolaczono).toHaveBeenCalledTimes(1);
    await status(blad);
    expect(otwarte()).toHaveLength(0);
    await czas(2000);
    expect(otwarte()).toHaveLength(1);
    await status('SUBSCRIBED');
    expect(onPolaczono).toHaveBeenCalledTimes(2);
  });

  it('trwały błąd: coraz rzadsze próby i jeden wpis w logu', async () => {
    await uruchom();
    for (let i = 0; i < 12; i++) {
      await status('CHANNEL_ERROR', new Error('brak publikacji'));
      await czas(5 * 60_000);
    }
    expect(stan.kanaly).toHaveLength(13);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    await status('CHANNEL_ERROR');
    await czas(4 * 60_000);
    expect(stan.kanaly).toHaveLength(13);
  });

  it('kanał zrywany zaraz po połączeniu nie zeruje odstępów, stabilny zeruje', async () => {
    await uruchom();
    for (const odstep of [2000, 4000, 8000]) {
      await status('SUBSCRIBED');
      await status('CLOSED');
      const ile = stan.kanaly.length;
      await czas(odstep - 1);
      expect(stan.kanaly).toHaveLength(ile);
      await czas(1);
      expect(stan.kanaly).toHaveLength(ile + 1);
    }
    expect(logger.warn).toHaveBeenCalledTimes(1);
    await status('SUBSCRIBED');
    await czas(30_000);
    await status('CLOSED');
    const ile = stan.kanaly.length;
    await czas(2000);
    expect(stan.kanaly).toHaveLength(ile + 1);
  });

  it('nieudane pobranie profilu też jest ponawiane', async () => {
    api.getUserProfile.mockRejectedValueOnce(new Error('Failed to fetch'));
    await uruchom();
    expect(stan.kanaly).toHaveLength(0);
    await czas(2000);
    expect(stan.kanaly).toHaveLength(1);
  });

  it('powrót do aplikacji łączy od razu, nie dubluje działającego kanału', async () => {
    await uruchom();
    await status('CHANNEL_ERROR');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    await czas();
    expect(stan.kanaly).toHaveLength(2);
    await status('SUBSCRIBED');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await czas(600_000);
    expect(stan.kanaly).toHaveLength(2);
  });

  it('bez sieci zamyka kanał, po powrocie zakłada nowy', async () => {
    const { rerender } = await uruchom();
    rerender({ userId: 'u1', isOffline: true });
    expect(otwarte()).toHaveLength(0);
    rerender({ userId: 'u1', isOffline: false });
    await czas();
    expect(otwarte()).toHaveLength(1);
  });
});
