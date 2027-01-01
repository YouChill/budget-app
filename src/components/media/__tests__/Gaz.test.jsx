import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/supabase', () => ({ supabase: {}, db: {} }));
vi.mock('../../../services/media', () => ({
  getMedia: vi.fn(), kandydaciWydatku: vi.fn(), getWydatek: vi.fn(), dodajFakture: vi.fn(), zmienFakture: vi.fn(), rozlaczFakture: vi.fn(), usunFakture: vi.fn(),
  dodajOdczyt: vi.fn(), zmienOdczyt: vi.fn(), usunOdczyt: vi.fn(),
}));

import * as api from '../../../services/media';
import { ToastProvider } from '../../../contexts/ToastContext';
import { ustawBiezacego } from '../../../lib/wlasciciel';
import { poZmianie } from '../../../lib/zmianyDanych';
import { mediaZBazy } from '../../../test/atrapaMediow';
import Gaz from '../Gaz';
import { ostatniKoszt, ostatniPelny, ostrzezeniaFaktury, ostrzezeniaOdczytu, polaczMiesiace, porownanieKosztu, porownanieZuzycia, rokObokRoku } from '../obliczenia';

const B = mediaZBazy();
const DANE = { faktury: B.v_faktury, odczyty: B.odczyty, zuzycie: B.v_zuzycie_miesieczne, koszty: B.v_koszty_miesieczne, osoby: ['Osoba A', 'Osoba B'], sprzedawcy: ['gazownia', 'prąd sa'] };
const [CZEKA, POTWIERDZONA] = DANE.faktury;
const ustaw = (inne = {}) => api.getMedia.mockResolvedValue({ ...DANE, ...inne });
const BRAK_SIECI = Object.assign(new Error('Failed to fetch'), { code: undefined });
const blad = (code, inne) => Object.assign(new Error('x'), { code, ...inne });

const user = userEvent.setup({ advanceTimers: () => {} });
const renderuj = () => render(<ToastProvider><Gaz /></ToastProvider>);
const tekst = (el) => el.textContent.replace(/\s+/g, ' ');
const kafelek = async (tytul) => tekst((await screen.findByText(tytul, { selector: 'p' })).parentElement);
const okno = () => within(screen.getAllByRole('dialog').at(-1));
const klik = (nazwa) => user.click(okno().getByRole('button', { name: nazwa }));
const wpisz = async (etykieta, wartosc) => {
  const pole = okno().getByLabelText(etykieta);
  await user.clear(pole);
  if (wartosc) await user.type(pole, wartosc);
};
const zamkniete = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const edytuj = async (f) => { renderuj(); await user.click(await screen.findByRole('button', { name: new RegExp(`Edytuj: Rozliczenie ${f.numer}`) })); };
const nowa = async (pola = {}) => {
  renderuj();
  await user.click(await screen.findByRole('button', { name: 'Dodaj fakturę' }));
  const wszystkie = { 'Okres od': '2026-11-01', 'Okres do': '2026-11-30', ...pola };
  for (const [e, w] of Object.entries(wszystkie)) await wpisz(new RegExp(`^${e}`), w);
};
const Z_KWOTA = { Numer: 'FV/9', 'Zużycie, m³': '117', 'Zużycie, kWh': '1310,4', 'Kwota do zapłaty': '472,40', 'Termin płatności': '2026-12-28' };
const KANDYDAT = { id: 'k1', data: '2026-12-14', kwota: 472.4, kwota_pelna: null, kategoria: 'Mieszkanie', podkategoria: 'Gaz', komentarz: 'Przelew', potwierdzony: true };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z'), toFake: ['Date'] });
  for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue();
  api.kandydaciWydatku.mockResolvedValue([]);
  ustaw();
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await new Promise(r => setTimeout(r, 20)); // popstate po zamkniętym oknie
});

