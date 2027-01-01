import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { utworzPlan } from '../planOdswiezania';

// Wypisane, a nie z importu: bez `energia` Prąd na Pulpicie by się nie odświeżał.
const WSZYSTKO = ['transakcje', 'kategorie', 'osoby', 'transakcje_dowody', 'budzety', 'zobowiazania', 'energia', 'oszczednosci', 'paliwo', 'media'];

let oglos, wolno, plan;
beforeEach(() => {
  vi.useFakeTimers();
  oglos = vi.fn();
  wolno = true;
  plan = utworzPlan({ oglos, czyWolno: () => wolno });
});
afterEach(() => {
  plan.zamknij();
  vi.useRealTimers();
});

describe('zdarzenia z bazy', () => {
  it('seria setek zdarzeń daje jedno odświeżenie i tylko zmienionych tabel', () => {
    for (let i = 0; i < 300; i++) plan.zmiana('transakcje_dowody');
    plan.zmiana('transakcje');
    vi.advanceTimersByTime(399);
    expect(oglos).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(oglos.mock.calls).toEqual([[['transakcje_dowody', 'transakcje']]]);
    vi.advanceTimersByTime(60_000);
    expect(oglos).toHaveBeenCalledTimes(1);
  });

  it('długa seria odświeża co 2 s, a nie dopiero na końcu', () => {
    for (let i = 0; i < 50; i++) {
      plan.zmiana('transakcje');
      vi.advanceTimersByTime(100);
    }
    expect(oglos).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(400);
    expect(oglos).toHaveBeenCalledTimes(3);
  });
});

describe('wszystko', () => {
  it('kilka zdarzeń powrotu naraz to jedno pobranie, następne po 10 s', () => {
    vi.advanceTimersByTime(60_000);
    for (let i = 0; i < 3; i++) plan.wszystko();
    vi.advanceTimersByTime(100);
    expect(oglos.mock.calls).toEqual([[WSZYSTKO]]);
    plan.wszystko();
    vi.advanceTimersByTime(9_999);
    expect(oglos).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1); // czekało, nie przepadło
    expect(oglos).toHaveBeenCalledTimes(2);
  });

  it('tuż po starcie nie powtarza pierwszego pobrania', () => {
    plan.wszystko(0);
    vi.advanceTimersByTime(9_000);
    expect(oglos).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(oglos).toHaveBeenCalledTimes(1);
  });

  it('wcześniejszy termin wygrywa i kasuje późniejszy', () => {
    vi.advanceTimersByTime(60_000);
    plan.wszystko(3000);
    vi.advanceTimersByTime(1000);
    plan.wszystko(0);
    vi.advanceTimersByTime(0);
    expect(oglos).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(oglos).toHaveBeenCalledTimes(1);
  });

  it('nie wstrzymuje zmian z bazy i obejmuje zaległe', () => {
    plan.wszystko(); // za 10 s
    plan.zmiana('osoby');
    vi.advanceTimersByTime(400);
    expect(oglos.mock.calls).toEqual([[['osoby']]]);
    vi.advanceTimersByTime(9_500);
    plan.zmiana('osoby');
    vi.advanceTimersByTime(100);
    expect(oglos.mock.calls[1]).toEqual([WSZYSTKO]);
    vi.advanceTimersByTime(5_000);
    expect(oglos).toHaveBeenCalledTimes(2);
  });
});

it('gdy nie wolno, czeka na `wznow` i niczego nie gubi', () => {
  wolno = false;
  plan.zmiana('budzety');
  vi.advanceTimersByTime(5_000);
  expect(oglos).not.toHaveBeenCalled();
  wolno = true;
  plan.wznow();
  vi.advanceTimersByTime(0);
  expect(oglos.mock.calls).toEqual([[['budzety']]]);
});
