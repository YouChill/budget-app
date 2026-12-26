import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Kolejka zmieniana na innym urządzeniu, gdy ta lista jest otwarta (#188, #254).

vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase());
const ai = vi.hoisted(() => ({
  isAIEnabled: vi.fn(), categorizeWithAI: vi.fn(), saveCategoryRule: vi.fn(), saveCategoryRulesBatch: vi.fn(),
}));
vi.mock('../../services/categoryAI', () => ai);
const api = vi.hoisted(() => ({
  getKolejka: vi.fn(), getKontekstParowania: vi.fn(), zatwierdzKolejke: vi.fn(), ustawStatusKolejki: vi.fn(),
  getReguly: vi.fn(), addRegula: vi.fn(), deleteRegula: vi.fn(), getTransakcja: vi.fn(), getWykluczoneSposrod: vi.fn(),
}));
vi.mock('../../services/api', () => api);

import Kolejka from '../kolejka/Kolejka';
import { TABELE, oglosZmiany } from '../../lib/zmianyDanych';
import { ToastProvider } from '../../contexts/ToastContext';

const kategorie = {
  Wydatek: { Jedzenie: ['Zakupy domowe'], Transport: ['Paliwo'], Inne: ['Nieprzewidziane'] },
  Przychód: {},
};
const dowod = (id, dzien, opis) => ({
  id, zrodlo: 'millennium', data: `2026-10-${dzien}`, kwota_pelna: -10, opis, osoba: 'Ala',
  kontrahent: null, dokument: null, rachunek_hmac: null, status: 'nowy',
});
const BIE = dowod('bie', '01', 'BIEDRONKA');
const ORL = dowod('orl', '03', 'ORLEN');
const XYZ = dowod('xyz', '05', 'XYZ');
const ABC = dowod('abc', '02', 'ABC'); // datą wchodzi w środek
const limit = () => Object.assign(new Error('Serwer nie odpowiedział na czas'), { code: 'LIMIT_CZASU' });

let baza, onDirtyChange;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  baza = [BIE, ORL, XYZ];
  onDirtyChange = vi.fn();
  api.getReguly.mockResolvedValue([]);
  api.getKolejka.mockImplementation(async ({ status = 'nowy' } = {}) => (status === 'nowy' ? baza : []));
  api.getKontekstParowania.mockResolvedValue(null);
  api.getWykluczoneSposrod.mockResolvedValue(new Set());
  ai.isAIEnabled.mockReturnValue(false);
  ai.saveCategoryRulesBatch.mockResolvedValue();
});
afterEach(() => vi.unstubAllGlobals());

const otworz = async (czekajNa = 'BIEDRONKA') => {
  render(<ToastProvider><Kolejka kategorie={kategorie} osoby={['Ala', 'Ola']} onDirtyChange={onDirtyChange} /></ToastProvider>);
  await screen.findByDisplayValue(czekajNa);
};
const obok = (nowaBaza, tabele = ['transakcje_dowody']) => act(async () => {
  baza = nowaBaza;
  oglosZmiany(tabele);
});
const opisy = () => screen.queryAllByLabelText('Opis').map(p => p.value);
const wiersz = (opis) => within(screen.getByDisplayValue(opis).closest('tr'));
const zmien = (opis, pole, value) => fireEvent.change(wiersz(opis).getByLabelText(pole), { target: { value } });
const klik = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const paski = () => screen.getByRole('status', { name: 'Zmiany w kolejce' }).textContent;

