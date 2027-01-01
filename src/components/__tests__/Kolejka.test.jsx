import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Widok „Do rozliczenia" (#132).

vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase());
vi.mock('../../services/categoryAI', () => ({
  isAIEnabled: vi.fn(() => false),
  categorizeWithAI: vi.fn(),
  saveCategoryRule: vi.fn(),
  saveCategoryRulesBatch: vi.fn(),
}));
const api = vi.hoisted(() => ({
  getKolejka: vi.fn(),
  getKontekstParowania: vi.fn(),
  zatwierdzKolejke: vi.fn(),
  ustawStatusKolejki: vi.fn(),
  getReguly: vi.fn(),
  addRegula: vi.fn(),
  deleteRegula: vi.fn(),
  getWykluczoneSposrod: vi.fn(async () => new Set()),
}));
vi.mock('../../services/api', () => api);

import * as categoryAI from '../../services/categoryAI';
import { oglosZmiany } from '../../lib/zmianyDanych';
import Kolejka from '../kolejka/Kolejka';
import { nalozRegule } from '../../lib/csvImport/rozliczenie';
import { ToastProvider } from '../../contexts/ToastContext';
import { saNiezapisane, wolnoPrzeladowac } from '../../lib/niezapisane';

const kategorie = {
  Wydatek: { Jedzenie: ['Zakupy domowe'], Rachunki: ['Telefon'], Inne: ['Nieprzewidziane'] },
  Przychód: {},
};

const D = {
  biedronka: { id: 'd-bie', zrodlo: 'millennium', data: '2026-10-01', kwota_pelna: -45.1, opis: 'BIEDRONKA 123', osoba: 'Paweł', kontrahent: null, dokument: null, rachunek_hmac: null, status: 'nowy' },
  play: { id: 'd-play', zrodlo: 'millennium', data: '2026-10-04', kwota_pelna: -119.98, opis: 'PRZELEW F/60345080/09/26', osoba: 'Paweł', kontrahent: null, dokument: null, rachunek_hmac: null, status: 'nowy' },
  xyz: { id: 'd-xyz', zrodlo: 'millennium', data: '2026-10-05', kwota_pelna: -9.99, opis: '<img src=x onerror=alert(1)> XYZ', osoba: 'Paweł', kontrahent: null, dokument: null, rachunek_hmac: null, status: 'nowy' },
};
const play = {
  id: 'z-play', kontrahent: 'play', dokument: 'F/60345080/09/26', kwota_pelna: 119.98,
  termin: '2026-10-05', kategoria: 'Rachunki', podkategoria: 'Telefon', udzial: '1/2', status: 'otwarte',
};

let wBazie;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  wBazie = [D.biedronka, D.play, D.xyz];
  api.getReguly.mockResolvedValue([]);
  api.getKolejka.mockImplementation(async ({ status = 'nowy' } = {}) =>
    (status === 'nowy' ? wBazie : [{ ...D.xyz, id: 'd-wyk', status: 'wykluczony', opis: 'PRZELEW WŁASNY' }]));
  api.getKontekstParowania.mockResolvedValue({ zobowiazania: [play], aliasy: [], bezDowodu: [] });
  api.ustawStatusKolejki.mockResolvedValue(1);
});

async function otworz(props = {}) {
  const utils = render(
    <ToastProvider>
      <Kolejka kategorie={kategorie} osoby={['Paweł', 'Teresa']} {...props} />
    </ToastProvider>
  );
  await screen.findByRole('tab', { name: /Wszystkie/ });
  return utils;
}

const wiersz = (tekst) => screen.getByDisplayValue(tekst).closest('tr');

