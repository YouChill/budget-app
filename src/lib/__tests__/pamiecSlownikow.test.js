import { beforeEach, expect, it } from 'vitest';
import { wczytajSlowniki, zapiszSlowniki } from '../pamiecSlownikow';

const LISTY = { kategorie: { Wydatek: { Dom: [] } }, osoby: ['Ala'] };
beforeEach(() => localStorage.clear());

it('listy A widzi tylko A, a zapis B je zastępuje', () => {
  zapiszSlowniki('A', LISTY);
  expect(wczytajSlowniki('A')).toEqual(LISTY);
  expect(wczytajSlowniki('B')).toBeNull();
  expect(wczytajSlowniki(undefined)).toBeNull();
  zapiszSlowniki('B', { ...LISTY, osoby: ['Ola'] });
  expect(wczytajSlowniki('A')).toBeNull();
});

it('po wylogowaniu spóźniona odpowiedź nic nie zapisuje', () => {
  zapiszSlowniki(null, LISTY);
  expect(localStorage).toHaveLength(0);
});

it('uszkodzony wpis się nie liczy', () => {
  for (const wpis of ['{', 'null', '{"osoba":"A"}', '{"osoba":"A","kategorie":{},"osoby":"x"}',
    '{"osoba":"A","kategorie":{},"osoby":[{"nazwa":"x"}]}', '{"osoba":"A","kategorie":{"Wydatek":{"Dom":[{"a":1}]}},"osoby":[]}',
    '{"osoba":"A","kategorie":{"Wydatek":["Dom"]},"osoby":[]}', '{"osoba":"A","kategorie":{"Wydatek":null},"osoby":[]}']) {
    localStorage.setItem('budzet_slowniki', wpis);
    expect(wczytajSlowniki('A')).toBeNull();
  }
});
