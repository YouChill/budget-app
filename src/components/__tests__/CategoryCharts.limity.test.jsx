import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import CategoryCharts from '../CategoryCharts';

const tx = (id, osoba, kwota) => ({ id, osoba, kwota, typ: 'Wydatek', kategoria: 'Jedzenie' });
const limit = (osoba, ile) => ({ kategoria: 'Jedzenie', osoba, limit: ile, zakres: 'monthly', miesiac: 12, rok: 2026, zrodlo: 'monthly', rocznyLimit: null });
const wiersz = (budgets) => {
  render(<CategoryCharts transakcje={[tx('1', 'Osoba A', 300), tx('2', 'Osoba B', 100)]} budgets={budgets} currentPeriod={{ month: 12, year: 2026 }} />);
  return screen.getByRole('button', { name: /^Jedzenie/ }).textContent.replace(/\s+/g, ' ');
};

it('kategoria z limitami dwóch osób pokazuje oba, każdy z wydatkami swojej osoby', () => {
  expect(wiersz([limit('Osoba B', 200), limit('Osoba A', 300)]))
    .toBe('Jedzenie400 złOsoba A: 300 zł,100% z 300 złPrzekroczonoOsoba B: 100 zł,50% z 200 zł');
});

it('jeden limit dla wszystkich: jak dotąd, bez imienia', () => {
  expect(wiersz([limit('', 500)])).toBe('Jedzenie400 zł80% z 500 złBlisko limitu');
});

it('wspólny limit obok limitu osoby jest podpisany', () => {
  expect(wiersz([limit('Osoba B', 200), limit('', 1000)]))
    .toBe('Jedzenie400 złWszyscy: 400 zł,40% z 1000 złOsoba B: 100 zł,50% z 200 zł');
});

it('skąd jest limit: roczny albo miesięczny zamiast rocznego', () => {
  const roczny = { ...limit('Osoba A', 1000), zakres: 'yearly', miesiac: null, zrodlo: 'yearly' };
  expect(wiersz([roczny, { ...limit('Osoba B', 200), rocznyLimit: 300 }]))
    .toBe('Jedzenie400 złOsoba A: 300 zł,30% z 1000 zł(roczny)Osoba B: 100 zł,50% z 200 zł(nadpisany, roczny: 300 zł)');
});
