import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/supabase', () => ({ supabase: {}, db: {} }));
vi.mock('../../../services/oszczednosci', () => ({ getOszczednosci: vi.fn(), zapiszSalda: vi.fn(), dodajKonto: vi.fn(), zmienKonto: vi.fn(), usunKonto: vi.fn() }));

import * as api from '../../../services/oszczednosci';
import { ustawBiezacego } from '../../../lib/wlasciciel';
import { ToastProvider } from '../../../contexts/ToastContext';
import { widokMiesieczny } from '../../../test/atrapaOszczednosci';
import Oszczednosci from '../Oszczednosci';
import { bezSaldaZa, kontaWMiesiacu, miesiaceWstecz, ostatniMiesiac, przesun, sumaSald, wedlugRodzaju } from '../obliczenia';

const konto = (id, nazwa, inne = {}) => ({ id, nazwa, rodzaj: 'konto', opakowanie: null, kolejnosc: 1, zamkniete_od: null, ...inne });
const salda = (...wiersze) => wiersze.map(([konto_id, miesiac, saldo]) => ({ konto_id, miesiac: `2026-${miesiac}-01`, saldo }));
const A = konto('a', 'Konto A');
const B = konto('b', 'Obligacje B', { rodzaj: 'obligacje', opakowanie: 'ike', kolejnosc: 2 });
const PELNE = salda(['a', '10', 1000], ['b', '10', 500], ['a', '11', 1200.5], ['b', '11', 510]);
const ustaw = (konta, s) => api.getOszczednosci.mockResolvedValue({ konta, salda: s, miesiace: widokMiesieczny(konta, s) });

const user = userEvent.setup({ advanceTimers: () => {} });
const renderuj = () => render(<ToastProvider><Oszczednosci /></ToastProvider>);
const tekst = (el) => el.textContent.replace(/\s+/g, ' ');
const kafelek = async (tytul) => tekst((await screen.findByText(tytul, { selector: 'p' })).parentElement);
const okno = () => within(screen.getByRole('dialog'));
const otworzSalda = async () => { renderuj(); await user.click(await screen.findByRole('button', { name: 'Wpisz salda za miesiąc' })); };
const zapisz = () => user.click(okno().getByRole('button', { name: 'Zapisz' }));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z'), toFake: ['Date'] });
  vi.clearAllMocks();
  for (const fn of [api.zapiszSalda, api.dodajKonto, api.zmienKonto, api.usunKonto]) fn.mockReset().mockResolvedValue();
  ustaw([A, B], PELNE);
});
afterEach(async () => {
  cleanup();
  ustawBiezacego(undefined);
  vi.useRealTimers();
  await new Promise(r => setTimeout(r, 20)); // popstate po zamkniętym oknie
});

describe('obliczenia', () => {
  it('miesiące przez granicę roku', () => {
    expect([przesun('2026-01-01', -1), przesun('2026-12-01', 1), przesun('2026-12-01', -12)]).toEqual(['2025-12-01', '2027-01-01', '2025-12-01']);
    expect(miesiaceWstecz('2025-11-01', '2026-01-01')).toEqual(['2026-01-01', '2025-12-01', '2025-11-01']);
  });

  it('brakujące salda: bez kont zamkniętych i założonych później, z kontem bez żadnego salda', () => {
    const konta = [A, B, konto('c', 'C', { zamkniete_od: '2026-11-01' }), konto('d', 'D'), konto('e', 'E')];
    const s = salda(['a', '10', 1], ['b', '11', 1], ['c', '10', 1], ['d', '12', 1]);
    expect(bezSaldaZa(konta, s, '2026-11-01').map(k => k.id)).toEqual(['a', 'e']);
  });

  it('pokazywany miesiąc: ostatni z wpisem, a po zamknięciu wszystkich kont zero', () => {
    const zamkniete = [{ ...A, zamkniete_od: '2026-12-01' }, B];
    expect(ostatniMiesiac(widokMiesieczny(zamkniete, PELNE)).miesiac).toBe('2026-11-01');
    const wszystkie = zamkniete.map(k => ({ ...k, zamkniete_od: '2026-12-01' }));
    expect(ostatniMiesiac(widokMiesieczny(wszystkie, PELNE))).toMatchObject({ miesiac: '2026-12-01', stan: 0, zamkniete: 1710.5 });
    expect(ostatniMiesiac([])).toBeNull();
  });

  it('konta sumują się do stanu z bazy, także z saldem sprzed miesiąca', () => {
    const s = salda(['a', '10', 0.1], ['b', '11', 0.2]);
    const wStanie = kontaWMiesiacu([A, B], s, '2026-11-01');
    expect(sumaSald(wStanie)).toBe(0.3);
    expect(wedlugRodzaju(wStanie).map(r => [r.rodzaj, r.suma])).toEqual([['obligacje', 0.2], ['konto', 0.1]]);
  });
});

