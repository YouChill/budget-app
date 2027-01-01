import { describe, it, expect } from 'vitest';
import {
  wierszeZKolejki,
  zastosujPropozycje,
  ustawUdzial,
  pasujeDoFiltrow,
  pozycjeZatwierdzenia,
  miesiaceKolejki,
  uwzglednijFaktury,
} from '../rozliczenie';

// Rozliczanie kolejki (#132): propozycje z reguł/słownika, parowanie
// z zobowiązaniami, udział i payload kolejka_zatwierdz.

const kategorie = {
  Wydatek: { Jedzenie: ['Zakupy domowe'], Rachunki: ['Telefon'], Inne: ['Nieprzewidziane'] },
  Przychód: { 'Inne przychody': ['Zwroty'] },
};

const dowod = (over = {}) => ({
  id: 'd1', zrodlo: 'millennium', data: '2026-10-04', kwota_pelna: -119.98,
  opis: 'PRZELEW F/60345080/09/26', osoba: 'Teresa', kontrahent: null, dokument: null,
  rachunek_hmac: null, status: 'nowy', ...over,
});

const play = {
  id: 'z-play', kontrahent: 'play', dokument: 'F/60345080/09/26', kwota_pelna: 119.98,
  termin: '2026-10-05', kategoria: 'Rachunki', podkategoria: 'Telefon', udzial: '1/2', status: 'otwarte',
};

describe('wierszeZKolejki', () => {
  it('propozycja z reguł użytkownika ma pierwszeństwo przed słownikiem', () => {
    const rules = [{ keyword: 'biedronka', typ: 'Wydatek', kategoria: 'Rachunki', podkategoria: 'Telefon' }];
    const [a, b] = wierszeZKolejki([
      dowod({ id: 'a', opis: 'BIEDRONKA 123', kwota_pelna: -45.1 }),
      dowod({ id: 'b', opis: 'LIDL SP. Z O.O.', kwota_pelna: -20 }),
    ], { rules, kategorie });
    expect([a.kategoria, a.podkategoria]).toEqual(['Rachunki', 'Telefon']);
    expect([b.kategoria, b.podkategoria]).toEqual(['Jedzenie', 'Zakupy domowe']);
    expect(a).toMatchObject({ dowodId: 'a', kwota: -45.1, typ: 'Wydatek', osoba: 'Teresa' });
  });

  it('bez dopasowania: Inne / Nieprzewidziane; przychód — kategoria przychodowa', () => {
    const [w, p] = wierszeZKolejki([
      dowod({ opis: 'XYZ' }),
      dowod({ id: 'p', opis: 'ZWROT', kwota_pelna: 30 }),
    ], { kategorie });
    expect([w.kategoria, w.podkategoria]).toEqual(['Inne', 'Nieprzewidziane']);
    expect(p).toMatchObject({ typ: 'Przychód', kategoria: 'Inne przychody' });
  });
});

describe('zastosujPropozycje', () => {
  it('wiersz pasujący do zobowiązania dostaje kategorię i udział', () => {
    const [w] = zastosujPropozycje(
      wierszeZKolejki([dowod()], { kategorie }),
      { zobowiazania: [play], aliasy: [], bezDowodu: [] },
      kategorie
    );
    expect(w).toMatchObject({ kategoria: 'Rachunki', podkategoria: 'Telefon', kwota: -59.99 });
    expect(w.opis).toContain('[udział 1/2 z 119,98 zł]');
    expect(w._dedup).toMatchObject({ status: 'polaczona', udzial: '1/2', kwotaPelna: 119.98, wybrana: true });
    expect(w._dedup.zobowiazanie.id).toBe('z-play');
  });

  it('kontrahent po HMAC rachunku (alias z wzorzecHmac) łączy z zobowiązaniem bez numeru dokumentu', () => {
    const [w] = zastosujPropozycje(
      wierszeZKolejki([dowod({ opis: 'OPŁATA', rachunek_hmac: 'a'.repeat(64) })], { kategorie }),
      { zobowiazania: [play], aliasy: [{ typ_wzorca: 'rachunek', wzorzec: 'x', wzorzecHmac: 'a'.repeat(64), kontrahent: 'play' }], bezDowodu: [] },
      kategorie
    );
    expect(w._dedup).toMatchObject({ status: 'polaczona', powod: 'kontrahent' });
  });

  it('domyślnie zaznaczone tylko wiersze z kategorią ≠ Inne/Nieprzewidziane', () => {
    const lista = zastosujPropozycje(
      wierszeZKolejki([dowod({ id: 'a', opis: 'BIEDRONKA' }), dowod({ id: 'b', opis: 'XYZ' })], { kategorie }),
      null,
      kategorie
    );
    expect(lista.map(t => t._dedup.wybrana)).toEqual([true, false]);
  });

  it('podobny wpis ręczny trafia do podpowiedzi', () => {
    const [w] = zastosujPropozycje(
      wierszeZKolejki([dowod({ opis: 'JUDO', kwota_pelna: -75, data: '2026-09-14' })], { kategorie }),
      { zobowiazania: [], aliasy: [], bezDowodu: [{ id: 't-judo', data: '2026-09-15', typ: 'Wydatek', kwota: 75, kategoria: 'Dzieci' }] },
      kategorie
    );
    expect(w._dedup.reczne.map(r => r.id)).toEqual(['t-judo']);
  });
});