describe('Kolejka — lista i propozycje', () => {
  it('ładuje tylko operacje w statusie nowy i liczy propozycje', async () => {
    await otworz();
    expect(api.getKolejka).toHaveBeenCalledWith();
    expect(api.getKontekstParowania).toHaveBeenCalledWith('2026-09-29', '2026-10-07', { hmacAliasow: true });

    // słownik: Biedronka → Jedzenie
    expect(within(wiersz('BIEDRONKA 123')).getByLabelText('Kategoria')).toHaveValue('Jedzenie');
    // zobowiązanie: kategoria + udział
    const rPlay = wiersz(/F\/60345080\/09\/26 \[udział 1\/2/);
    expect(within(rPlay).getByLabelText('Kategoria')).toHaveValue('Rachunki');
    expect(within(rPlay).getByText('-59,99 zł')).toBeInTheDocument();
    expect(within(rPlay).getByLabelText('Udział gospodarstwa')).toHaveValue('1/2');
    // bez dopasowania — niezaznaczony
    expect(screen.getByRole('checkbox', { name: /XYZ/ })).not.toBeChecked();
    expect(screen.getByText('Zatwierdź 2')).toBeInTheDocument();
  });

  it('opis z banku renderowany jako tekst, nie HTML', async () => {
    const { container } = await otworz();
    expect(screen.getByDisplayValue('<img src=x onerror=alert(1)> XYZ')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('Kolejka — zatwierdzanie', () => {
  it('wysyła poprawny payload (udział, kwota_pelna, zobowiazanie_id) i odświeża dane', async () => {
    const onZmiana = vi.fn();
    api.zatwierdzKolejke.mockImplementation(async (p) => {
      wBazie = [D.xyz];
      return { zatwierdzone: p.length, dolaczone: 0, pominiete: 0, polaczone: 1, wyniki: p.map(x => ({ status: 'dodana', dowod_id: x.dowod_id })) };
    });
    await otworz({ onZmiana });
    // osoba z dowodu, zmiana na inną z listy
    fireEvent.change(within(wiersz('BIEDRONKA 123')).getByLabelText('Osoba'), { target: { value: 'Teresa' } });
    fireEvent.click(screen.getByText('Zatwierdź 2'));

    await waitFor(() => expect(api.zatwierdzKolejke).toHaveBeenCalled());
    const [pozycje] = api.zatwierdzKolejke.mock.calls[0];
    expect(pozycje).toEqual([
      {
        dowod_id: 'd-bie', zobowiazanie_id: null, transakcja_id: null,
        transakcja: { data: '2026-10-01', typ: 'Wydatek', kwota: 45.1, kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe', osoba: 'Teresa', komentarz: 'BIEDRONKA 123', kwota_pelna: null, udzial: null },
      },
      {
        dowod_id: 'd-play', zobowiazanie_id: 'z-play', transakcja_id: null,
        transakcja: { data: '2026-10-04', typ: 'Wydatek', kwota: 59.99, kategoria: 'Rachunki', podkategoria: 'Telefon', osoba: 'Paweł', komentarz: 'PRZELEW F/60345080/09/26 [udział 1/2 z 119,98 zł]', kwota_pelna: 119.98, udzial: '1/2' },
      },
    ]);
    expect(await screen.findByText('Zatwierdzono 2 operacje')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByDisplayValue('BIEDRONKA 123')).not.toBeInTheDocument());
    expect(screen.getByDisplayValue(/XYZ/)).toBeInTheDocument();
    expect(onZmiana).toHaveBeenCalled();
  });

  it('pominieta (zatwierdzone na innym urządzeniu) — toast, bez błędu, lista odświeżona', async () => {
    api.zatwierdzKolejke.mockImplementation(async () => {
      wBazie = [D.xyz];
      return {
        zatwierdzone: 1, dolaczone: 0, pominiete: 1, polaczone: 0,
        wyniki: [{ status: 'dodana', dowod_id: 'd-bie' }, { status: 'pominieta', dowod_id: 'd-play' }],
      };
    });
    await otworz();
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(await screen.findByText(/1 operacja była już rozliczona na innym urządzeniu/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByDisplayValue(/F\/60345080/)).not.toBeInTheDocument());
    expect(api.getKolejka).toHaveBeenCalledTimes(2);
  });

  it('zgłasza niezatwierdzone zmiany do rodzica', async () => {
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(within(wiersz(/XYZ/)).getByLabelText('Kategoria'), { target: { value: 'Jedzenie' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    // wybór kategorii zaznacza wiersz do zatwierdzenia
    expect(screen.getByRole('checkbox', { name: /XYZ/ })).toBeChecked();
    expect(localStorage.length).toBe(0);
  });
});

describe('Kolejka — wydatek z faktury czeka na bank (#300)', () => {
  const wydatek = { id: 't-play', data: '2026-10-20', typ: 'Wydatek', kwota: 59.99, kategoria: 'Rachunki', komentarz: 'Faktura play' };
  const czeka = { ...play, transakcja_id: 't-play', czeka_na_bank: true, wydatek };
  const wyslane = async () => {
    await waitFor(() => expect(api.zatwierdzKolejke).toHaveBeenCalled());
    return api.zatwierdzKolejke.mock.calls[0][0].find(p => p.dowod_id === 'd-play');
  };
  const ustaw = (zobowiazania, opis = D.play.opis) => {
    wBazie = [{ ...D.play, opis }];
    api.getKontekstParowania.mockResolvedValue({ zobowiazania, aliasy: [], bezDowodu: [] });
    api.zatwierdzKolejke.mockResolvedValue({ zatwierdzone: 0, dolaczone: 1, pominiete: 0, polaczone: 1, wyniki: [{ status: 'dolaczona', dowod_id: 'd-play' }] });
  };
  const duplikat = () => screen.getByLabelText('Co zrobić z możliwym duplikatem');

  it('pewna para: dołącza się do wydatku, zamiast tworzyć drugi, także bez kategorii w słowniku', async () => {
    ustaw([{ ...czeka, kategoria: 'Mieszkanie', podkategoria: 'Gaz' }]);
    await otworz();
    expect(screen.getByText(/Wydatek z tej faktury już jest \(59,99 zł\).*datę z 2026-10-20/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Zatwierdź 1'));
    expect(await wyslane()).toEqual({ dowod_id: 'd-play', zobowiazanie_id: 'z-play', transakcja: null, transakcja_id: 't-play' });
  });

  it('niepewna para: wiersz nie jest zaznaczony, dopóki ktoś nie wybierze, co z nim zrobić', async () => {
    ustaw([czeka], 'PRZELEW LIDL');
    await otworz();
    expect(screen.getByText('Zatwierdź 0')).toBeDisabled();
    // Sama kategoria to za mało: powstałby drugi wydatek.
    fireEvent.change(screen.getByLabelText('Kategoria'), { target: { value: 'Rachunki' } });
    expect(screen.getByText('Zatwierdź 0')).toBeDisabled();
    fireEvent.change(duplikat(), { target: { value: 'nowa' } });
    fireEvent.change(screen.getByLabelText('Kategoria'), { target: { value: 'Jedzenie' } });
    expect(screen.getByText('Zatwierdź 1')).toBeEnabled();
    fireEvent.change(duplikat(), { target: { value: 'dolacz' } });
    fireEvent.click(screen.getByText('Zatwierdź 1'));
    expect(await wyslane()).toMatchObject({ transakcja: null, transakcja_id: 't-play' });
  });

  it('pewna para i podobny wpis obok: lista mówi prawdę, a wybór „nowa” nie dołącza do faktury', async () => {
    ustaw([czeka]);
    api.getKontekstParowania.mockResolvedValue({ zobowiazania: [czeka], aliasy: [], bezDowodu: [{ id: 't-inny', data: '2026-10-04', typ: 'Wydatek', kwota: 59.99, kategoria: 'Rachunki' }] });
    await otworz();
    expect(duplikat()).toHaveValue('faktura');
    fireEvent.change(duplikat(), { target: { value: 'nowa' } });
    expect(screen.queryByText(/Wydatek z tej faktury już jest/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Zatwierdź 1'));
    expect(await wyslane()).toMatchObject({ zobowiazanie_id: null, transakcja_id: null, transakcja: { typ: 'Wydatek' } });
  });

  it('faktura dodana na innym urządzeniu: otwarta lista dołącza się do niej, a poprawki zostają', async () => {
    ustaw([]);
    await otworz();
    fireEvent.change(screen.getByLabelText('Kategoria'), { target: { value: 'Jedzenie' } });
    fireEvent.change(screen.getByLabelText('Udział gospodarstwa'), { target: { value: '1/2' } });
    expect(screen.getByText('Zatwierdź 1')).toBeEnabled();
    api.getKontekstParowania.mockResolvedValue({ zobowiazania: [czeka], aliasy: [], bezDowodu: [] });
    act(() => oglosZmiany(['zobowiazania']));
    expect(await screen.findByText(/Wydatek z tej faktury już jest/)).toBeInTheDocument();
    expect(screen.getByLabelText('Kategoria')).toHaveValue('Jedzenie');
    fireEvent.click(screen.getByText('Zatwierdź 1'));
    expect(await wyslane()).toMatchObject({ transakcja: null, transakcja_id: 't-play' });
  });

  it('reguła nie zaznacza wiersza, który wymaga wyboru', async () => {
    ustaw([czeka], 'PRZELEW SKLEPIK');
    api.addRegula.mockResolvedValue({ success: true, id: 'r1' });
    await otworz();
    expect(nalozRegule({ keyword: 'sklepik', typ: 'Wydatek', kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe' },
      [{ dowodId: 'd', typ: 'Wydatek', opis: 'SKLEPIK', kategoria: 'Inne', podkategoria: 'Nieprzewidziane', _dedup: { wybrana: false, wymagaWyboru: true, akcja: 'nowa' } }])[0])
      .toMatchObject({ kategoria: 'Jedzenie', _dedup: { wybrana: false } });
  });

  it('AI też go nie zaznacza', async () => {
    ustaw([czeka], 'PRZELEW');
    categoryAI.isAIEnabled.mockReturnValue(true);
    categoryAI.categorizeWithAI.mockResolvedValue([{ kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe' }]);
    await otworz();
    await waitFor(() => expect(screen.getByLabelText('Kategoria')).toHaveValue('Jedzenie'));
    expect(screen.getByText('Zatwierdź 0')).toBeDisabled();
    categoryAI.isAIEnabled.mockReturnValue(false);
  });

  it('dwie faktury o tej samej kwocie: wybiera użytkownik', async () => {
    ustaw([czeka, { ...czeka, id: 'z-2', dokument: 'INNY/123', transakcja_id: 't-2', wydatek: { ...wydatek, id: 't-2', data: '2026-10-21' } }], 'PRZELEW');
    await otworz();
    expect(screen.getByText('Możliwe duplikaty: 2, wybierz właściwy')).toBeInTheDocument();
    fireEvent.change(duplikat(), { target: { value: 'dolacz:t-2' } });
    expect(duplikat()).toHaveValue('dolacz:t-2');
    fireEvent.click(screen.getByText('Zatwierdź 1'));
    expect(await wyslane()).toMatchObject({ transakcja: null, transakcja_id: 't-2' });
  });
});

describe('Kolejka — ostrzeżenie o niezatwierdzonych zmianach', () => {
  const zmienOsobe = (tekst) =>
    fireEvent.change(within(wiersz(tekst)).getByLabelText('Osoba'), { target: { value: 'Teresa' } });
  // Atrapa bazy: zatwierdzone wiersze znikają z kolejki.
  const zatwierdzaj = () => api.zatwierdzKolejke.mockImplementation(async (p) => {
    const ids = p.map(x => x.dowod_id);
    wBazie = wBazie.filter(d => !ids.includes(d.id));
    return { zatwierdzone: p.length, dolaczone: 0, pominiete: 0, polaczone: 0, wyniki: ids.map(dowod_id => ({ status: 'dodana', dowod_id })) };
  });
  const ostrzega = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('wybrany miesiąc wstrzymuje tylko samo przejście na nową wersję (#263)', async () => {
    await otworz();
    expect(wolnoPrzeladowac()).toBe(true);
    fireEvent.change(screen.getByLabelText('Miesiąc'), { target: { value: '2026-10' } });
    expect(wolnoPrzeladowac()).toBe(false);
    expect(saNiezapisane()).toBe(false);
    expect(ostrzega()).toBe(false);
  });

  it('zatwierdzenie jedynego zmienionego wiersza zdejmuje ostrzeżenie', async () => {
    zatwierdzaj();
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmienOsobe('BIEDRONKA 123');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(ostrzega()).toBe(true);
    expect(saNiezapisane()).toBe(true);
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => expect(screen.queryByDisplayValue('BIEDRONKA 123')).not.toBeInTheDocument());
    expect(screen.getByDisplayValue(/XYZ/)).toBeInTheDocument();
    // Efekt zgłaszający zmianę przychodzi chwilę po zniknięciu wiersza.
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(ostrzega()).toBe(false);
    expect(saNiezapisane()).toBe(false);
  });

  it('inny zmieniony wiersz został — ostrzeżenie dalej działa', async () => {
    zatwierdzaj();
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmienOsobe('BIEDRONKA 123');
    zmienOsobe(/XYZ/); // bez kategorii — niezaznaczony, nie idzie do zatwierdzenia
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => expect(screen.queryByDisplayValue('BIEDRONKA 123')).not.toBeInTheDocument());
    expect(within(wiersz(/XYZ/)).getByLabelText('Osoba')).toHaveValue('Teresa');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(ostrzega()).toBe(true);
  });

  it('kolejność edycji nie ma znaczenia: wcześniej zmieniony wiersz też jest pamiętany', async () => {
    zatwierdzaj();
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmienOsobe(/XYZ/);
    zmienOsobe('BIEDRONKA 123'); // ostatnia zmiana — i to ona idzie do zatwierdzenia
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => expect(screen.queryByDisplayValue('BIEDRONKA 123')).not.toBeInTheDocument());
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(ostrzega()).toBe(true);
  });

  it('zatwierdzony wiersz, który baza nadal zwraca jako nowy, znika i przestaje się liczyć', async () => {
    api.zatwierdzKolejke.mockImplementation(async (p) => ({
      zatwierdzone: p.length, dolaczone: 0, pominiete: 0, polaczone: 0, wyniki: p.map(x => ({ status: 'dodana', dowod_id: x.dowod_id })),
    })); // wBazie bez zmian
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmienOsobe('BIEDRONKA 123');
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => expect(api.getKolejka).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(screen.queryByDisplayValue('BIEDRONKA 123')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue(/XYZ/)).toBeInTheDocument();
  });

  it('nieudane zatwierdzenie zostawia ostrzeżenie', async () => {
    api.zatwierdzKolejke.mockRejectedValue(new Error('sieć'));
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmienOsobe('BIEDRONKA 123');
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nie udało się zatwierdzić');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('zmieniony wiersz wykluczony albo rozliczony na innym urządzeniu przestaje się liczyć', async () => {
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmienOsobe('BIEDRONKA 123');
    zmienOsobe(/XYZ/);
    wBazie = [D.play]; // Biedronkę rozliczono gdzie indziej
    fireEvent.click(screen.getByRole('button', { name: 'Wyklucz operację z 2026-10-05' }));
    await waitFor(() => expect(screen.queryByDisplayValue(/XYZ/)).not.toBeInTheDocument());
    expect(await screen.findByText('Rozliczono na innym urządzeniu')).toBeInTheDocument();
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });

  const dodajRegule = (fraza) => {
    api.addRegula.mockResolvedValue({ regula: { id: 'r1', keyword: fraza, kategoria: 'Jedzenie', podkategoria: '', typ: 'Wydatek' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
    const tekst = screen.getByPlaceholderText(/Biedronka, Allegro/);
    fireEvent.change(tekst, { target: { value: fraza } });
    const [, kategoria] = within(tekst.closest('.grid')).getAllByRole('combobox');
    fireEvent.change(kategoria, { target: { value: 'Jedzenie' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj i zastosuj' }));
  };

  it('nowa reguła oznacza tylko wiersze, które zmieniła', async () => {
    zatwierdzaj();
    wBazie = [...wBazie, { ...D.xyz, id: 'd-abc', opis: 'ABC' }]; // bez kategorii, reguła go nie dotyczy
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    dodajRegule('xyz');
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    fireEvent.click(screen.getByText('Zatwierdź 3'));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(screen.getByDisplayValue('ABC')).toBeInTheDocument();
  });

  it('reguła bez trafień nie włącza ostrzeżenia', async () => {
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    dodajRegule('nieistnieje');
    expect(await screen.findByText(/Brak pasujących/)).toBeInTheDocument();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});

describe('Kolejka — wykluczanie i przywracanie', () => {
  it('wyklucz zmienia status i odświeża licznik', async () => {
    const onZmiana = vi.fn();
    await otworz({ onZmiana });
    wBazie = [D.biedronka, D.play];
    fireEvent.click(screen.getByRole('button', { name: 'Wyklucz operację z 2026-10-05' }));
    await waitFor(() => expect(api.ustawStatusKolejki).toHaveBeenCalledWith(['d-xyz'], 'wykluczony'));
    await waitFor(() => expect(screen.queryByDisplayValue(/XYZ/)).not.toBeInTheDocument());
    expect(onZmiana).toHaveBeenCalled();
  });

  it('zakładka Wykluczone → Przywróć wraca operację do kolejki', async () => {
    const onZmiana = vi.fn();
    await otworz({ onZmiana });
    fireEvent.click(screen.getByRole('tab', { name: 'Wykluczone' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Przywróć operację z 2026-10-05' }));
    await waitFor(() => expect(api.ustawStatusKolejki).toHaveBeenCalledWith(['d-wyk'], 'nowy'));
    expect(api.getKolejka).toHaveBeenCalledWith({ status: 'wykluczony' });
    expect(onZmiana).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Do rozliczenia' }));
    expect(await screen.findByDisplayValue('PRZELEW WŁASNY')).toBeInTheDocument();
  });
});

describe('bezpieczeństwo UI', () => {
  it('w src/ nie ma dangerouslySetInnerHTML', () => {
    const src = join(process.cwd(), 'src');
    const pliki = [];
    const przejdz = (dir) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== '__tests__') przejdz(p); }
        else if (/\.(jsx?|tsx?)$/.test(n)) pliki.push(p);
      }
    };
    przejdz(src);
    const zle = pliki.filter(p => readFileSync(p, 'utf8').includes('dangerouslySetInnerHTML'));
    expect(zle).toEqual([]);
  });
});
