import { describe, it, expect } from 'vitest';
import { wykorzystanieBudzetow } from '../utils/budzety';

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
