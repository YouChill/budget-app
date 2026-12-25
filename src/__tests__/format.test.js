import { describe, it, expect } from 'vitest';
import { formatOsKwot } from '../utils/format';

describe('formatOsKwot — etykiety osi kwot', () => {
  it.each([
    [0, '0'],
    [250, '250'],
    [900, '900'],
    [999, '999'],
    [1000, '1k'],
    [1500, '1,5k'],
    [12000, '12k'],
    [-250, '-250'],
    [-1000, '-1k'],
    [-15000, '-15k'],
  ])('%s → %s', (kwota, etykieta) => {
    expect(formatOsKwot(kwota)).toBe(etykieta);
  });

  it('sąsiednie podziałki nie dostają tej samej ani przekłamanej etykiety', () => {
    expect([1250, 1300, 2250].map(formatOsKwot)).toEqual(['1,25k', '1,3k', '2,25k']);
  });
});
