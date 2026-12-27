import { describe, it, expect } from 'vitest';
import { dniPompy, zmianyNaWykresie, chwilaZWarszawy, ciagMiesiecy, czasWarszawski, ekstrapolacja, liczbaZPola, uzupelnijDni, irr, miesiaceBezFaktury, oddaniePv, okresyFaktur, pelnyMiesiac, poczatekPv, produkcjaPv, stanZwrotu, sumaZnanych, ostatniPelnyMiesiac } from '../obliczenia';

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

describe('granice „brak faktury"', () => {
  const okresy = okresyFaktur([f('2025-03-20', '2025-04-15', 1)]);
  it('od miesiąca pierwszej faktury; miesiąc dotknięty okresem ma fakturę', () => {
    expect(miesiaceBezFaktury(okresy, 2025, '2025-07-01')).toEqual(['2025-05-01', '2025-06-01']);
    expect(miesiaceBezFaktury(okresy, 2024, '2025-07-01')).toEqual([]);
  });
  it('miesiąc liczy się dopiero po swoim ostatnim dniu', () => {
    expect(miesiaceBezFaktury(okresy, 2025, '2025-05-31')).toEqual([]);
    expect(miesiaceBezFaktury(okresy, 2025, '2025-06-01')).toEqual(['2025-05-01']);
  });
  it('bez faktur nie ma miesięcy bez faktury', () => {
    expect(miesiaceBezFaktury([], 2025, '2026-01-01')).toEqual([]);
  });
});