describe('obliczenia', () => {
  const z = (miesiac, kwh, inne = {}) => ({ miesiac, zuzycie_m3: 1, zuzycie_kwh: kwh, pelny: true, szacowany: false, ...inne });
  const k = (miesiac, koszt) => ({ miesiac, koszt, czekaja_na_bank: 0 });

  it('koszt 0 tylko między pierwszym wydatkiem a bieżącym miesiącem', () => {
    const m = polaczMiesiace([z('2025-01-01', 5)], [k('2025-11-01', 10), k('2026-03-01', 7)], '2026-01-01');
    expect([...m.values()].map(x => [x.miesiac, x.koszt])).toEqual([['2025-11-01', 10], ['2025-12-01', 0], ['2026-01-01', 0], ['2026-03-01', 7], ['2025-01-01', null]]);
  });

  it('porównanie tylko z miesięcy znanych w obu latach, bez niepełnych i bez bieżącego', () => {
    const m = polaczMiesiace(
      [z('2025-02-01', 100), z('2025-03-01', 50, { pelny: false }), z('2026-01-01', 200), z('2026-02-01', 80), z('2026-03-01', 70), z('2026-04-01', 9, { pelny: false })],
      [k('2025-02-01', 40), k('2026-01-01', 30), k('2026-02-01', 20), k('2026-04-01', 99)], '2026-04-01');
    const w = rokObokRoku(m, '2026', 'zuzycie_kwh');
    expect(porownanieZuzycia(w)).toMatchObject({ razem: 350, miesiecy: 3, wszystkie: false, wspolne: 80, przed: 100 });
    expect(porownanieZuzycia(w).zmiana).toBeCloseTo(-20);
    expect(porownanieKosztu(w, '2026-04-01')).toMatchObject({ razem: 50, wspolne: 20, przed: 40, zmiana: -50 });
    expect(porownanieZuzycia(rokObokRoku(m, '2024', 'zuzycie_kwh'))).toBeNull();
  });

  it('ostatni pełny miesiąc bez niepełnego; rok temu tylko, gdy też pełny; koszt bez przyszłości', () => {
    const m = polaczMiesiace([z('2025-11-01', 10, { pelny: false }), z('2026-11-01', 8), z('2026-12-01', 1, { pelny: false })], [], '2026-12-01');
    expect(ostatniPelny(m, 'zuzycie_kwh')).toMatchObject({ miesiac: '2026-11-01', zuzycie: 8, rokTemu: null });
    expect(ostatniPelny(new Map(), 'zuzycie_kwh')).toBeNull();
    expect(ostatniKoszt([k('2026-11-01', 1), k('2027-01-01', 2)], '2026-12-01').koszt).toBe(1);
  });

  const f = (inne) => ({ rodzaj: 'gaz', typ: 'rozliczenie', okres_od: '2026-11-01', okres_do: '2026-11-30', zuzycie_m3: 100, zuzycie_kwh: 1120, ...inne });
  it.each([
    ['zwykła', {}, []],
    ['ten sam okres', { okres_od: CZEKA.okres_od, okres_do: CZEKA.okres_do }, [/Za ten okres jest już na liście: Rozliczenie FV\/2026\/10\/17, 391,12 zł/, /Jeśli to korekta/]],
    ['nachodzi', { okres_od: '2026-10-15' }, [/nachodzi na inne rozliczenie: 01\.09\.2026 – 31\.10\.2026/, /Jeśli to korekta/]],
    ['wspólny dzień graniczny', { okres_od: '2026-10-31' }, []],
    ['prognoza na okres rozliczenia', { typ: 'prognoza', okres_od: CZEKA.okres_od, okres_do: CZEKA.okres_do }, []],
    ['ta sama przy edycji', { ...CZEKA }, []],
    ['przelicznik', { zuzycie_kwh: 11200 }, [/Z 1 m³ wychodzi 112,0 kWh/]],
    ['rok w dacie', { okres_do: '2028-11-30' }, [/Okres ma 761 dni/]],
    ['puste pola', { okres_od: null, zuzycie_m3: null }, []],
  ])('ostrzeżenia faktury: %s', (_, inne, wzory) => {
    const lista = ostrzezeniaFaktury(f(inne), DANE.faktury);
    expect(lista).toHaveLength(wzory.length);
    wzory.forEach((w, i) => expect(lista[i].replace(/\s/g, ' ')).toMatch(w));
  });

  it('ostrzeżenia odczytu: niższy od poprzedniego, wyższy od następnego', () => {
    const o = [{ id: '2', data: '2026-12-01', stan_m3: 200 }, { id: '1', data: '2026-11-01', stan_m3: 100 }];
    expect(ostrzezeniaOdczytu({ data: '2026-12-20', stan_m3: 5 }, o)).toEqual([expect.stringMatching(/niższy niż 01\.12\.2026 \(200 m³\)\. Po wymianie licznika/)]);
    expect(ostrzezeniaOdczytu({ data: '2026-11-15', stan_m3: 300 }, o)).toEqual([expect.stringMatching(/wyższy niż w późniejszym odczycie z 01\.12\.2026/)]);
    expect(ostrzezeniaOdczytu({ data: '2026-11-15', stan_m3: 150 }, o)).toEqual([]);
    expect(ostrzezeniaOdczytu({ id: '2', data: '2026-12-01', stan_m3: 150 }, o)).toEqual([]);
  });
});