describe('operacja rozliczona na innym urządzeniu', () => {
  it('zostaje na miejscu, zablokowana i podpisana, i nie idzie do zatwierdzenia', async () => {
    await otworz();
    expect(paski()).toBe('');
    await obok([ORL, XYZ]);
    expect(opisy()).toEqual(['BIEDRONKA', 'ORLEN', 'XYZ']);
    expect(wiersz('BIEDRONKA').getByText('Rozliczono na innym urządzeniu')).toBeInTheDocument();
    for (const p of screen.getByDisplayValue('BIEDRONKA').closest('tr').querySelectorAll('input, select, button')) expect(p).toBeDisabled();
    expect(paski()).toBe('1 operację rozliczono na innym urządzeniu.Usuń z listy');
    expect(screen.getByRole('heading', { name: /Do rozliczenia/ })).toHaveTextContent('(2)');
    expect(screen.getByRole('tab', { name: /Wszystkie/ })).toHaveTextContent('(2)');

    api.zatwierdzKolejke.mockResolvedValue({ zatwierdzone: 1, dolaczone: 0, pominiete: 0, polaczone: 0, wyniki: [{ status: 'dodana', dowod_id: 'orl' }] });
    baza = [XYZ];
    await klik('Zatwierdź 1');
    expect(api.zatwierdzKolejke.mock.lastCall[0].map(p => p.dowod_id)).toEqual(['orl']);
    expect(opisy()).toEqual(['BIEDRONKA', 'XYZ']);

    await klik('Usuń z listy');
    expect(opisy()).toEqual(['XYZ']);
    expect(paski()).toBe('');
    expect(screen.getByRole('heading', { name: /Do rozliczenia/ })).toHaveFocus();
  });

  it('niezatwierdzone poprawki innych wierszy zostają, a tego przestają się liczyć', async () => {
    await otworz();
    zmien('BIEDRONKA', 'Osoba', 'Ola');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await obok([ORL, XYZ]);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(wiersz('BIEDRONKA').getByText('Poprawki nie zostaną zapisane')).toBeInTheDocument();
    expect(paski()).toContain('Twoje poprawki (1) nie zostaną zapisane.');
    zmien('XYZ', 'Kategoria', 'Transport');
    await obok([XYZ], TABELE);
    expect(wiersz('XYZ').getByLabelText('Kategoria')).toHaveValue('Transport');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(paski()).toContain('2 operacje rozliczono na innym urządzeniu.');
  });

  it('przywrócona tam wraca do edycji razem z poprawkami', async () => {
    await otworz();
    zmien('BIEDRONKA', 'Osoba', 'Ola');
    await obok([ORL, XYZ]);
    await obok([BIE, ORL, XYZ]);
    expect(wiersz('BIEDRONKA').getByLabelText('Osoba')).toHaveValue('Ola');
    expect(wiersz('BIEDRONKA').getByLabelText('Osoba')).toBeEnabled();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(paski()).toBe('');
  });

  it('wykluczona tam ma własny podpis, a nieudane sprawdzenie nie psuje listy', async () => {
    await otworz();
    api.getWykluczoneSposrod.mockResolvedValue(new Set(['bie']));
    await obok([ORL, XYZ]);
    expect(api.getWykluczoneSposrod).toHaveBeenLastCalledWith(['bie']);
    expect(wiersz('BIEDRONKA').getByText('Wykluczono na innym urządzeniu')).toBeInTheDocument();
    expect(paski()).toContain('1 operację wykluczono na innym urządzeniu.');
    await obok([XYZ]);
    expect(wiersz('ORLEN').getByText('Rozliczono na innym urządzeniu')).toBeInTheDocument();
    expect(paski()).toContain('2 operacje rozliczono lub wykluczono na innym urządzeniu.');
    api.getWykluczoneSposrod.mockRejectedValue(new Error('sieć'));
    await obok([]);
    expect(wiersz('XYZ').getByText('Rozliczono na innym urządzeniu')).toBeInTheDocument();
    expect(wiersz('BIEDRONKA').getByText('Wykluczono na innym urządzeniu')).toBeInTheDocument();
  });

  it('szarzeje od razu, a podpis „Wykluczono" dochodzi po odpowiedzi', async () => {
    await otworz();
    let oddaj;
    api.getWykluczoneSposrod.mockReturnValue(new Promise(ok => { oddaj = ok; }));
    await obok([ORL, XYZ]);
    expect(wiersz('BIEDRONKA').getByText('Rozliczono na innym urządzeniu')).toBeInTheDocument();
    expect(wiersz('BIEDRONKA').getByLabelText('Kategoria')).toBeDisabled();
    await act(async () => oddaj(new Set(['bie'])));
    expect(wiersz('BIEDRONKA').getByText('Wykluczono na innym urządzeniu')).toBeInTheDocument();
  });

  it('wiersza w trakcie zatwierdzania nie rusza', async () => {
    let oddaj;
    api.zatwierdzKolejke.mockReturnValue(new Promise(ok => { oddaj = ok; }));
    await otworz();
    await klik('Zatwierdź 2');
    await obok([XYZ]); // własny zapis już w bazie, odpowiedzi jeszcze nie ma
    expect(wiersz('BIEDRONKA').getByText('Zatwierdzanie…')).toBeInTheDocument();
    expect(paski()).toBe('');
    await act(async () => oddaj({ zatwierdzone: 2, dolaczone: 0, pominiete: 0, polaczone: 0, wyniki: ['bie', 'orl'].map(dowod_id => ({ status: 'dodana', dowod_id })) }));
    expect(opisy()).toEqual(['XYZ']);
    expect(paski()).toBe('');
  });

  it('zmiana innych tabel nie pobiera kolejki', async () => {
    await otworz();
    api.getKolejka.mockClear();
    await obok(baza, TABELE.filter(t => t !== 'transakcje_dowody'));
    expect(api.getKolejka).not.toHaveBeenCalled();
  });
});

