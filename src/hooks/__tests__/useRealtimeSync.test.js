import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { on, removeChannel } = vi.hoisted(() => ({ on: vi.fn(), removeChannel: vi.fn() }));
vi.mock('../../lib/supabase', () => {
  const kanal = { on: (...a) => { on(...a); return kanal; }, subscribe: () => kanal };
  return { supabase: { channel: () => kanal, removeChannel } };
});
vi.mock('../../services/api', () => ({
  getUserProfile: vi.fn().mockResolvedValue({ household_id: 'h1' }),
}));

import { useRealtimeSync } from '../useRealtimeSync';

describe('useRealtimeSync', () => {
  beforeEach(() => vi.clearAllMocks());

  it('subskrybuje tabele w schemacie budzet z filtrem gospodarstwa i sprząta kanały', async () => {
    const user = { id: 'u1' };
    const onChange = vi.fn();
    const { unmount } = renderHook(() => useRealtimeSync({ user, isOffline: false, onChange }));
    await waitFor(() => expect(on).toHaveBeenCalledTimes(3));

    const konfiguracje = on.mock.calls.map(([, k]) => k);
    expect(konfiguracje.map((k) => k.table).sort()).toEqual(['kategorie', 'osoby', 'transakcje']);
    for (const k of konfiguracje) expect(k).toMatchObject({ schema: 'budzet', filter: 'household_id=eq.h1' });

    on.mock.calls[0][2]();
    expect(onChange).toHaveBeenCalledTimes(1);
    unmount();
    expect(removeChannel).toHaveBeenCalledTimes(3);
  });
});