describe('ekran', () => {
  it('kafelki, rok i porównanie; niepełny i szacowany miesiąc opisane w tabeli', async () => {
    renderuj();
    expect(await kafelek('Zużycie, listopad 2026')).toMatch(/1 310 kWhrok wcześniej 1 456 kWh/);
    expect(await kafelek('Koszt w tym miesiącu')).toMatch(/391,12 złz wydatków, czeka na potwierdzenie z banku/);
    expect(await kafelek('Cena 1 kWh')).toMatch(/0,368 zł01\.09\.2026 – 31\.10\.2026, wcześniej 0,493 zł/);
    const karta = tekst(screen.getByRole('heading', { name: 'Rok 2026' }).closest('section'));
    expect(karta).toMatch(/Zużycie: 8 825 kWh \(pełne miesiące: 11, częściowo szacowane\)\. W tych samych miesiącach 2025: 9 788 kWh \(-10%\)/);
    expect(karta).toMatch(/Koszt do końca poprzedniego miesiąca: 3370,43 zł\. W miesiącach znanych w obu latach: 2288,83 zł, a w 2025 2699,90 zł \(-15%\)/);
    expect(karta).toMatch(/październik 2026szacowany/);
    expect(karta).toMatch(/grudzień 2026niepełny/);
    await user.click(screen.getByRole('button', { name: '2025' }));
    expect(screen.getByRole('heading', { name: 'Rok 2025' })).toBeInTheDocument();
  });

  it('same wydatki: koszt widać bez faktur i odczytów', async () => {
    ustaw({ faktury: [], odczyty: [], zuzycie: [] });
    renderuj();
    expect(await kafelek('Koszt w tym miesiącu')).toMatch(/391,12 zł/);
    expect(await kafelek('Zużycie')).toMatch(/—potrzebna faktura albo dwa odczyty/);
    expect(screen.getByText(/Koszty z wydatków widać także bez nich/)).toBeInTheDocument();
  });

  it('pusto i błąd: zdania, a nie zera', async () => {
    ustaw({ faktury: [], odczyty: [], zuzycie: [], koszty: [] });
    renderuj();
    await screen.findByText('Nie ma jeszcze zużycia ani kosztów');
    expect(document.body.textContent).not.toMatch(/0,00/);
    cleanup();
    api.getMedia.mockRejectedValue(blad('500'));
    renderuj();
    expect(await screen.findByText('Nie udało się wczytać danych o gazie.')).toBeInTheDocument();
  });
});