describe('nowe operacje', () => {
  it('czekają na „Pokaż", potem trafiają na miejsce według daty; reszta bez przeliczania', async () => {
    await otworz();
    zmien('XYZ', 'Osoba', 'Ola');
    api.getKontekstParowania.mockClear();
    await obok([BIE, ABC, ORL, XYZ]);
    expect(opisy()).toEqual(['BIEDRONKA', 'ORLEN', 'XYZ']);
    expect(paski()).toBe('Doszła 1 operacja.Pokaż');
    expect(api.getKontekstParowania).not.toHaveBeenCalled();
    // Świeży kontekst pasuje też do widocznych, ale tych nie zmieniamy.
    api.getKontekstParowania.mockResolvedValue({ zobowiazania: [], aliasy: [], bezDowodu: [
      { id: 't1', data: '2026-10-02', typ: 'Wydatek', kwota: 10, kategoria: 'Jedzenie', podkategoria: null, komentarz: 'zakupy' },
    ] });
    await klik('Pokaż');
    expect(opisy()).toEqual(['BIEDRONKA', 'ABC', 'ORLEN', 'XYZ']);
    expect(wiersz('ABC').getByLabelText('Co zrobić z możliwym duplikatem')).toBeInTheDocument();
    expect(wiersz('BIEDRONKA').queryByLabelText('Co zrobić z możliwym duplikatem')).not.toBeInTheDocument();
    expect(wiersz('XYZ').getByLabelText('Osoba')).toHaveValue('Ola');
    expect(paski()).toBe('');
  });

  it('na pustej liście pokazują się od razu', async () => {
    baza = [];
    render(<ToastProvider><Kolejka kategorie={kategorie} osoby={['Ala']} /></ToastProvider>);
    await screen.findByText('Brak operacji do rozliczenia.');
    await obok([BIE, ORL]);
    expect(opisy()).toEqual(['BIEDRONKA', 'ORLEN']);
    expect(paski()).toBe('');
  });

  it('„Usuń z listy" opróżnia listę: czekające pokazują się od razu', async () => {
    await otworz();
    await obok([ABC]);
    expect(paski()).toContain('3 operacje rozliczono');
    await klik('Usuń z listy');
    expect(opisy()).toEqual(['ABC']);
    expect(paski()).toBe('');
  });

  it('„Usuń z listy" przy pozostałych wierszach: nowe dalej czekają na „Pokaż"', async () => {
    await otworz();
    await obok([ABC, ORL, XYZ]);
    await klik('Usuń z listy');
    expect(opisy()).toEqual(['ORLEN', 'XYZ']);
    expect(paski()).toBe('Doszła 1 operacja.Pokaż');
  });

  it('rozliczone tam w trakcie „Pokaż" są po dostawieniu oznaczone', async () => {
    await otworz();
    await obok([BIE, ABC, ORL, XYZ]);
    let oddaj;
    api.getKontekstParowania.mockReturnValue(new Promise(ok => { oddaj = ok; }));
    await klik('Pokaż');
    await obok([BIE, ORL, XYZ]);
    await act(async () => oddaj(null));
    expect(wiersz('ABC').getByText('Rozliczono na innym urządzeniu')).toBeInTheDocument();
  });

  it('„Pokaż" w trakcie przebiegu AI go nie przerywa', async () => {
    ai.isAIEnabled.mockReturnValue(true);
    const przebiegi = [];
    ai.categorizeWithAI.mockImplementation((opisyAi) => new Promise(ok => przebiegi.push(() => ok(opisyAi.map(() => ({ kategoria: 'Transport', podkategoria: 'Paliwo' }))))));
    await otworz();
    await obok([BIE, ABC, ORL, XYZ]);
    await klik('Pokaż');
    expect(przebiegi).toHaveLength(2);
    await act(async () => przebiegi[0]());
    expect(wiersz('XYZ').getByLabelText('Kategoria')).toHaveValue('Transport');
    expect(screen.getByRole('button', { name: /^Zatwierdź \d/ })).toBeDisabled(); // drugi jeszcze trwa
    await act(async () => przebiegi[1]());
    expect(wiersz('ABC').getByLabelText('Kategoria')).toHaveValue('Transport');
    expect(screen.getByRole('button', { name: /^Zatwierdź \d/ })).toBeEnabled();
    expect(screen.getByText(/AI zaproponowało/)).toHaveTextContent('dla 2 operacji');
  });

  it('rozliczone tam, zanim ktoś je tu pokazał, znikają z paska', async () => {
    await otworz();
    await obok([BIE, ABC, ORL, XYZ]);
    await obok([BIE, ORL, XYZ]);
    expect(paski()).toBe('');
  });

  it('nieudane „Pokaż" mówi o tym i można ponowić', async () => {
    await otworz();
    await obok([BIE, ABC, ORL, XYZ]);
    api.getKontekstParowania.mockRejectedValueOnce(new Error('sieć'));
    await klik('Pokaż');
    expect(screen.getByRole('alert')).toHaveTextContent('Nie udało się wczytać nowych operacji');
    await klik('Pokaż');
    expect(opisy()).toContain('ABC');
  });

  it('AI dostaje tylko te, które doszły', async () => {
    ai.isAIEnabled.mockReturnValue(true);
    ai.categorizeWithAI.mockResolvedValue([]);
    await otworz();
    await waitFor(() => expect(ai.categorizeWithAI).toHaveBeenCalledTimes(1));
    ai.categorizeWithAI.mockResolvedValue([{ kategoria: 'Transport', podkategoria: 'Paliwo' }]);
    await obok([BIE, ABC, ORL, XYZ]);
    await klik('Pokaż');
    expect(ai.categorizeWithAI.mock.lastCall[0]).toEqual(['ABC']);
    await waitFor(() => expect(wiersz('ABC').getByLabelText('Kategoria')).toHaveValue('Transport'));
    expect(wiersz('XYZ').getByLabelText('Kategoria')).toHaveValue('Inne');
  });

  it('kolejka, której nie udało się wczytać, wczytuje się po zmianie', async () => {
    api.getKolejka.mockRejectedValueOnce(new Error('sieć'));
    render(<ToastProvider><Kolejka kategorie={kategorie} osoby={['Ala']} /></ToastProvider>);
    await screen.findByRole('alert');
    await obok(baza);
    expect(opisy()).toEqual(['BIEDRONKA', 'ORLEN', 'XYZ']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('spóźniona odpowiedź nie cofa nowszej ani nie przywraca rozliczonych stąd', async () => {
    await otworz();
    const odpowiedzi = [];
    api.getKolejka.mockImplementation(() => new Promise(ok => odpowiedzi.push(ok)));
    await obok(null);
    await obok(null);
    await act(async () => odpowiedzi[1]([ORL, XYZ]));
    await act(async () => odpowiedzi[0]([BIE, ORL, XYZ]));
    expect(paski()).toContain('1 operację rozliczono');

    await obok(null); // pobranie sprzed zatwierdzenia
    api.zatwierdzKolejke.mockResolvedValue({ zatwierdzone: 1, dolaczone: 0, pominiete: 0, polaczone: 0, wyniki: [{ status: 'dodana', dowod_id: 'orl' }] });
    await klik('Zatwierdź 1');
    await act(async () => odpowiedzi[2]([ORL, XYZ]));
    expect(paski()).not.toContain('Doszł');
    await act(async () => odpowiedzi[3]([XYZ]));
    expect(paski()).not.toContain('Doszł');
  });
});

describe('rozliczone z tego samego urządzenia (#254)', () => {
  it('zapis po limicie czasu dociera z opóźnieniem: bez „na innym urządzeniu"', async () => {
    api.zatwierdzKolejke.mockRejectedValue(limit());
    await otworz();
    await klik('Zatwierdź 2');
    expect(await screen.findByRole('alert')).toHaveTextContent('operacje nadal czekają');
    await obok([XYZ]);
    expect(wiersz('BIEDRONKA').getByText('Już rozliczono')).toBeInTheDocument();
    expect(paski()).toContain('2 operacje są już rozliczone.');
    expect(screen.queryByText(/na innym urządzeniu/)).not.toBeInTheDocument();
  });

  it.each([
    ['bez zmian między próbami', null, { ...BIE, typ: 'Wydatek', kwota: 10, kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe', osoba: 'Ala', komentarz: 'BIEDRONKA' }, false],
    ['poprawiona, zapisała się pierwsza wersja', 'Ola', { data: '2026-10-01', typ: 'Wydatek', kwota: 10, kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe', osoba: 'Ala', komentarz: 'BIEDRONKA' }, true],
    ['poprawiona, a w bazie jest już poprawiona', 'Ola', { data: '2026-10-01', typ: 'Wydatek', kwota: 10, kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe', osoba: 'Ola', komentarz: 'BIEDRONKA' }, false],
  ])('ponowienie %s', async (_, osoba, wBazie, inaczej) => {
    baza = [BIE];
    api.zatwierdzKolejke.mockRejectedValueOnce(limit());
    api.getTransakcja.mockResolvedValue(wBazie);
    await otworz();
    await klik('Zatwierdź 1');
    await screen.findByRole('alert');
    if (osoba) zmien('BIEDRONKA', 'Osoba', osoba);
    api.zatwierdzKolejke.mockResolvedValue({ zatwierdzone: 0, dolaczone: 0, pominiete: 1, polaczone: 0, wyniki: [{ status: 'pominieta', dowod_id: 'bie', transakcja_id: 't1' }] });
    baza = [];
    await klik('Zatwierdź 1');
    expect(await screen.findByText('1 operacja była już rozliczona — lista odświeżona')).toBeInTheDocument();
    expect(api.getTransakcja).toHaveBeenCalledTimes(osoba ? 1 : 0);
    expect(screen.queryAllByText(/zapisała się wcześniej, bez Twoich ostatnich poprawek/)).toHaveLength(inaczej ? 1 : 0);
  });

  it('ponowione wykluczenie też nie mówi o innym urządzeniu', async () => {
    api.ustawStatusKolejki.mockRejectedValueOnce(limit());
    await otworz();
    const wyklucz = () => act(async () => { fireEvent.click(wiersz('XYZ').getByRole('button', { name: /Wyklucz/ })); });
    await wyklucz();
    api.ustawStatusKolejki.mockResolvedValue(0);
    await wyklucz();
    expect(await screen.findByText('Operacja była już rozliczona — lista odświeżona')).toBeInTheDocument();
  });

  it('druga karta tej samej przeglądarki to nie inne urządzenie', async () => {
    const kanaly = [];
    vi.stubGlobal('BroadcastChannel', class {
      constructor() { kanaly.push(this); this.wyslane = []; }
      postMessage(m) { this.wyslane.push(m); }
      close() {}
    });
    await otworz();
    act(() => kanaly.at(-1).onmessage({ data: ['bie'] }));
    await obok([ORL, XYZ]);
    expect(wiersz('BIEDRONKA').getByText('Już rozliczono')).toBeInTheDocument();
    api.zatwierdzKolejke.mockRejectedValue(new Error('x'));
    await klik('Zatwierdź 1');
    expect(kanaly.at(-1).wyslane).toEqual([['orl']]);
  });
});