describe('ustawUdzial', () => {
  const [tx] = wierszeZKolejki([dowod({ opis: 'PWIK' , kwota_pelna: -265.47 })], { kategorie });

  it('liczy kwotę udziału z brutto i dopisuje ślad', () => {
    const w = ustawUdzial(tx, '1/2');
    expect(w.kwota).toBe(-132.74);
    expect(w.opis).toBe('PWIK [udział 1/2 z 265,47 zł]');
    expect(w._dedup).toMatchObject({ udzial: '1/2', kwotaPelna: 265.47 });
  });

  it('zmiana udziału podmienia ślad, pusty przywraca brutto', () => {
    const w = ustawUdzial(ustawUdzial(tx, '1/2'), '4/6');
    expect(w.opis).toBe('PWIK [udział 4/6 z 265,47 zł]');
    expect(w.kwota).toBe(-176.98);
    const c = ustawUdzial(w, '');
    expect([c.kwota, c.opis, c._dedup.udzial]).toEqual([-265.47, 'PWIK', null]);
  });
});

describe('pozycjeZatwierdzenia', () => {
  it('payload z udziałem, kwota_pelna i zobowiazanie_id', () => {
    const lista = zastosujPropozycje(
      wierszeZKolejki([dowod()], { kategorie }),
      { zobowiazania: [play], aliasy: [], bezDowodu: [] },
      kategorie
    );
    expect(pozycjeZatwierdzenia(lista)).toEqual([{
      dowod_id: 'd1',
      zobowiazanie_id: 'z-play',
      transakcja_id: null,
      transakcja: {
        data: '2026-10-04', typ: 'Wydatek', kwota: 59.99, kategoria: 'Rachunki', podkategoria: 'Telefon',
        osoba: 'Teresa', komentarz: 'PRZELEW F/60345080/09/26 [udział 1/2 z 119,98 zł]',
        kwota_pelna: 119.98, udzial: '1/2',
      },
    }]);
  });

  it('bez udziału kwota_pelna = null; „dołącz" wysyła transakcja_id', () => {
    const [a, b] = wierszeZKolejki([dowod({ id: 'a', opis: 'BIEDRONKA', kwota_pelna: -45.1 }), dowod({ id: 'b' })], { kategorie });
    const [pa, pb] = pozycjeZatwierdzenia([a, { ...b, _dedup: { ...b._dedup, akcja: 'dolacz', dolaczDo: 't-1' } }]);
    expect(pa.transakcja).toMatchObject({ kwota: 45.1, kwota_pelna: null, udzial: null });
    expect(pb).toEqual({ dowod_id: 'b', zobowiazanie_id: null, transakcja: null, transakcja_id: 't-1' });
  });
});

describe('filtry', () => {
  const lista = wierszeZKolejki([
    dowod({ id: 'a', data: '2026-09-30' }),
    dowod({ id: 'b', data: '2026-10-01', zrodlo: 'revolut' }),
  ], { kategorie });

  it('miesiąc i źródło', () => {
    expect(lista.filter(t => pasujeDoFiltrow(t, { miesiac: '2026-10' })).map(t => t.dowodId)).toEqual(['b']);
    expect(lista.filter(t => pasujeDoFiltrow(t, { zrodlo: 'millennium' })).map(t => t.dowodId)).toEqual(['a']);
    expect(miesiaceKolejki(lista)).toEqual(['2026-10', '2026-09']);
  });
});