describe('nowa faktura', () => {
  it('bez kwoty: samo zużycie, bez pytania o wydatki', async () => {
    await nowa({ 'Zużycie, m³': '117' });
    expect(okno().queryByLabelText(/^Sprzedawca/)).not.toBeInTheDocument();
    await klik('Zapisz');
    await zamkniete();
    expect(api.kandydaciWydatku).not.toHaveBeenCalled();
    expect(api.dodajFakture.mock.calls[0].slice(1, 3)).toEqual([
      { rodzaj: 'gaz', typ: 'rozliczenie', numer: null, okres_od: '2026-11-01', okres_do: '2026-11-30', zuzycie_m3: 117, zuzycie_kwh: null, uwagi: null }, null,
    ]);
  });

  it('z kwotą i bez pasujących wydatków: nowy wydatek; sprzedawca i osoba z ostatniej faktury; inne ekrany dowiadują się o zmianie', async () => {
    const zmiany = vi.fn();
    const koniec = poZmianie(['transakcje'], zmiany);
    await nowa({ ...Z_KWOTA, 'Nasz udział': '1/2' });
    expect(okno().getByText(/Do wydatków trafi 236,20 zł/)).toBeInTheDocument();
    await klik('Zapisz');
    await zamkniete();
    koniec();
    expect(api.kandydaciWydatku).toHaveBeenCalledWith(expect.objectContaining({ rodzaj: 'gaz', kwota_pelna: 472.4, udzial: '1/2', termin: '2026-12-28', numer: 'FV/9' }));
    const [id, pola, wydatek] = api.dodajFakture.mock.calls[0];
    expect(pola).toMatchObject({ numer: 'FV/9', zuzycie_kwh: 1310.4 });
    expect(wydatek).toEqual({ tryb: 'nowy', id: expect.any(String), kwota_pelna: 472.4, udzial: '1/2', kontrahent: 'gazownia', osoba: 'Osoba A', termin: '2026-12-28', data_wystawienia: null, bez_banku: false });
    expect(wydatek.id).not.toBe(id);
    expect(zmiany).toHaveBeenCalled();
  });

  it('jeden pasujący wydatek jest zaproponowany, ale nic nie zapisuje się bez potwierdzenia', async () => {
    api.kandydaciWydatku.mockResolvedValue([KANDYDAT]);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    expect(await okno().findByRole('radio', { name: /14\.12\.2026/ })).toBeChecked();
    expect(api.dodajFakture).not.toHaveBeenCalled();
    await klik('Zapisz');
    await zamkniete();
    expect(api.dodajFakture.mock.calls[0][2]).toMatchObject({ tryb: 'istniejacy', id: 'k1' });
  });

  it('kilka pasujących: trzeba wybrać; można dodać nowy albo wrócić do pól', async () => {
    api.kandydaciWydatku.mockResolvedValue([KANDYDAT, { ...KANDYDAT, id: 'k2', kwota: 400, data: '2026-12-09' }]);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    await okno().findAllByRole('radio');
    await klik('Zapisz');
    expect(okno().getByRole('alert')).toHaveTextContent('Wybierz wydatek albo „Żaden z nich”.');
    await user.click(okno().getByRole('radio', { name: /09\.12\.2026/ }));
    expect(tekst(okno().getByRole('status'))).toMatch(/Wydatek zostaje bez zmian: 400,00 zł, a na fakturze jest 472,40 zł/);
    await klik('Wróć');
    expect(okno().getByLabelText(/^Kwota do zapłaty/)).toHaveValue('472,40');
    await klik('Zapisz');
    await user.click(await okno().findByRole('radio', { name: /Żaden z nich/ }));
    await klik('Zapisz');
    await zamkniete();
    expect(api.dodajFakture).toHaveBeenCalledTimes(1);
    expect(api.dodajFakture.mock.calls[0][2].tryb).toBe('nowy');
  });

  it('gdy nie da się sprawdzić wydatków, nic nie zapisuje', async () => {
    api.kandydaciWydatku.mockRejectedValue(BRAK_SIECI);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    expect(await okno().findByRole('alert')).toHaveTextContent(/Nie udało się sprawdzić, czy ten rachunek jest już w wydatkach, więc nic nie zapisano/);
    expect(api.dodajFakture).not.toHaveBeenCalled();
  });

  const odroczona = () => {
    let koniec;
    return { obietnica: new Promise((ok) => { koniec = ok; }), koniec: (w) => act(async () => { koniec(w); await new Promise(r => setTimeout(r, 0)); }) };
  };

  it('okno zamknięte w trakcie szukania wydatków: nic się nie zapisuje', async () => {
    const szukanie = odroczona();
    api.kandydaciWydatku.mockReturnValue(szukanie.obietnica);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    expect(okno().getByRole('button', { name: 'Zapisywanie…' })).toBeDisabled();
    await user.keyboard('{Escape}'); // fokus nie ucieka z okna razem z zablokowanym przyciskiem
    await zamkniete();
    await szukanie.koniec([]);
    expect(api.dodajFakture).not.toHaveBeenCalled();
  });

  it('konto zmienione w trakcie szukania wydatków: nic się nie zapisuje', async () => {
    ustawBiezacego('u1');
    const szukanie = odroczona();
    api.kandydaciWydatku.mockReturnValue(szukanie.obietnica);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    ustawBiezacego('u2');
    await szukanie.koniec([]);
    ustawBiezacego(undefined);
    expect(api.dodajFakture).not.toHaveBeenCalled();
  });

  it('poprawka kwoty po nieznanym wyniku szuka wydatków od nowa', async () => {
    api.dodajFakture.mockRejectedValueOnce(BRAK_SIECI);
    await nowa({ ...Z_KWOTA, 'Kwota do zapłaty': '427,40' });
    await klik('Zapisz');
    await okno().findByRole('alert');
    await wpisz(/^Kwota do zapłaty/, '472,40');
    api.kandydaciWydatku.mockResolvedValue([KANDYDAT]);
    await klik('Zapisz');
    expect(await okno().findByRole('radio', { name: /14\.12\.2026/ })).toBeChecked();
    expect(api.dodajFakture).toHaveBeenCalledTimes(1);
  });

  it('ponowienie nowego wydatku po nieznanym wyniku ma te same id', async () => {
    api.dodajFakture.mockRejectedValueOnce(BRAK_SIECI);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    await okno().findByRole('alert');
    await klik('Zapisz');
    await zamkniete();
    const [a, b] = api.dodajFakture.mock.calls;
    expect([b[0], b[2]]).toEqual([a[0], a[2]]);
  });

  it('wskazany wydatek zniknął: po „Wróć” nie jest już proponowany', async () => {
    api.kandydaciWydatku.mockResolvedValueOnce([KANDYDAT]);
    api.dodajFakture.mockRejectedValueOnce(blad('23503'));
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    await okno().findByRole('radio', { name: /14\.12\.2026/ });
    await klik('Zapisz');
    await okno().findByRole('alert');
    await klik('Wróć');
    await klik('Zapisz');
    await zamkniete();
    expect(api.dodajFakture.mock.calls[1][2].tryb).toBe('nowy');
  });

  it('wydatek na całą kwotę przy wpisanym udziale: uprzedza, że całość zostanie', async () => {
    api.kandydaciWydatku.mockResolvedValue([KANDYDAT]);
    await nowa({ ...Z_KWOTA, 'Nasz udział': '1/2' });
    await klik('Zapisz');
    await okno().findByRole('radio', { name: /14\.12\.2026/ });
    expect(tekst(okno().getByRole('status'))).toMatch(/Wydatek zostaje bez zmian: 472,40 zł, a nasz udział w fakturze to 236,20 zł/);
  });

  it('po wyborze „Żaden z nich” i nieznanym wyniku ponowienie nadal wskazuje nowy wydatek', async () => {
    api.kandydaciWydatku.mockResolvedValue([KANDYDAT]);
    api.dodajFakture.mockRejectedValueOnce(BRAK_SIECI);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    await user.click(await okno().findByRole('radio', { name: /Żaden z nich/ }));
    await klik('Zapisz');
    await okno().findByRole('alert');
    await klik('Wróć');
    expect(screen.getByRole('dialog')).toHaveFocus();
    await klik('Zapisz');
    expect(await okno().findByRole('radio', { name: /Żaden z nich/ })).toBeChecked();
  });

  it('wydatek równy naszemu udziałowi nie wywołuje ostrzeżenia o innej kwocie', async () => {
    api.kandydaciWydatku.mockResolvedValue([{ ...KANDYDAT, kwota: 236.2 }]);
    await nowa({ ...Z_KWOTA, 'Nasz udział': '1/2' });
    await klik('Zapisz');
    await okno().findByRole('radio', { name: /14\.12\.2026/ });
    expect(okno().queryByText(/Wydatek zostaje bez zmian/)).not.toBeInTheDocument();
  });

  it('ponowienie po nieznanym wyniku z wybranym wydatkiem: pokazuje go znowu i wysyła to samo', async () => {
    api.kandydaciWydatku.mockResolvedValueOnce([KANDYDAT]); // potem już połączony, więc go nie ma
    api.dodajFakture.mockRejectedValueOnce(BRAK_SIECI);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    await okno().findByRole('radio', { name: /14\.12\.2026/ });
    await klik('Zapisz');
    expect(await okno().findByRole('alert')).toHaveTextContent(/Nie wiadomo, czy zmiana dotarła/);
    await klik('Wróć');
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement);
    await klik('Zapisz');
    expect(await okno().findByRole('radio', { name: /14\.12\.2026/ })).toBeChecked();
    await klik('Zapisz');
    await zamkniete();
    const [a, b] = api.dodajFakture.mock.calls;
    expect([b[0], b[2]]).toEqual([a[0], a[2]]);
  });

  it('po nieznanym wyniku nie da się skasować kwoty, a zamknięcie okna ostrzega', async () => {
    api.dodajFakture.mockRejectedValueOnce(BRAK_SIECI);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    await okno().findByRole('alert');
    await wpisz(/^Kwota do zapłaty/, '');
    await klik('Zapisz');
    expect(okno().getByRole('alert')).toHaveTextContent(/Poprzednia próba mogła już dodać wydatek/);
    await klik('Anuluj');
    expect(await screen.findByText(/Nie wiadomo, czy faktura się zapisała/)).toBeInTheDocument();
  });

  it('dokument ma już wydatek (MD002): pokazuje właśnie ten, bez opcji nowego', async () => {
    api.dodajFakture.mockRejectedValueOnce(blad('MD002', { details: 'k1' }));
    api.getWydatek.mockResolvedValue([KANDYDAT]);
    await nowa(Z_KWOTA);
    await klik('Zapisz');
    expect(await okno().findByRole('radio')).toBeChecked();
    expect(okno().getByRole('alert')).toHaveTextContent('Ta faktura ma już wydatek');
    await klik('Zapisz');
    await zamkniete();
    expect(api.dodajFakture.mock.calls[1][2]).toMatchObject({ tryb: 'istniejacy', id: 'k1' });
  });

  it.each([
    [{ 'Okres do': '' }, /Uzupełnij pola „Okres od” i „Okres do”/],
    [{ 'Okres do': '2026-10-01' }, /Koniec okresu nie może być przed początkiem/],
    [{ 'Okres od': '1999-01-01' }, /„Okres od” podaj datę z lat 2000–2100/],
    [{ 'Zużycie, m³': 'x' }, /„Zużycie, m³” wpisz liczbę/],
    [{ 'Kwota do zapłaty': '0' }, /kwotę większą od zera/],
    [{ 'Kwota do zapłaty': '10', 'Termin płatności': '' }, /Uzupełnij pole „Termin płatności”/],
    [{ ...Z_KWOTA, 'Nasz udział': '3/2' }, /wpisz ułamek/],
    [{ ...Z_KWOTA, Sprzedawca: '' }, /Uzupełnij pole „Sprzedawca”/],
    [{ ...Z_KWOTA, 'Kwota do zapłaty': '10,123' }, /kwotę większą od zera/],
  ])('złe pola %o nie wychodzą z okna', async (pola, wzor) => {
    await nowa(pola);
    await klik('Zapisz');
    expect(okno().getByRole('alert')).toHaveTextContent(wzor);
    expect(api.dodajFakture).not.toHaveBeenCalled();
    expect(api.kandydaciWydatku).not.toHaveBeenCalled();
  });

  it('powtórzony numer ma własny komunikat', async () => {
    api.dodajFakture.mockRejectedValue(blad('23505'));
    await nowa({ Numer: 'FV/1' });
    await klik('Zapisz');
    expect(await okno().findByRole('alert')).toHaveTextContent('Faktura z tym numerem już jest na liście.');
  });
});

