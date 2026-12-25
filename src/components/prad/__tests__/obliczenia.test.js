import { describe, it, expect } from 'vitest';
import { ciagMiesiecy, irr, miesiaceBezFaktury, okresyFaktur, pelnyMiesiac, stanZwrotu, sumaZnanych } from '../obliczenia';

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

it('suma znanych: brak danych to null, nie 0', () => {
  expect(sumaZnanych([null, undefined])).toBeNull();
  expect(sumaZnanych([null, 2, 0])).toBe(2);
});

describe('miesiące', () => {
  const licznik = (miesiac, kompletnosc_bil_proc, pobor_bil_kwh = 1) => ({ miesiac, zrodlo: 'licznik_godzinowy', pobor_bil_kwh, kompletnosc_bil_proc });
  it('ciąg bez dziur, bez miesięcy z samą pogodą na brzegach', () => {
    const ciag = ciagMiesiecy([licznik('2024-11-01', 0, null), licznik('2024-12-01', 100), licznik('2025-02-01', 100), licznik('2025-03-01', 0, null)]);
    expect(ciag.map(m => m.miesiac)).toEqual(['2024-12-01', '2025-01-01', '2025-02-01']);
    expect(pelnyMiesiac(ciag[1])).toBe(false);
  });
  it('próg 99% godzin', () => {
    expect([98.9, 99].map(k => pelnyMiesiac(licznik('2025-01-01', k)))).toEqual([false, true]);
  });
});

describe('stan zwrotu', () => {
  const model = [2024, 2025, 2026, 2027].map((rok, i) => ({ rok, czy_prognoza: rok > 2024, skumulowana: i, pozostalo: 10 - rok + 2015 }));
  const stan = (data_zwrotu, dzis) => stanZwrotu({ data_zwrotu }, model, dzis);
  it('przed datą i po niej w roku bez pełnych danych', () => {
    expect(stan('2025-06-10', '2025-06-09')).toEqual({ stan: 'przed', prognoza: true });
    expect(stan('2025-06-10', '2025-06-10')).toMatchObject({ stan: 'zwrocona', prognoza: true, zysk: { rok: 2025, prognoza: true } });
  });
  it('rok zwrotu z danymi: bez prognozy, zysk na koniec bieżącego roku', () => {
    expect(stan('2024-06-10', '2026-01-02')).toEqual({ stan: 'zwrocona', prognoza: false, zysk: { kwota: 1, rok: 2026, prognoza: true } });
    expect(stan('2024-06-10', '2040-01-02').zysk.rok).toBe(2027);
  });
  it('brak daty: horyzont albo brak danych', () => {
    expect(stan(null, '2025-01-01').stan).toBe('poza');
    expect(stanZwrotu({ data_zwrotu: null }, [{ rok: 2025, skumulowana: null }], '2025-01-01').stan).toBe('brak');
  });
});