describe('ekran', () => {
  it('stan, przyrost, część emerytalna i konta', async () => {
    renderuj();
    expect(await kafelek('Stan łączny')).toContain('1710,50 złkoniec miesiąca: listopad 2026');
    expect(await kafelek('Przyrost w miesiącu')).toContain('+210,50 złwpłaty, odsetki i zmiana wyceny razem');
    expect(await kafelek('W tym emerytalne')).toContain('510,00 złpozostałe: 1200,50 zł');
    expect(screen.queryByText(/Brakuje sald/)).not.toBeInTheDocument();
    expect(screen.queryByText(/odłożon/i)).not.toBeInTheDocument();
  });

  it('brak salda: przypomnienie, ostatnie znane z datą, przyrost niepewny', async () => {
    ustaw([A, B], PELNE.slice(0, 3));
    renderuj();
    expect(await screen.findByText('Brakuje sald za listopad 2026: Obligacje B.')).toBeInTheDocument();
    expect(await kafelek('Stan łączny')).toContain('1700,50 zł');
    expect(await kafelek('Przyrost w miesiącu')).toContain('niepewny, brakuje części sald');
    expect(tekst(screen.getByText('Obligacje B').closest('li'))).toMatch(/500,00 złpaździernik 2026/);
  });

  it('konto dodane i zamknięte osobno od przyrostu', async () => {
    ustaw([{ ...A, zamkniete_od: '2026-11-01' }, B, konto('c', 'Nowe')], [...PELNE.slice(0, 2), ...salda(['b', '11', 510], ['c', '11', 1000])]);
    renderuj();
    expect(await kafelek('Przyrost w miesiącu')).toContain('+10,00 złosobno dodane konta +1000,00 zł, zamknięte konta -1000,00 zł');
    expect(screen.getByText('Zamknięte konta (1)')).toBeInTheDocument();
  });

  it('bez kont: tylko zachęta; błąd: komunikat zamiast zer', async () => {
    ustaw([], []);
    const { unmount } = renderuj();
    expect(await screen.findByText('Nie ma jeszcze kont')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wpisz salda za miesiąc' })).not.toBeInTheDocument();
    unmount();
    api.getOszczednosci.mockRejectedValue(new Error('500'));
    renderuj();
    expect(await screen.findByText('Nie udało się wczytać oszczędności.')).toBeInTheDocument();
  });
});

describe('salda za miesiąc', () => {
  it('zaległy miesiąc, podpowiedź poprzednich i zapis tylko zmienionych', async () => {
    ustaw([A, B], PELNE.slice(0, 3));
    await otworzSalda();
    expect(okno().getByLabelText('Miesiąc')).toHaveValue('2026-11-01');
    expect(okno().getByLabelText('Konto A')).toHaveValue('1200,5');
    expect(tekst(screen.getByRole('dialog'))).toContain('Poprzednio: 500,00 zł (październik 2026)');
    await user.click(okno().getByRole('button', { name: 'Bez zmian: Obligacje B' }));
    await zapisz();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.zapiszSalda.mock.calls[0][0]).toEqual([{ konto_id: 'b', miesiac: '2026-11-01', saldo: 500, mozliwe: [null] }]);
    expect(api.getOszczednosci).toHaveBeenCalledTimes(2);
  });

  it('komplet za poprzedni miesiąc: otwiera się bieżący; kwoty z dwóch miesięcy zapisują się razem', async () => {
    await otworzSalda();
    expect(okno().getByLabelText('Miesiąc')).toHaveValue('2026-12-01');
    await user.type(okno().getByLabelText('Konto A'), '1 300,25');
    await user.selectOptions(okno().getByLabelText('Miesiąc'), '2026-09-01');
    expect(okno().getByLabelText('Konto A')).toHaveValue('');
    await user.type(okno().getByLabelText('Konto A'), '0');
    expect(okno().getByText('Zapiszą się też zmiany za: grudzień 2026.')).toBeInTheDocument();
    await zapisz();
    expect(api.zapiszSalda.mock.calls[0][0]).toEqual([
      { konto_id: 'a', miesiac: '2026-12-01', saldo: 1300.25, mozliwe: [null] }, { konto_id: 'a', miesiac: '2026-09-01', saldo: 0, mozliwe: [null] },
    ]);
  });

  it('wyczyszczone pole usuwa wpis, a zła kwota nie wychodzi', async () => {
    await otworzSalda();
    await user.selectOptions(okno().getByLabelText('Miesiąc'), '2026-11-01');
    await user.clear(okno().getByLabelText('Obligacje B'));
    await user.clear(okno().getByLabelText('Konto A'));
    await user.type(okno().getByLabelText('Konto A'), 'abc');
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('Konto A, listopad 2026: wpisz kwotę');
    expect(api.zapiszSalda).not.toHaveBeenCalled();
    await user.clear(okno().getByLabelText('Konto A'));
    await user.type(okno().getByLabelText('Konto A'), '1200,5');
    await zapisz();
    expect(api.zapiszSalda.mock.calls[0][0]).toEqual([{ konto_id: 'b', miesiac: '2026-11-01', saldo: null, mozliwe: [510] }]);
  });

  it('po nieudanym zapisie kwoty zostają, a przywrócona też się wysyła', async () => {
    api.zapiszSalda.mockRejectedValueOnce(new Error('Failed to fetch'));
    await otworzSalda();
    await user.selectOptions(okno().getByLabelText('Miesiąc'), '2026-11-01');
    const pole = okno().getByLabelText('Konto A');
    await user.clear(pole);
    await user.type(pole, '1');
    await zapisz();
    expect(await okno().findByRole('alert')).toHaveTextContent('Nie wiadomo, czy zmiana dotarła');
    expect(pole).toHaveValue('1');
    await user.clear(pole);
    await user.type(pole, '1200,5');
    await zapisz();
    expect(api.zapiszSalda.mock.calls[1][0]).toEqual([{ konto_id: 'a', miesiac: '2026-11-01', saldo: 1200.5, mozliwe: [1200.5, 1] }]);
    expect(api.getOszczednosci).toHaveBeenCalledTimes(3); // start, po błędzie, po zapisie
  });

  it('kwota zaokrąglona do groszy jak w bazie; częściowy zapis jest nazwany', async () => {
    api.zapiszSalda.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '42501', czesciowo: true }));
    await otworzSalda();
    await user.type(okno().getByLabelText('Konto A'), '10,126');
    await zapisz();
    expect(api.zapiszSalda.mock.calls[0][0][0].saldo).toBe(10.13);
    expect(await okno().findByRole('alert')).toHaveTextContent('Część zmian jest już zapisana.');
  });

  it('konto usunięte obok: komunikat, a ponowiony zapis zachowuje resztę', async () => {
    api.zapiszSalda.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'KONTO_NIEDOSTEPNE' }));
    await otworzSalda();
    await user.type(okno().getByLabelText('Konto A'), '5');
    await user.type(okno().getByLabelText('Obligacje B'), '6');
    ustaw([A], PELNE.filter(s => s.konto_id === 'a'));
    await zapisz();
    expect(await okno().findByRole('status')).toHaveTextContent('Nie zapiszą się kwoty kont usuniętych albo zamkniętych na innym urządzeniu: Obligacje B.');
    await zapisz();
    expect(api.zapiszSalda.mock.calls[1][0]).toEqual([{ konto_id: 'a', miesiac: '2026-12-01', saldo: 5, mozliwe: [null, 5] }]);
  });

  it('zapis dostaje osobę z chwili kliknięcia; po zmianie konta nie ma komunikatu ani zamknięcia', async () => {
    ustawBiezacego('u1');
    let dokoncz;
    api.zapiszSalda.mockReturnValueOnce(new Promise(r => { dokoncz = r; }));
    await otworzSalda();
    await user.type(okno().getByLabelText('Konto A'), '5');
    await zapisz();
    expect(api.zapiszSalda.mock.calls[0][1]).toBe('u1');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); // w trakcie zapisu nic nie zamyka
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    ustawBiezacego('u2');
    await act(async () => dokoncz());
    expect(screen.queryByText('Salda zapisane')).not.toBeInTheDocument();
    expect(api.getOszczednosci).toHaveBeenCalledTimes(1);
  });

  it('okno zamknięte przez „wstecz”: błąd trafia do powiadomienia, a nowe okno zostaje otwarte', async () => {
    let odrzuc;
    let dokoncz;
    api.zapiszSalda.mockReturnValueOnce(new Promise((_, r) => { odrzuc = r; })).mockReturnValueOnce(new Promise(r => { dokoncz = r; }));
    await otworzSalda();
    const wstecz = async () => {
      await user.type(okno().getByLabelText('Konto A'), '5');
      await zapisz();
      window.history.back();
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };
    await wstecz();
    await act(async () => odrzuc(new Error('Failed to fetch')));
    expect(screen.getByText(/Nie wiadomo, czy zmiana dotarła/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Wpisz salda za miesiąc' }));
    await wstecz();
    await user.click(screen.getByRole('button', { name: 'Wpisz salda za miesiąc' }));
    await act(async () => dokoncz());
    expect(screen.getByText('Salda zapisane')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('zamkniętego konta nie ma w miesiącach po zamknięciu', async () => {
    ustaw([A, { ...B, zamkniete_od: '2026-12-01' }], PELNE);
    await otworzSalda();
    expect(okno().queryByLabelText('Obligacje B')).not.toBeInTheDocument();
    await user.selectOptions(okno().getByLabelText('Miesiąc'), '2026-11-01');
    expect(okno().getByLabelText('Obligacje B')).toBeInTheDocument();
  });
});

describe('konto', () => {
  it('nowe konto wymaga salda; ponowiony zapis ma to samo id', async () => {
    api.dodajKonto.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '23505' }));
    renderuj();
    await user.click(await screen.findByRole('button', { name: 'Dodaj konto' }));
    await user.type(okno().getByLabelText(/^Nazwa/), 'ETF');
    await user.selectOptions(okno().getByLabelText('Rodzaj'), 'etf');
    await user.selectOptions(okno().getByLabelText('Program emerytalny'), 'ikze');
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('Jeśli konto jest puste, wpisz 0');
    expect(api.dodajKonto).not.toHaveBeenCalled();
    await user.type(okno().getByLabelText(/^Saldo\s*W/), '10');
    await zapisz();
    expect(await okno().findByText('Jest już otwarte konto o tej nazwie.')).toBeInTheDocument();
    await zapisz();
    const [pierwsze, drugie] = api.dodajKonto.mock.calls;
    expect(drugie[0]).toBe(pierwsze[0]);
    expect(drugie.slice(1, 3)).toEqual([{ nazwa: 'ETF', rodzaj: 'etf', opakowanie: 'ikze', kolejnosc: 3 }, [{ miesiac: '2026-11-01', saldo: 10 }]]);
    // Tamta próba mogła zapisać listopad, więc po zmianie miesiąca trzeba go usunąć.
    await user.click(screen.getByRole('button', { name: 'Dodaj konto' }));
    api.dodajKonto.mockRejectedValueOnce(new Error('Failed to fetch'));
    await user.type(okno().getByLabelText(/^Nazwa/), 'X');
    await user.type(okno().getByLabelText(/^Saldo\s*W/), '500');
    await zapisz();
    await okno().findByRole('alert');
    await user.selectOptions(okno().getByLabelText('Saldo na koniec miesiąca'), '2026-10-01');
    await zapisz();
    expect(api.dodajKonto.mock.calls[3][2]).toEqual([{ miesiac: '2026-11-01', saldo: null }, { miesiac: '2026-10-01', saldo: 500 }]);
  });

  it('po nieudanej zmianie konta kolejna próba wysyła wszystkie pola', async () => {
    api.zmienKonto.mockRejectedValueOnce(new Error('Failed to fetch'));
    renderuj();
    await user.click(await screen.findByRole('button', { name: 'Edytuj: Konto A' }));
    await user.type(okno().getByLabelText(/^Nazwa/), 'x');
    await zapisz();
    await okno().findByRole('alert');
    await user.type(okno().getByLabelText(/^Nazwa/), '{Backspace}');
    await zapisz();
    expect(api.zmienKonto.mock.calls.map(c => c[1])).toEqual([{ nazwa: 'Konto Ax' }, { nazwa: 'Konto A', rodzaj: 'konto', opakowanie: null, zamkniete_od: null }]);
  });

  it('zamknięcie: wysyła tylko to pole, ostrzega o późniejszych saldach, bez usuwania', async () => {
    renderuj();
    await user.click(await screen.findByRole('button', { name: 'Edytuj: Konto A' }));
    expect(okno().queryByRole('button', { name: 'Usuń' })).not.toBeInTheDocument();
    const zamkniete = okno().getByLabelText(/^Zamknięte od/);
    expect([...zamkniete.options].map(o => o.value)).toEqual(['', '2027-01-01', '2026-12-01', '2026-11-01']);
    await user.selectOptions(zamkniete, '2026-11-01');
    expect(okno().getByText(/nie będą liczone/)).toBeInTheDocument();
    await user.selectOptions(zamkniete, '2026-12-01');
    await zapisz();
    expect(api.zmienKonto.mock.calls[0].slice(0, 2)).toEqual(['a', { zamkniete_od: '2026-12-01' }]);
  });

  it('konto bez sald da się usunąć po potwierdzeniu', async () => {
    ustaw([A], []);
    renderuj();
    expect(await screen.findByText('brak salda')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edytuj: Konto A' }));
    await user.click(okno().getByRole('button', { name: 'Usuń' }));
    expect(api.usunKonto).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog', { name: 'Usunąć to konto?' })).getByRole('button', { name: 'Usuń' }));
    await waitFor(() => expect(api.usunKonto.mock.calls[0]?.[0]).toBe('a'));
  });
});
