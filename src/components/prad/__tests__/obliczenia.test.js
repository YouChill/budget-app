import { describe, it, expect } from 'vitest';
import { ekstrapolacja, irr, miesiaceBezFaktury, okresyFaktur, uzupelnijDni } from '../obliczenia';

const f = (okres_od, okres_do, kwota_brutto) => ({ okres_od, okres_do, kwota_brutto });

describe('irr', () => {
  it('znane przypadki', () => {
    expect(irr([-100, 110])).toBeCloseTo(0.1, 6);
    expect(irr([-100, 60, 60])).toBeCloseTo(0.130662, 5);
    expect(irr([-100, 50])).toBeCloseTo(-0.5, 6);
  });
  it.each([[null], [[]], [[-100]], [[-100, null]], [[100, 100]]])('%j → null', (p) => expect(irr(p)).toBeNull());
});

describe('faktury', () => {
  it('koszt okresu sumuje dokumenty z korektą i notą, bez dzielenia na miesiące', () => {
    const wynik = okresyFaktur([f('2025-01-01', '2025-06-30', 100.1), f('2025-01-01', '2025-06-30', -20.2), f('2025-07-01', '2025-07-31', 5)]);
    expect(wynik.map(o => [o.od, o.koszt, o.dokumenty.length])).toEqual([['2025-07-01', 5, 1], ['2025-01-01', 79.9, 2]]);
  });
  it('dokument bez kwoty → koszt nieznany, nie zaniżony', () => {
    expect(okresyFaktur([f('2025-01-01', '2025-01-31', 10), f('2025-01-01', '2025-01-31', null)])[0].koszt).toBeNull();
  });
  it('brak faktury tylko dla zakończonych miesięcy bez okresu', () => {
    const okresy = okresyFaktur([f('2025-01-01', '2025-06-30', 1), f('2025-08-01', '2025-08-31', 1)]);
    expect(miesiaceBezFaktury(okresy, 2025, '2025-10-15')).toEqual(['2025-07-01', '2025-09-01']);
  });
});

it('oś dni bez dziur', () => {
  expect(uzupelnijDni([{ data: '2024-02-28', x: 1 }], '2024-02-28', '2024-03-01'))
    .toEqual([{ data: '2024-02-28', x: 1 }, { data: '2024-02-29' }, { data: '2024-03-01' }]);
});

it('ekstrapolacja: poniżej najniższej temperatury sezonu', () => {
  expect(ekstrapolacja({ regresja_temp_min_c: -3 }, -5)).toBe(true);
  expect(ekstrapolacja({ regresja_temp_min_c: -8 }, -5)).toBe(false);
});