describe('faktury, których wydatek czeka na bank (#300)', () => {
  const wydatek = { id: 't-gaz', data: '2026-10-10', typ: 'Wydatek', kwota: 59.99, kategoria: 'Mieszkanie' };
  const gaz = { id: 'z-gaz', kontrahent: 'gazownia', dokument: 'bez numeru 1', kwota_pelna: 119.98, termin: '2026-10-10', udzial: '1/2', status: 'otwarte', transakcja_id: 't-gaz', czeka_na_bank: true, wydatek };
  const kontekst = (...zobowiazania) => ({ zobowiazania, aliasy: [], bezDowodu: [] });
  const wiersz = (opis, ...zobowiazania) => zastosujPropozycje(wierszeZKolejki([dowod({ opis })], { kategorie }), kontekst(...zobowiazania), kategorie)[0];
  const wyslane = (tx, zmiany) => pozycjeZatwierdzenia([{ ...tx, _dedup: { ...tx._dedup, ...zmiany } }])[0];
  const NOWA = { wybrana: true, wybrano: true, akcja: 'nowa', dolaczDo: null };
  const po = (tx, ...zobowiazania) => uwzglednijFaktury([tx], kontekst(...zobowiazania), kategorie)[0];

  it('inny rachunek w tej samej kwocie: jako nowy zachowuje swój udział, kategorię i zobowiązanie', () => {
    const w = wiersz(dowod().opis, play, gaz);
    expect(w._dedup).toMatchObject({ status: 'do_weryfikacji', powod: 'czeka_faktura', wybrana: false });
    expect(wyslane(w, NOWA)).toMatchObject({ zobowiazanie_id: 'z-play', transakcja: { kwota: 59.99, kwota_pelna: 119.98, udzial: '1/2', kategoria: 'Rachunki' } });
    expect(wyslane(w, { wybrana: true, akcja: 'dolacz', dolaczDo: 't-gaz' })).toMatchObject({ zobowiazanie_id: 'z-play', transakcja: null, transakcja_id: 't-gaz' });
  });

  it('faktura doszła przy otwartej liście: kwota i udział wiersza są nadal spójne', () => {
    const przed = wiersz('XYZ');
    const w = po(przed, gaz);
    expect(w._dedup).toMatchObject({ wymagaWyboru: true, wybrana: false });
    expect(wyslane(w, NOWA).transakcja).toMatchObject({ kwota: 119.98, kwota_pelna: null, udzial: null });
    const podzielony = po(ustawUdzial(przed, '4/6'), gaz);
    expect(wyslane(podzielony, NOWA).transakcja).toMatchObject({ kwota: 79.99, kwota_pelna: 119.98, udzial: '4/6' });
  });

  it('nie rusza wierszy bez związku, zapisywanych, rozliczonych i z decyzją; odznaczony zostaje odznaczony', () => {
    const zNumerem = { ...gaz, dokument: dowod().opis.split(' ')[1] };
    const przed = { ...wiersz(dowod().opis), kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe' };
    for (const zmiana of [{ _zapis: 'zatwierdzanie' }, { _rozliczony: 'obok' }]) expect(po({ ...przed, ...zmiana }, zNumerem)).toEqual({ ...przed, ...zmiana });
    for (const d of [NOWA, { akcja: 'dolacz', dolaczDo: 't-judo' }]) {
      const tx = { ...przed, _dedup: { ...przed._dedup, ...d } };
      expect(po(tx, zNumerem)).toBe(tx);
    }
    expect(po(przed, { ...gaz, kwota_pelna: 5, wydatek: { ...wydatek, kwota: 5 } })).toBe(przed);
    expect(po({ ...przed, _dedup: { ...przed._dedup, wybrana: false } }, zNumerem)._dedup).toMatchObject({ akcja: 'dolacz', dolaczDo: 't-gaz', wybrana: false });
    expect(po({ ...przed, _dedup: { ...przed._dedup, wybrana: true } }, zNumerem)._dedup.wybrana).toBe(true);
  });

  it('faktura z wydatkiem zniknęła: wiersz nie wskazuje już usuniętego wydatku', () => {
    const pewny = wiersz(dowod().opis, { ...gaz, dokument: dowod().opis.split(' ')[1] });
    expect(pewny._dedup.dolaczDo).toBe('t-gaz');
    expect(wyslane(po(pewny))).toMatchObject({ zobowiazanie_id: null, transakcja_id: null, transakcja: { typ: 'Wydatek' } });
    const wybrany = { ...wiersz('XYZ', gaz) };
    wybrany._dedup = { ...wybrany._dedup, wybrana: true, akcja: 'dolacz', dolaczDo: 't-gaz' };
    expect(po(wybrany, gaz)).toBe(wybrany);
    expect(po(wybrany)._dedup).toMatchObject({ akcja: 'nowa', dolaczDo: null, wybrana: false, reczne: [] });
    // Także po zmianie zdania: najpierw „Dodaj jako nową”, potem znowu dołączenie.
    wybrany._dedup.wybrano = true;
    expect(po(wybrany)._dedup).toMatchObject({ akcja: 'nowa', dolaczDo: null, reczne: [] });
    // Faktura wpisana ponownie: znowu trzeba wybrać.
    expect(po(po(wybrany), gaz)._dedup).toMatchObject({ wymagaWyboru: true, wybrana: false });
  });
});