describe('zmiana faktury', () => {
  it('czeka na bank: wysyła tylko zmienione pola, osobno faktury i wydatku', async () => {
    await edytuj(CZEKA);
    await wpisz(/^Kwota do zapłaty/, '400');
    await wpisz(/^Uwagi/, 'po reklamacji');
    await klik('Zapisz');
    await zamkniete();
    expect(api.zmienFakture.mock.calls[0].slice(0, 3)).toEqual([CZEKA.id, { uwagi: 'po reklamacji' }, { zmianyWydatku: { kwota_pelna: 400 }, wybor: null }]);
    expect(api.kandydaciWydatku).not.toHaveBeenCalled();
  });

  it('zmiana kwoty uprzedza, że data wydatku przejdzie na termin; sam sprzedawca jej nie rusza', async () => {
    const f = { ...CZEKA, wydatek_data: '2026-11-28' };
    ustaw({ faktury: [f] });
    await edytuj(f);
    await wpisz(/^Sprzedawca/, 'inna gazownia');
    expect(okno().queryByText(/Zapis zmieni też datę wydatku/)).not.toBeInTheDocument();
    await wpisz(/^Kwota do zapłaty/, '400');
    expect(okno().getByText(/Zapis zmieni też datę wydatku: z 28\.11\.2026 na termin płatności, 28\.12\.2026/)).toBeInTheDocument();
  });

  it('numer należy do dokumentu z innym wydatkiem: wyjaśnia, bez wyboru, który nie może się udać', async () => {
    api.zmienFakture.mockRejectedValue(blad('MD002', { details: 'k1' }));
    await edytuj(CZEKA);
    await wpisz(/^Numer/, 'FV/2');
    await klik('Zapisz');
    expect(await okno().findByRole('alert')).toHaveTextContent(/ma już osobny wydatek\. Popraw numer albo najpierw odłącz wydatek/);
    expect(okno().queryByRole('radio')).not.toBeInTheDocument();
    expect(api.getWydatek).not.toHaveBeenCalled();
  });

  it('ponowienie po nieznanym wyniku wysyła też pole przywrócone do poprzedniej wartości', async () => {
    api.zmienFakture.mockRejectedValueOnce(BRAK_SIECI);
    await edytuj(CZEKA);
    await wpisz(/^Uwagi/, 'x');
    await klik('Zapisz');
    await okno().findByRole('alert');
    await wpisz(/^Uwagi/, '');
    await klik('Zapisz');
    await zamkniete();
    expect(api.zmienFakture.mock.calls[1][1]).toMatchObject({ uwagi: null });
  });

  it('wydatek czekający: kwoty nie da się skasować; bez wyciągu: kwota tylko w Miesiącu', async () => {
    await edytuj(CZEKA);
    await wpisz(/^Kwota do zapłaty/, '');
    await klik('Zapisz');
    expect(okno().getByRole('alert')).toHaveTextContent(/Uzupełnij pole „Kwota do zapłaty”/);
    expect(api.zmienFakture).not.toHaveBeenCalled();
    cleanup();
    const gotowka = { ...CZEKA, czeka_na_bank: false };
    ustaw({ faktury: [gotowka] });
    await edytuj(gotowka);
    expect(okno().getByText(/bez wyciągu\. Kwotę, datę i osobę zmienisz w Miesiącu/)).toBeInTheDocument();
    expect(okno().queryByLabelText(/^Kwota do zapłaty/)).not.toBeInTheDocument();
  });

  it('potwierdzona przez bank: bez pól kwoty; bez zmian nic nie wysyła', async () => {
    await edytuj(POTWIERDZONA);
    expect(okno().queryByLabelText(/^Kwota do zapłaty/)).not.toBeInTheDocument();
    expect(okno().getByText(/potwierdzony przez bank\. Kwotę, datę i osobę zmienisz w Miesiącu/)).toBeInTheDocument();
    await klik('Zapisz');
    await zamkniete();
    expect(api.zmienFakture).not.toHaveBeenCalled();
  });

  it('faktura bez wydatku dostaje go po wpisaniu kwoty', async () => {
    const f = { ...CZEKA, transakcja_id: null, wydatek_kwota: null, kwota_pelna: null, wydatek_data: null, czeka_na_bank: false };
    ustaw({ faktury: [f] });
    await edytuj(f);
    await wpisz(/^Kwota do zapłaty/, '391,12');
    await klik('Zapisz');
    await zamkniete();
    expect(api.zmienFakture.mock.calls[0][1]).toEqual({});
    expect(api.zmienFakture.mock.calls[0][2]).toMatchObject({ wybor: { tryb: 'nowy' }, zmianyWydatku: { kwota_pelna: 391.12, kontrahent: 'gazownia', termin: '2026-12-28' } });
  });

  it('usuwanie: wydatek domyślnie zostaje, można go usunąć, a potwierdzonego nie', async () => {
    await edytuj(CZEKA);
    await klik('Usuń');
    await user.click(okno().getByRole('checkbox', { name: /Usuń też wydatek/ }));
    await klik('Usuń');
    await zamkniete();
    expect(api.usunFakture.mock.calls[0].slice(0, 2)).toEqual([CZEKA.id, true]);
    cleanup();
    await edytuj(POTWIERDZONA);
    await klik('Usuń');
    expect(okno().queryByRole('checkbox')).not.toBeInTheDocument();
    expect(okno().getByText(/Wydatek potwierdził bank, więc zostanie/)).toBeInTheDocument();
    await klik('Usuń');
    await zamkniete();
    expect(api.usunFakture.mock.calls[1].slice(0, 2)).toEqual([POTWIERDZONA.id, false]);
  });

  it('odłączenie wydatku', async () => {
    await edytuj(POTWIERDZONA);
    await klik('Odłącz wydatek');
    await klik('Odłącz');
    await zamkniete();
    expect(api.rozlaczFakture.mock.calls[0][0]).toBe(POTWIERDZONA.id);
  });
});

