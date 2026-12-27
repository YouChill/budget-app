import { describe, it, expect } from 'vitest';
import { limityMiesiaca, wykorzystanieBudzetow } from '../utils/budzety';

const okres = { month: 12, year: 2026 };
const tx = (kategoria, kwota, typ = 'Wydatek') => ({ kategoria, kwota, typ });
const mies = (kategoria, limit, miesiac = 12) => ({ kategoria, limit, zakres: 'monthly', miesiac, rok: 2026 });

describe('wykorzystanieBudzetow', () => {
  it('liczy tylko kategorie z dodatnim limitem na ten miesiąc', () => {
    const transakcje = [tx('Jedzenie', 150.1), tx('Jedzenie', '49.9'), tx('Transport', 30), tx('Inne', 999), tx('Jedzenie', 500, 'Przychód')];
    const budzety = [mies('Jedzenie', 400), { kategoria: 'Transport', limit: '100', zakres: 'yearly', miesiac: null, rok: 2026 }, mies('Inne', 0), mies('Dom', 50, 11)];
    expect(wykorzystanieBudzetow(transakcje, budzety, okres)).toEqual({ wydano: 230, limit: 500, przekroczone: [] });
  });

  it('wyczerpany limit widać, choć suma się mieści', () => {
    const wynik = wykorzystanieBudzetow([tx('Transport', 100)], [mies('Jedzenie', 900), mies('Transport', 100)], okres);
    expect(wynik).toEqual({ wydano: 100, limit: 1000, przekroczone: ['Transport'] });
  });

  it('bez limitów nie ma wykorzystania', () => {
    expect(wykorzystanieBudzetow([tx('Jedzenie', 10)], [], okres)).toBeNull();
    expect(wykorzystanieBudzetow([tx('Jedzenie', 10)], [mies('Jedzenie', 0)], okres)).toBeNull();
  });
});

describe('limity osób', () => {
  const kto = (osoba, wpis) => ({ ...wpis, osoba });
  const transakcje = [kto('A', tx('Jedzenie', 300)), kto('B', tx('Jedzenie', 100)), kto(null, tx('Jedzenie', 50))];

  it('każda osoba ma swój limit i tylko swoje wydatki, „Wszyscy" wszystkie', () => {
    const budzety = [kto('B', mies('Jedzenie', 200)), kto('A', mies('Jedzenie', 300)), kto('', mies('Jedzenie', 1000))];
    expect(limityMiesiaca(transakcje, budzety, okres).map(l => [l.osoba, l.wydano, l.limit])).toEqual([['', 450, 1000], ['A', 300, 300], ['B', 100, 200]]);
    expect(wykorzystanieBudzetow(transakcje, budzety, okres)).toEqual({ wydano: 450, limit: 1000, przekroczone: ['Jedzenie (A)'] });
  });

  it('bez limitu dla wszystkich sumują się limity osób', () => {
    const budzety = [kto('A', mies('Jedzenie', 400)), kto('B', mies('Jedzenie', 200)), mies('Transport', 100)];
    expect(wykorzystanieBudzetow(transakcje, budzety, okres)).toEqual({ wydano: 400, limit: 700, przekroczone: [] });
  });
});
