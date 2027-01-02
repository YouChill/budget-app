import { describe, expect, it, vi } from 'vitest';
import { liczone, nanies } from '../niewyslane';

vi.mock('../../services/api', () => ({}));

const A = { id: 'a', data: '2026-12-02', typ: 'Wydatek', kwota: 10, kategoria: 'X', podkategoria: null, osoba: 'O', komentarz: 'k' };
const B = { ...A, id: 'b', kwota: 20 };
const op = (action, id, reszta = {}) => ({ id: `${action}-${id}`, action, payload: { id, ...reszta.payload }, ...reszta.op });
const dodaj = (t) => ({ id: `add-${t.id}`, action: 'addTransakcja', payload: { transakcja: t } });
const zmien = (przed, pola, zmienione = Object.keys(pola)) => op('updateTransakcja', przed.id, { payload: { transakcja: { ...przed, ...pola, zmienione } }, op: { przed } });
const usun = (t) => op('deleteTransakcja', t.id, { op: { przed: t } });
const GRUDZIEN = { month: 12, year: 2026 };
const naMiesiac = (lista, operacje, okres = GRUDZIEN) => nanies(lista, operacje, okres, { oznacz: true });
const skrot = (lista) => lista.map(t => [t.id, t.kwota, t.niewyslana]);

describe('nanies', () => {
  it('bez zmian oddaje tę samą listę', () => {
    const lista = [A];
    expect(naMiesiac(lista, [])).toBe(lista);
  });

  it('dodanie, edycja i usunięcie: oznaczone, a do sum wchodzi skutek', () => {
    const lista = naMiesiac([A, B], [dodaj({ ...A, id: 'n', kwota: 5 }), zmien(A, { kwota: 11 }), usun(B)]);
    expect(skrot(lista)).toEqual([['a', 11, 'edycja'], ['b', 20, 'usuniecie'], ['n', 5, 'dodanie']]);
    expect(liczone(lista).map(t => t.id)).toEqual(['a', 'n']);
    expect(lista[0]).not.toHaveProperty('zmienione');
  });

  it('edycja zmienia tylko swoje pola: reszta z serwera', () => {
    const [wynik] = naMiesiac([{ ...A, komentarz: 'nowszy' }], [zmien(A, { kwota: 11 })]);
    expect(wynik).toMatchObject({ kwota: 11, komentarz: 'nowszy' });
  });

  it('kilka zmian jednej transakcji: dodanie z edycją to nadal dodanie, a z usunięciem nic', () => {
    const n = { ...A, id: 'n' };
    expect(skrot(naMiesiac([], [dodaj(n), zmien(n, { kwota: 7 })]))).toEqual([['n', 7, 'dodanie']]);
    expect(naMiesiac([], [dodaj(n), usun(n)])).toEqual([]);
  });

  it('dodanie, które dotarło mimo błędu, liczy się raz', () => {
    expect(skrot(naMiesiac([A], [dodaj(A)]))).toEqual([['a', 10, 'dodanie']]);
  });

  it('zmiana daty przenosi między miesiącami, a w roku zostaje', () => {
    const przeniesiona = zmien(A, { data: '2026-11-30' });
    expect(naMiesiac([A], [przeniesiona])).toEqual([]);
    expect(skrot(naMiesiac([], [przeniesiona], { month: 11, year: 2026 }))).toEqual([['a', 10, 'edycja']]);
    expect(skrot(naMiesiac([A], [przeniesiona], { year: 2026 }))).toEqual([['a', 10, 'edycja']]);
  });

  it('wpisy z innych miesięcy nie trafiają na listę', () => {
    expect(naMiesiac([A], [dodaj({ ...A, id: 'n', data: '2026-11-02' }), usun({ ...B, data: '2026-11-02' })])).toEqual([A]);
  });

  it('transakcja usunięta tymczasem na innym urządzeniu nie wraca', () => {
    expect(naMiesiac([B], [zmien(A, { kwota: 11 }), usun(A)])).toEqual([B]);
  });

  it('uszkodzony wpis bez treści jest pomijany', () => {
    expect(naMiesiac([A], [op('addTransakcja', 'x')])).toEqual([A]);
  });

  it('bez oznaczania (zmiany już wysłane): sam skutek', () => {
    expect(nanies([A, B], [zmien(A, { kwota: 11 }), usun(B)], GRUDZIEN, { oznacz: false })).toEqual([{ ...A, kwota: 11 }]);
  });
});
