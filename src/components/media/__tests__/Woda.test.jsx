import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/supabase', () => ({ supabase: {}, db: {} }));
vi.mock('../../../services/media', () => ({
  getMedia: vi.fn(), kandydaciWydatku: vi.fn(), getWydatek: vi.fn(), dodajFakture: vi.fn(), zmienFakture: vi.fn(), rozlaczFakture: vi.fn(), usunFakture: vi.fn(),
  dodajOdczyt: vi.fn(), zmienOdczyt: vi.fn(), usunOdczyt: vi.fn(),
}));

import * as api from '../../../services/media';
import { ToastProvider } from '../../../contexts/ToastContext';
import { wodaZBazy } from '../../../test/atrapaMediow';
import Woda from '../Woda';
import { brakRachunku, polaczMiesiace, razem } from '../obliczenia';

const B = wodaZBazy();
const DANE = { faktury: B.v_faktury, odczyty: B.odczyty, zuzycie: B.v_zuzycie_miesieczne, koszty: B.v_koszty_miesieczne, osoby: ['Osoba A', 'Osoba B'], sprzedawcy: ['wodociągi'] };
const ustaw = (inne = {}) => api.getMedia.mockResolvedValue({ ...DANE, ...inne });

const user = userEvent.setup({ advanceTimers: () => {} });
const renderuj = () => render(<ToastProvider><Woda /></ToastProvider>);
const tekst = (el) => el.textContent.replace(/\s+/g, ' ');
const kafelek = async (tytul) => tekst((await screen.findByText(tytul, { selector: 'p' })).parentElement);
const okno = () => within(screen.getAllByRole('dialog').at(-1));
const wpisz = async (etykieta, wartosc) => {
  const pole = okno().getByLabelText(etykieta);
  await user.clear(pole);
  await user.type(pole, wartosc);
};
const zapisz = async () => {
  await user.click(okno().getByRole('button', { name: 'Zapisz' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
};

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

describe('koszt łączny', () => {
  const k = (miesiac, koszt, czekaja_na_bank = 0) => ({ miesiac, koszt, czekaja_na_bank });
  const mapa = (...koszty) => polaczMiesiace([], koszty, '2026-03-01');

  it('sumuje w groszach, zna brakujący rachunek, a zero po obu stronach to nie brak', () => {
    const m = razem({ woda: mapa(k('2026-01-01', 0.1), k('2026-03-01', 70)), scieki: mapa(k('2026-01-01', 0.2, 1)) });
    expect([...m.values()].map(x => [x.miesiac, x.koszt, x.czekaja_na_bank, brakRachunku(x)])).toEqual([
      ['2026-01-01', 0.3, 1, ''], ['2026-02-01', 0, 0, ''], ['2026-03-01', 70, 0, 'bez ścieków'],
    ]);
    expect(brakRachunku(razem({ woda: mapa(), scieki: mapa(k('2026-03-01', 5)) }).get('2026-03-01'))).toBe('bez wody');
    expect(brakRachunku(undefined)).toBe('');
    expect(razem({ woda: new Map(), scieki: new Map() }).size).toBe(0);
  });
});

describe('ekran', () => {
  it('pobiera oba rodzaje; kafelki osobno dla wody i ścieków, koszt z brakującym rachunkiem, cena razem', async () => {
    renderuj();
    expect(await kafelek('Woda, listopad 2026')).toMatch(/11 m³rok wcześniej \d+ m³/);
    expect(await kafelek('Ścieki, październik 2026')).toMatch(/m³rok wcześniej/);
    expect(await kafelek('Koszt w tym miesiącu')).toMatch(/60,50 złbez ścieków, czeka na potwierdzenie z banku/);
    expect(await kafelek('Cena 1 m³ razem')).toMatch(/13,30 złwoda 5,50 zł, ścieki 7,80 zł/);
    expect(api.getMedia).toHaveBeenCalledWith(['woda', 'scieki']);
  });

  it('rok: osobne sumy, a miesiąc z jednym rachunkiem opisany w tabeli', async () => {
    renderuj();
    const karta = tekst((await screen.findByRole('heading', { name: 'Rok 2026' })).closest('section'));
    expect(karta).toMatch(/Woda: \d+ m³ \(pełne miesiące: 11\)/);
    expect(karta).toMatch(/Ścieki: \d+ m³ \(pełne miesiące: 10\)/);
    expect(karta).toMatch(/Koszt do końca poprzedniego miesiąca: /);
    expect(karta).toMatch(/grudzień 2026——60,50bez ścieków/);
    expect(karta).toMatch(/listopad 2026.*woda [\d,]+ zł, ścieki [\d,]+ zł/);
  });

  it('cena tylko jednego rachunku nie udaje ceny razem', async () => {
    ustaw({ faktury: DANE.faktury.filter(f => f.rodzaj === 'woda') });
    renderuj();
    expect(await kafelek('Cena 1 m³ wody')).toMatch(/5,50 złnie ma jeszcze ceny ścieków/);
    cleanup();
    ustaw({ faktury: DANE.faktury.filter(f => f.rodzaj === 'scieki') });
    renderuj();
    expect(await kafelek('Cena 1 m³ ścieków')).toMatch(/7,80 złnie ma jeszcze ceny wody/);
  });

  it('same wydatki i pusto: zdania zamiast zer', async () => {
    ustaw({ faktury: [], odczyty: [], zuzycie: [] });
    renderuj();
    expect(await kafelek('Koszt w tym miesiącu')).toMatch(/60,50 zł/);
    expect(await kafelek('Ścieki')).toMatch(/—potrzebna faktura za ścieki/);
    cleanup();
    ustaw({ faktury: [], odczyty: [], zuzycie: [], koszty: [] });
    renderuj();
    await screen.findByText('Nie ma jeszcze zużycia ani kosztów');
    expect(document.body.textContent).not.toMatch(/0,00/);
  });
});

describe('faktura', () => {
  const nowa = async () => { renderuj(); await user.click(await screen.findByRole('button', { name: 'Dodaj fakturę' })); };

  it('za ścieki: rodzaj trafia do zapisu i do szukania wydatku', async () => {
    await nowa();
    await user.selectOptions(okno().getByLabelText('Za co'), 'scieki');
    await wpisz(/^Okres od/, '2026-11-01');
    await wpisz(/^Okres do/, '2026-11-30');
    await wpisz(/^Ilość, m³/, '11');
    await wpisz(/^Kwota do zapłaty/, '85,80');
    await wpisz(/^Termin płatności/, '2026-12-22');
    expect(okno().queryByLabelText(/kWh/)).not.toBeInTheDocument();
    await zapisz();
    expect(api.kandydaciWydatku).toHaveBeenCalledWith(expect.objectContaining({ rodzaj: 'scieki', kwota_pelna: 85.8 }));
    expect(api.dodajFakture.mock.calls[0][1]).toMatchObject({ rodzaj: 'scieki', zuzycie_m3: 11, zuzycie_kwh: null });
  });

  it('zmiana rodzaju podmienia podpowiedzianego sprzedawcę, ale nie wpisanego ręcznie', async () => {
    ustaw({ faktury: DANE.faktury.map(f => (f.rodzaj === 'scieki' ? { ...f, kontrahent: 'kanalizacja', udzial: '1/2' } : f)) });
    await nowa();
    await wpisz(/^Kwota do zapłaty/, '10');
    expect(okno().getByLabelText(/^Sprzedawca/)).toHaveValue('wodociągi');
    await user.selectOptions(okno().getByLabelText('Za co'), 'scieki');
    expect(okno().getByLabelText(/^Sprzedawca/)).toHaveValue('kanalizacja');
    expect(okno().getByLabelText(/^Nasz udział/)).toHaveValue('1/2');
    await wpisz(/^Sprzedawca/, 'inny');
    await user.selectOptions(okno().getByLabelText('Za co'), 'woda');
    expect(okno().getByLabelText(/^Sprzedawca/)).toHaveValue('inny');
  });

  it('ten sam okres za wodę i ścieki to nie powtórka', async () => {
    const woda = DANE.faktury.find(f => f.rodzaj === 'woda');
    ustaw({ faktury: DANE.faktury.filter(f => f.rodzaj === 'woda') });
    await nowa();
    await wpisz(/^Okres od/, woda.okres_od);
    await wpisz(/^Okres do/, woda.okres_do);
    expect(okno().getByText(/Za ten okres jest już na liście/)).toBeInTheDocument();
    await user.selectOptions(okno().getByLabelText('Za co'), 'scieki');
    expect(okno().queryByText(/Za ten okres jest już na liście/)).not.toBeInTheDocument();
  });

  it('przy edycji rodzaj jest stały', async () => {
    renderuj();
    await user.click(await screen.findByRole('button', { name: /Edytuj: Ścieki, Rozliczenie K\/2026\/10/ }));
    expect(okno().queryByLabelText('Za co')).not.toBeInTheDocument();
    expect(okno().getByText('Ścieki')).toBeInTheDocument();
    await wpisz(/^Uwagi/, 'x');
    await zapisz();
    expect(api.zmienFakture.mock.calls[0][1]).toEqual({ uwagi: 'x' });
  });
});

it('odczyt trafia do wodomierza', async () => {
  renderuj();
  await user.click(await screen.findByRole('button', { name: 'Dodaj odczyt' }));
  await wpisz(/^Stan licznika/, '999');
  await zapisz();
  expect(api.dodajOdczyt.mock.calls[0][1]).toMatchObject({ licznik: 'woda', stan_m3: 999 });
});