describe('odczyt', () => {
  const nowy = async (stan) => { renderuj(); await user.click(await screen.findByRole('button', { name: 'Dodaj odczyt' })); await wpisz(/^Stan licznika/, stan); };

  it('niższy od poprzedniego ostrzega, ale da się zapisać; ponowienie ma to samo id', async () => {
    api.dodajOdczyt.mockRejectedValueOnce(BRAK_SIECI);
    await nowy('12,5');
    expect(okno().getByText(/Stan jest niższy niż 15\.12\.2026/)).toBeInTheDocument();
    await klik('Zapisz');
    await okno().findByRole('alert');
    await klik('Zapisz');
    await zamkniete();
    const [a, b] = api.dodajOdczyt.mock.calls;
    expect(a[1]).toEqual({ licznik: 'gaz', data: '2026-12-20', stan_m3: 12.5, uwagi: null });
    expect(b[0]).toBe(a[0]);
  });

  it('data z przyszłości, zły stan i powtórzona data mają komunikaty', async () => {
    await nowy('abc');
    await klik('Zapisz');
    expect(okno().getByRole('alert')).toHaveTextContent(/„Stan licznika” wpisz liczbę/);
    await wpisz(/^Data/, '2026-12-21');
    await klik('Zapisz');
    expect(okno().getByRole('alert')).toHaveTextContent(/z przyszłości/);
    await wpisz(/^Data/, '2026-12-15');
    await wpisz(/^Stan licznika/, '3000');
    api.dodajOdczyt.mockRejectedValue(blad('23505'));
    await klik('Zapisz');
    expect(await okno().findByText(/Odczyt z tą datą już jest na liście/)).toBeInTheDocument();
  });

  it('zmiana wysyła tylko zmienione pole, usunięcie pyta', async () => {
    renderuj();
    await user.click(await screen.findByRole('button', { name: 'Edytuj: odczyt z 15.12.2026' }));
    await wpisz(/^Stan licznika/, '2913');
    await klik('Zapisz');
    await zamkniete();
    expect(api.zmienOdczyt.mock.calls[0].slice(0, 2)).toEqual(['o24', { stan_m3: 2913 }]);
    await user.click(screen.getByRole('button', { name: 'Edytuj: odczyt z 15.12.2026' }));
    await klik('Usuń');
    await klik('Usuń');
    await zamkniete();
    expect(api.usunOdczyt.mock.calls[0][0]).toBe('o24');
  });

  it('wydatek dodany na innym ekranie odświeża dane', async () => {
    renderuj();
    await kafelek('Koszt w tym miesiącu');
    const { oglosZmiany } = await import('../../../lib/zmianyDanych');
    act(() => oglosZmiany(['transakcje']));
    await waitFor(() => expect(api.getMedia).toHaveBeenCalledTimes(2));
  });
});
