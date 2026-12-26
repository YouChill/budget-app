import { describe, expect, it } from 'vitest';
import { POLA, czyTylkoZmienione, poZapisie, polaZapisu, polacz, przenies, wartosciGrup, zmienionePola } from '../zmianyTransakcji';

const A = { id: 't1', data: '2026-11-02', typ: 'Wydatek', kwota: 40, kategoria: 'Jedzenie', podkategoria: 'Zakupy', osoba: 'Ala', komentarz: null };
const KATEGORIE = ['typ', 'kategoria', 'podkategoria'];

describe('zmienionePola', () => {
  it('to samo zapisane inaczej (formularz, kolejka, baza) to nie zmiana', () => {
    expect(zmienionePola([A], { ...A, kwota: '40.00', komentarz: '' })).toEqual([]);
    expect(zmienionePola([{ ...A, data: '2026-11-02T00:00:00', kwota: -40 }], A)).toEqual([]);
  });
  it.each([
    ['data', '2026-11-03', ['data']], ['kwota', 40.01, ['kwota']], ['osoba', 'Ola', ['osoba']], ['komentarz', 'x', ['komentarz']],
    ['typ', 'Przychód', KATEGORIE], ['kategoria', 'Dom', KATEGORIE], ['podkategoria', '', KATEGORIE],
  ])('%s: zależne pola idą razem', (pole, wartosc, oczekiwane) => {
    expect(zmienionePola([A], { ...A, [pole]: wartosc })).toEqual(oczekiwane);
  });
  it('liczy się różnica względem którejkolwiek z wersji', () => {
    expect(zmienionePola([A, { ...A, kwota: 50 }], { ...A, komentarz: 'x' })).toEqual(['kwota', 'komentarz']);
  });
});

it('bez poprawnej listy pól zapisują się wszystkie (wpis starszej wersji)', () => {
  for (const zmienione of [undefined, null, [], 'kwota', ['nieznane']]) {
    expect(polaZapisu({ ...A, zmienione })).toEqual(POLA);
    expect(czyTylkoZmienione({ ...A, zmienione })).toBe(false);
  }
  expect(polaZapisu({ ...A, zmienione: ['kwota', 'household_id'] })).toEqual(['kwota']);
});

it('zmiany różnych pól składają się w każdej kolejności, a kategoria zostaje w całości', () => {
  const kwota = { ...A, kwota: 50, zmienione: ['kwota'] };
  const kategoria = { ...A, kategoria: 'Dom', podkategoria: '', zmienione: KATEGORIE };
  const wynik = { ...A, kwota: 50, kategoria: 'Dom', podkategoria: '' };
  expect(poZapisie(poZapisie(A, kwota), kategoria)).toEqual(wynik);
  expect(poZapisie(poZapisie(A, kategoria), kwota)).toEqual(wynik);
});

it('przenies: cudze pola z nowego stanu, własne zostają', () => {
  expect(przenies({ ...A, kwota: 50, zmienione: ['kwota'] }, { ...A, kwota: 1, osoba: 'Ola' }))
    .toEqual({ ...A, kwota: 50, osoba: 'Ola', zmienione: ['kwota'] });
});

describe('polacz', () => {
  it('suma pól obu edycji', () => {
    expect(polacz({ ...A, zmienione: ['komentarz'] }, { ...A, kwota: 5, zmienione: ['kwota'] })).toEqual({ ...A, kwota: 5, zmienione: ['kwota', 'komentarz'] });
  });
  it('edycja wpisu ze starszej wersji nadal zapisuje wszystko', () => {
    expect(polacz(A, { ...A, kwota: 5, zmienione: ['kwota'] })).toEqual({ ...A, kwota: 5 });
  });
});

it('wartosciGrup: tylko wskazane pola, kategoria razem', () => {
  expect(Object.keys(wartosciGrup(A))).toEqual(['data', 'typ', 'kwota', 'osoba', 'komentarz']);
  expect(wartosciGrup(A, KATEGORIE)).toEqual({ typ: '["Wydatek","Jedzenie","Zakupy"]' });
});