it('prognoza nie jest rachunkiem', () => {
  const prognoza = { ...f('2025-07-01', '2025-07-31', 99), typ: 'prognoza' };
  expect(okresyFaktur([prognoza, f('2025-06-01', '2025-06-30', 5)]).map(o => o.koszt)).toEqual([5]);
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

it('oddanie: sezon jest pełny od 95% dni', () => {
  const doby = (n) => Array.from({ length: n }, (_, i) => ({
    data: new Date(Date.UTC(2023, 6, 1 + i)).toISOString().slice(0, 10), oddanie_kwh: 1, naslonecznienie_kwh_m2: 1, godziny_brak_odczytu: 0,
  }));
  const pelny = (n) => oddaniePv(doby(n), [{ od: '2023-01-01', moc_kw: 1 }], '2023-01-01')[0].pelny;
  expect([346, 347].map(pelny)).toEqual([false, true]);
});

describe('fotowoltaika na 1 kWp', () => {
  it('początek: pierwszy pełny miesiąc po uruchomieniu', () => {
    const moce = [{ od: '2021-05-15', moc_kw: 4 }];
    expect(poczatekPv({ uruchomienie: '2021-05-15', moce })).toBe('2021-06-01');
    expect(poczatekPv({ uruchomienie: '2021-12-01', moce })).toBe('2021-12-01');
    expect(poczatekPv({ uruchomienie: null, moce })).toBe('2021-06-01');
    expect(poczatekPv({ uruchomienie: '2021-05-15', moce: [] })).toBeNull();
  });

  const miesiac = (m, slonce, moc, wydajnosc, auto = 10) => {
    const produkcja_kwh = slonce * moc * wydajnosc;
    return {
      miesiac: m, naslonecznienie_kwh_m2: slonce, produkcja_kwh, uzysk_kwh_kwp: moc ? produkcja_kwh / moc : null,
      produkcja_na_naslonecznienie: produkcja_kwh / slonce, autokonsumpcja_kwh: auto,
    };
  };

  const lato = ['2021-07-01', '2021-08-01', '2021-09-01'];

  it('rozbudowa od 1. dnia miesiąca nie zmienia wskaźnika, miesiące sprzed pracy odpadają', () => {
    const wynik = produkcjaPv([
      miesiac('2021-04-01', 100, 0, 0), miesiac('2021-05-01', 150, 4, 0.1, 60), miesiac('2021-06-01', 150, 4, 0.8),
      miesiac(lato[0], 150, 4, 0.8, 48), miesiac(lato[1], 100, 8, 0.8, 64), miesiac(lato[2], 50, 8, 0.8, 32),
    ], [{ od: '2021-05-15', moc_kw: 4 }, { od: '2021-08-01', moc_kw: 8 }], '2021-06-01');
    expect(wynik.map(s => [s.sezon, s.miesiace])).toEqual([['2020/21', 1], ['2021/22', 3]]);
    expect(wynik[1].wskaznik).toBeCloseTo(0.8, 6);
    expect(wynik[1].autoProc).toBeCloseTo(10, 6);
  });

  it('miesiąc rozbudowy po 1. dniu i miesiąc z oddaniem ponad produkcję tylko w kWh', () => {
    const dobre = lato.map(m => miesiac(m, 100, 4, 0.8, 32));
    const rozbudowa = miesiac('2021-10-01', 100, 6, 0.2, 5);
    const zlyOdczyt = { ...miesiac('2021-11-01', 100, 8, 0.1, -20), oddanie_kwh: 100 };
    const [s] = produkcjaPv([...dobre, rozbudowa, zlyOdczyt], [{ od: '2021-10-12', moc_kw: 8 }], '2021-06-01');
    expect(s).toMatchObject({ miesiace: 5, miesiaceWskaznika: 3 });
    expect(s.wskaznik).toBeCloseTo(0.8, 6);
    expect(s.autoProc).toBeCloseTo(10, 6);
    expect(s.produkcja).toBeCloseTo(3 * 320 + 120 + 80, 6);
  });

  it('poniżej 3 miesięcy: kWh są, wskaźnik i autokonsumpcja puste', () => {
    const wynik = (n) => produkcjaPv(lato.slice(0, n).map(m => miesiac(m, 100, 4, 0.8)), [], '2021-06-01')[0];
    expect(wynik(2)).toMatchObject({ produkcja: 640, wskaznik: null, autoProc: null });
    expect(wynik(3).wskaznik).toBeCloseTo(0.8, 6);
    expect(wynik(3).autoProc).not.toBeNull();
  });

  it('pełny sezon: 12 miesięcy produkcji, najwyżej jeden pominięty', () => {
    const rok = Array.from({ length: 12 }, (_, i) => miesiac(new Date(Date.UTC(2021, 6 + i, 1)).toISOString().slice(0, 10), 100, 4, 0.8));
    const pelny = (w, moce = []) => produkcjaPv(w, moce, '2021-06-01')[0].pelny;
    expect(pelny(rok)).toBe(true);
    expect(pelny(rok, [{ od: '2021-10-12', moc_kw: 8 }])).toBe(true);
    expect(pelny(rok, [{ od: '2021-10-12', moc_kw: 6 }, { od: '2022-02-12', moc_kw: 8 }])).toBe(false);
    expect(pelny(rok.slice(1))).toBe(false);
  });

  it('oddanie: poniżej 30 dób bez wyniku', () => {
    const doby = (n) => Array.from({ length: n }, (_, i) => ({ data: `2023-07-${String(i + 1).padStart(2, '0')}`, oddanie_kwh: 2, naslonecznienie_kwh_m2: 1, godziny_brak_odczytu: 0 }));
    const wskaznik = (n) => oddaniePv(doby(n), [{ od: '2023-01-01', moc_kw: 4 }], '2023-01-01')[0].wskaznik;
    expect([29, 30].map(wskaznik)).toEqual([null, 0.5]);
  });

  it('produkcja bez pogody zostaje, wskaźnik pusty', () => {
    const bezPogody = { ...miesiac('2021-07-01', 100, 4, 0.8), naslonecznienie_kwh_m2: null, produkcja_na_naslonecznienie: null };
    expect(produkcjaPv([bezPogody], [], '2021-06-01')).toMatchObject([{ produkcja: 320, wskaznik: null, miesiaceWskaznika: 0 }]);
  });

  it('miesiąc bez kompletu nasłonecznienia nie wchodzi do wskaźnika, ale do produkcji tak', () => {
    const bezSlonca = { ...miesiac('2021-08-01', 100, 4, 0.8), naslonecznienie_kwh_m2: 5, produkcja_na_naslonecznienie: null };
    const [s] = produkcjaPv([miesiac('2021-07-01', 150, 4, 0.8), miesiac('2021-09-01', 50, 4, 0.8), miesiac('2021-10-01', 50, 4, 0.8), bezSlonca], [], '2021-06-01');
    expect(s).toMatchObject({ miesiace: 4, miesiaceWskaznika: 3, produkcja: 1120 });
    expect(s.wskaznik).toBeCloseTo(0.8, 6);
  });

  it('oddanie: moc z danego dnia, te same dni roku, bez dób niepełnych', () => {
    const moce = [{ od: '2023-01-01', moc_kw: 4 }, { od: '2024-07-16', moc_kw: 8 }];
    const doby = (rok, naKwp, moc) => Array.from({ length: 31 }, (_, i) => {
      const data = `${rok}-07-${String(i + 1).padStart(2, '0')}`;
      return { data, oddanie_kwh: naKwp * moc(data) * 5, naslonecznienie_kwh_m2: 5, godziny_brak_odczytu: 0, godziny_szacowane: 0 };
    });
    const dane = [...doby(2023, 0.5, () => 4), ...doby(2024, 0.6, d => (d < '2024-07-16' ? 4 : 8)),
      { data: '2024-08-01', oddanie_kwh: 900, naslonecznienie_kwh_m2: 5, godziny_brak_odczytu: 1, godziny_szacowane: 0 }];
    const [a, b] = oddaniePv(dane, moce, '2023-01-01');
    expect(a).toMatchObject({ sezon: '2023/24', zmianaProc: null, pelny: false });
    expect(b.wskaznik).toBeCloseTo(0.6, 6);
    expect(b.zmianaProc).toBeCloseTo(20, 6);
    expect(b.dniPorownania).toBe(31);
  });
});

describe('pompa i formularze', () => {
  it('oś dni bez dziur', () => {
    expect(uzupelnijDni([{ data: '2024-02-28', x: 1 }], '2024-02-28', '2024-03-01'))
      .toEqual([{ data: '2024-02-28', x: 1 }, { data: '2024-02-29' }, { data: '2024-03-01' }]);
  });
  it('ekstrapolacja: poniżej najniższej temperatury sezonu', () => {
    expect([-3, -5, -8, null].map(t => ekstrapolacja({ regresja_temp_min_c: t }, -5))).toEqual([true, false, false, false]);
  });
  it.each([
    ['2026-01-10T22:00', '2026-01-10T21:00:00.000Z'],
    ['2026-07-10T00:00', '2026-07-09T22:00:00.000Z'],
    ['2026-03-29T01:59', '2026-03-29T00:59:00.000Z'],
    ['2026-03-29T03:00', '2026-03-29T01:00:00.000Z'],
    ['2026-10-25T03:00', '2026-10-25T02:00:00.000Z'],
  ])('czas warszawski %s ↔ %s', (lokalny, utc) => {
    expect(chwilaZWarszawy(lokalny)).toBe(utc);
    expect(czasWarszawski(utc)).toBe(lokalny);
  });
  const doba = (data, ogrzewanie_kwh = 1) => ({ data, sezon_od: '2025-07-01', ogrzewanie_kwh });
  it('oś sezonu: od września, bez dziur, do ostatniej doby z pompą', () => {
    const os = dniPompy([doba('2025-08-30'), doba('2025-09-02'), doba('2025-09-04'), doba('2025-09-05', null), { ...doba('2026-09-06'), sezon_od: '2026-07-01' }], '2025-07-01');
    expect([os.od, os.koniec]).toEqual(['2025-09-01', '2025-09-04']);
    expect(os.dni.map(d => d.ogrzewanie_kwh)).toEqual([undefined, 1, undefined, 1]);
  });
  it('oś sezonu: samo lato, start po wrześniu, brak danych', () => {
    expect(dniPompy([doba('2025-07-10'), doba('2025-08-31')], '2025-07-01')).toMatchObject({ od: '2025-07-10', koniec: '2025-08-31' });
    expect(dniPompy([doba('2025-11-10')], '2025-07-01').od).toBe('2025-11-10');
    expect(dniPompy([doba('2025-11-10', null)], '2025-07-01')).toBeNull();
  });
  it('zmiany: jeden znacznik na dzień warszawski, późniejsze osobno', () => {
    const z = (id, od) => ({ id, od });
    const { lista, znaczniki, pozniejsze } = zmianyNaWykresie([
      z('po', '2026-01-10T23:00:00Z'), z('c', '2026-01-10T12:00:00Z'), z('b', '2026-01-09T23:30:00Z'), z('a', '2026-01-08T12:00:00Z'), z('przed', '2025-12-01T12:00:00Z'),
    ], '2026-01-01', '2026-01-10');
    expect(lista.map(x => [x.id, x.numer])).toEqual([['a', 1], ['b', 2], ['c', 3]]);
    expect(znaczniki).toEqual([{ dzien: '2026-01-08', etykieta: '1' }, { dzien: '2026-01-10', etykieta: '2, 3' }]);
    expect(pozniejsze.map(x => x.id)).toEqual(['po']);
  });
  it('kropka z trzema cyframi: niejednoznaczna w kwocie, poprawna w cenie', () => {
    expect(liczbaZPola('1.234')).toBeNaN();
    expect(liczbaZPola('0.912', { cena: true })).toBe(0.912);
    expect(['1.23', '1.2345', '1,234'].map(t => liczbaZPola(t))).toEqual([1.23, 1.2345, 1.234]);
  });
  it('liczba z pola: przecinek, spacje i minus', () => {
    expect(['1 234,56', '-12.5', '−3', '', '0'].map(t => liczbaZPola(t))).toEqual([1234.56, -12.5, -3, null, 0]);
    for (const zle of ['12,', 'abc', '1,2,3', '--1']) expect(liczbaZPola(zle)).toBeNaN();
  });
});

describe('ostatniPelnyMiesiac', () => {
  const m = (miesiac, pobor, proc = 100) => ({ miesiac, zrodlo: 'licznik_godzinowy', pobor_bil_kwh: pobor, oddanie_bil_kwh: 1, kompletnosc_bil_proc: proc, dni_miesiaca: 30 });
  it('porównuje tylko z pełnym miesiącem sprzed roku', () => {
    expect(ostatniPelnyMiesiac([m('2025-11-01', 400), m('2026-11-01', 300), m('2026-12-01', 9, 50)])).toMatchObject({ miesiac: '2026-11-01', pobor: 300, rokTemu: 400 });
    expect(ostatniPelnyMiesiac([m('2025-11-01', 40, 50), m('2026-11-01', 300)]).rokTemu).toBeNull();
    expect(ostatniPelnyMiesiac([m('2026-12-01', 9, 50)])).toBeNull();
  });
});
