import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// Wyścigi w kolejce (#203): odpowiedź serwera przychodzi, gdy lista jest już
// inna niż w chwili wysłania. Każda odpowiedź jest tu zwalniana ręcznie.

vi.mock('../../lib/supabase', async () =>
  (await import('../../test/mocks/supabase')).mockSupabase());
const ai = vi.hoisted(() => ({
  isAIEnabled: vi.fn(), categorizeWithAI: vi.fn(), saveCategoryRule: vi.fn(), saveCategoryRulesBatch: vi.fn(),
}));
vi.mock('../../services/categoryAI', () => ai);
const api = vi.hoisted(() => ({
  getKolejka: vi.fn(),
  getKontekstParowania: vi.fn(),
  zatwierdzKolejke: vi.fn(),
  ustawStatusKolejki: vi.fn(),
  getReguly: vi.fn(),
  addRegula: vi.fn(),
  deleteRegula: vi.fn(),
}));
vi.mock('../../services/api', () => api);

import Kolejka from '../kolejka/Kolejka';
import { ustawBiezacego } from '../../lib/wlasciciel';
import { ToastProvider } from '../../contexts/ToastContext';

const kategorie = {
  Wydatek: { Jedzenie: ['Zakupy domowe'], Transport: ['Paliwo'], Inne: ['Nieprzewidziane'] },
  Przychód: {},
};
const dowod = (id, dzien, opis, status = 'nowy') => ({
  id, zrodlo: 'millennium', data: `2026-10-${dzien}`, kwota_pelna: -10, opis, osoba: 'Ala',
  kontrahent: null, dokument: null, rachunek_hmac: null, status,
});

// Obietnica rozstrzygana z testu.
const odroczona = () => {
  let zwolnij, odrzuc;
  const obietnica = new Promise((ok, blad) => { zwolnij = ok; odrzuc = blad; });
  return {
    obietnica,
    zwolnij: (v) => act(async () => { zwolnij(v); }),
    odrzuc: (e) => act(async () => { odrzuc(e); }),
  };
};
const wynikZatwierdzenia = (...ids) => ({
  zatwierdzone: ids.length, dolaczone: 0, pominiete: 0, polaczone: 0,
  wyniki: ids.map(dowod_id => ({ status: 'dodana', dowod_id })),
});

let nowe, wykluczone;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  nowe = [dowod('bie', '01', 'BIEDRONKA'), dowod('orl', '02', 'ORLEN'), dowod('xyz', '03', 'XYZ')];
  wykluczone = [dowod('wyk', '04', 'WYKLUCZONY', 'wykluczony')];
  api.getReguly.mockResolvedValue([]);
  ai.isAIEnabled.mockReturnValue(false);
  ai.categorizeWithAI.mockResolvedValue([]);
  ai.saveCategoryRule.mockResolvedValue(true);
  ai.saveCategoryRulesBatch.mockResolvedValue();
  api.getKolejka.mockImplementation(async ({ status = 'nowy' } = {}) => (status === 'nowy' ? nowe : wykluczone));
  api.getKontekstParowania.mockResolvedValue(null);
});

const renderuj = (props = {}) => render(
  <ToastProvider><Kolejka kategorie={kategorie} osoby={['Ala', 'Ola']} {...props} /></ToastProvider>
);
const otworz = async (props) => {
  renderuj(props);
  await screen.findByDisplayValue('BIEDRONKA');
};
const wiersz = (opis) => within(screen.getByDisplayValue(opis).closest('tr'));
const pola = (opis) => [...screen.getByDisplayValue(opis).closest('tr').querySelectorAll('input, select, button')];
const zablokowany = (opis) => pola(opis).forEach(p => expect(p).toBeDisabled());
const odblokowany = (opis) => pola(opis).forEach(p => expect(p).toBeEnabled());
const zmien = (opis, pole, value) => fireEvent.change(wiersz(opis).getByLabelText(pole), { target: { value } });
const wyklucz = (opis) => fireEvent.click(wiersz(opis).getByRole('button', { name: /Wyklucz/ }));
const zakladka = (name) => fireEvent.click(screen.getByRole('tab', { name }));
const jest = (opis) => expect(screen.getAllByDisplayValue(opis)).toHaveLength(1);
const niema = (opis) => expect(screen.queryByDisplayValue(opis)).not.toBeInTheDocument();

const wypelnijRegule = (keyword) => {
  fireEvent.click(screen.getByRole('button', { name: '+ Dodaj regułę' }));
  const tekst = screen.getByPlaceholderText(/Biedronka, Allegro/);
  fireEvent.change(tekst, { target: { value: keyword } });
  const [, kategoria] = within(tekst.closest('.grid')).getAllByRole('combobox');
  fireEvent.change(kategoria, { target: { value: 'Jedzenie' } });
};
const dodajRegule = (keyword) => {
  wypelnijRegule(keyword);
  fireEvent.click(screen.getByRole('button', { name: 'Dodaj i zastosuj' }));
};
const regula = (keyword) => ({ regula: { id: 'r1', keyword, kategoria: 'Jedzenie', podkategoria: '', typ: 'Wydatek' } });

describe('zatwierdzanie w toku', () => {
  it('zapisywane wiersze są zablokowane i opisane, pozostałe da się edytować', async () => {
    const zapis = odroczona();
    api.zatwierdzKolejke.mockReturnValue(zapis.obietnica);
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    fireEvent.click(screen.getByText('Zatwierdź 2'));

    for (const opis of ['BIEDRONKA', 'ORLEN']) {
      zablokowany(opis);
      expect(wiersz(opis).getByText('Zatwierdzanie…')).toBeInTheDocument();
    }
    odblokowany('XYZ');
    zmien('XYZ', 'Osoba', 'Ola');

    nowe = [nowe[2]];
    await zapis.zwolnij(wynikZatwierdzenia('bie', 'orl'));
    niema('BIEDRONKA');
    expect(wiersz('XYZ').getByLabelText('Osoba')).toHaveValue('Ola');
    odblokowany('XYZ');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('po błędzie pola wracają do edycji z zachowanymi wartościami, a zapis można ponowić', async () => {
    const zapis = odroczona();
    api.zatwierdzKolejke.mockReturnValueOnce(zapis.obietnica);
    const onDirtyChange = vi.fn();
    await otworz({ onDirtyChange });
    zmien('BIEDRONKA', 'Osoba', 'Ola');
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    zablokowany('BIEDRONKA');
    await zapis.odrzuc(new Error('sieć'));

    expect(screen.getByRole('alert')).toHaveTextContent('sieć');
    odblokowany('BIEDRONKA');
    odblokowany('ORLEN');
    expect(screen.queryByText('Zatwierdzanie…')).not.toBeInTheDocument();
    expect(wiersz('BIEDRONKA').getByLabelText('Osoba')).toHaveValue('Ola');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    zmien('BIEDRONKA', 'Kategoria', 'Transport');
    api.zatwierdzKolejke.mockResolvedValue(wynikZatwierdzenia('bie', 'orl'));
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => niema('BIEDRONKA'));
    expect(api.zatwierdzKolejke.mock.lastCall[0][0].transakcja).toMatchObject({ osoba: 'Ola', kategoria: 'Transport' });
  });

  it('błąd po częściowym zapisie: zapisane wiersze znikają, reszta wraca do edycji', async () => {
    const onZmiana = vi.fn();
    await otworz({ onZmiana });
    api.zatwierdzKolejke.mockRejectedValue(new Error('sieć'));
    nowe = nowe.slice(1); // Biedronka zapisana, odpowiedź zginęła
    const odswiezenie = odroczona();
    api.getKolejka.mockReturnValue(odswiezenie.obietnica);
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(await screen.findByRole('alert')).toHaveTextContent('sieć');
    zablokowany('BIEDRONKA'); // jeszcze nie wiadomo, czy zapisana
    await odswiezenie.zwolnij(nowe);
    niema('BIEDRONKA');
    odblokowany('ORLEN');
    expect(screen.getByRole('alert')).toHaveTextContent('1 z 2');
    expect(onZmiana).toHaveBeenCalled();
  });

  it('błąd, choć zapisał się komplet: osobny komunikat', async () => {
    await otworz();
    api.zatwierdzKolejke.mockRejectedValue(new Error('sieć'));
    nowe = [nowe[2]];
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => niema('ORLEN'));
    expect(screen.getByRole('alert')).toHaveTextContent('wszystkie wysłane operacje są już rozliczone');
  });

  it('zatwierdzone wiersze znikają od razu, bez czekania na odświeżenie listy', async () => {
    api.zatwierdzKolejke.mockResolvedValue(wynikZatwierdzenia('bie', 'orl'));
    await otworz();
    const odswiezenie = odroczona();
    api.getKolejka.mockReturnValue(odswiezenie.obietnica);
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => niema('BIEDRONKA'));
    zmien('XYZ', 'Kategoria', 'Transport');
    expect(screen.getByText('Zatwierdź 1')).toBeEnabled();
    await odswiezenie.zwolnij([nowe[2]]);
    expect(wiersz('XYZ').getByLabelText('Kategoria')).toHaveValue('Transport');
  });
});

describe('możliwy duplikat', () => {
  it('wybór przy wierszu też jest zablokowany w trakcie zapisu', async () => {
    api.getKontekstParowania.mockResolvedValue({ zobowiazania: [], aliasy: [], bezDowodu: [
      { id: 't1', data: '2026-10-01', typ: 'Wydatek', kwota: 10, kategoria: 'Jedzenie', podkategoria: null, komentarz: 'zakupy' },
    ] });
    api.zatwierdzKolejke.mockReturnValue(odroczona().obietnica);
    await otworz();
    expect(screen.getAllByLabelText('Co zrobić z możliwym duplikatem')[0]).toBeEnabled();
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(wiersz('BIEDRONKA').getByLabelText('Co zrobić z możliwym duplikatem')).toBeDisabled();
  });
});

describe('reguła dodana przy wolnym zapisie', () => {
  it('nie przywraca zatwierdzonego wiersza i nie cofa edycji innego', async () => {
    const zapisReguly = odroczona();
    api.addRegula.mockReturnValue(zapisReguly.obietnica);
    api.zatwierdzKolejke.mockResolvedValue(wynikZatwierdzenia('bie', 'orl'));
    nowe.push(dowod('abc', '05', 'ABC'));
    await otworz();
    dodajRegule('xyz');

    fireEvent.click(screen.getByText('Zatwierdź 2'));
    nowe = nowe.slice(2);
    await waitFor(() => niema('BIEDRONKA'));
    zmien('ABC', 'Osoba', 'Ola');

    await zapisReguly.zwolnij(regula('xyz'));
    niema('BIEDRONKA');
    niema('ORLEN');
    expect(wiersz('ABC').getByLabelText('Osoba')).toHaveValue('Ola');
    expect(wiersz('XYZ').getByLabelText('Kategoria')).toHaveValue('Jedzenie');
    expect(screen.getByText(/Przypisano/)).toHaveTextContent('Przypisano 1 operacji');
  });

  it('nie zmienia wiersza, który jest właśnie zapisywany', async () => {
    const zapis = odroczona();
    api.zatwierdzKolejke.mockReturnValue(zapis.obietnica);
    api.addRegula.mockResolvedValue(regula('xyz'));
    await otworz();
    fireEvent.click(screen.getByRole('checkbox', { name: /XYZ/ }));
    fireEvent.click(screen.getByText('Zatwierdź 3')); // XYZ idzie jako Inne
    dodajRegule('xyz');
    expect(await screen.findByText(/Brak pasujących/)).toBeInTheDocument();
    expect(wiersz('XYZ').getByLabelText('Kategoria')).toHaveValue('Inne');
    await zapis.odrzuc(new Error('sieć'));
    odblokowany('XYZ');
  });

  it('formularz reguły jest zablokowany w trakcie zapisu, po błędzie zachowuje treść', async () => {
    const zapisReguly = odroczona();
    api.addRegula.mockReturnValue(zapisReguly.obietnica);
    await otworz();
    dodajRegule('xyz');
    const tekst = screen.getByPlaceholderText(/Biedronka, Allegro/);
    expect(tekst).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Dodawanie…' })).toBeDisabled();
    await zapisReguly.odrzuc(new Error('sieć'));
    expect(tekst).toBeEnabled();
    expect(tekst).toHaveValue('xyz');
    expect(screen.getByRole('button', { name: 'Dodaj i zastosuj' })).toBeEnabled();
  });
});

describe('wykluczanie w toku', () => {
  it('blokuje tylko swój wiersz i nie pozwala go równocześnie zatwierdzić', async () => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    api.zatwierdzKolejke.mockResolvedValue(wynikZatwierdzenia('orl'));
    await otworz();
    wyklucz('BIEDRONKA');
    zablokowany('BIEDRONKA');
    expect(wiersz('BIEDRONKA').getByText('Wykluczanie…')).toBeInTheDocument();
    odblokowany('ORLEN');
    fireEvent.click(screen.getByText('Zatwierdź 1'));
    expect(api.zatwierdzKolejke.mock.lastCall[0].map(p => p.dowod_id)).toEqual(['orl']);
    await zapis.zwolnij(1);
    niema('BIEDRONKA');
  });

  it('po błędzie wiersz wraca do edycji', async () => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    await otworz();
    zmien('XYZ', 'Osoba', 'Ola');
    wyklucz('XYZ');
    await zapis.odrzuc(new Error('sieć'));
    expect(screen.getByRole('alert')).toHaveTextContent('Nie udało się wykluczyć');
    odblokowany('XYZ');
    expect(wiersz('XYZ').getByLabelText('Osoba')).toHaveValue('Ola');
  });

  it('zapisane, ale odpowiedź zginęła: liczy się jako wykluczone', async () => {
    api.ustawStatusKolejki.mockRejectedValue(new Error('sieć'));
    const onZmiana = vi.fn();
    await otworz({ onZmiana });
    nowe = nowe.slice(0, 2);
    wyklucz('XYZ');
    await waitFor(() => expect(onZmiana).toHaveBeenCalled());
    niema('XYZ');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('zakończone po przejściu na „Wykluczone" odświeża tę zakładkę', async () => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    await otworz();
    wyklucz('XYZ');
    zakladka('Wykluczone');
    await screen.findByText('WYKLUCZONY');
    wykluczone = [...wykluczone, nowe[2]];
    nowe = nowe.slice(0, 2);
    await zapis.zwolnij(1);
    expect(await screen.findByText('XYZ')).toBeInTheDocument();
    expect(screen.queryByText('Ładowanie…')).not.toBeInTheDocument();
  });
});

describe('przywracanie w toku', () => {
  const przywroc = async () => {
    zakladka('Wykluczone');
    fireEvent.click(await screen.findByRole('button', { name: /Przywróć/ }));
  };

  it('blokuje swój przycisk; po błędzie wraca', async () => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    await otworz();
    await przywroc();
    const przycisk = screen.getByRole('button', { name: /Przywróć/ });
    expect(przycisk).toBeDisabled();
    expect(przycisk).toHaveTextContent('Przywracanie…');
    await zapis.odrzuc(new Error('sieć'));
    expect(przycisk).toBeEnabled();
    expect(przycisk).toHaveTextContent('Przywróć');
  });

  it('odświeżenie listy rozpoczęte wcześniej nie usuwa przywróconego wiersza', async () => {
    api.zatwierdzKolejke.mockResolvedValue(wynikZatwierdzenia('bie', 'orl'));
    api.ustawStatusKolejki.mockResolvedValue(1);
    await otworz();
    const odswiezenie = odroczona();
    api.getKolejka.mockImplementation(({ status = 'nowy' } = {}) =>
      (status === 'nowy' ? odswiezenie.obietnica : Promise.resolve(wykluczone)));
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await przywroc();
    await waitFor(() => expect(api.ustawStatusKolejki).toHaveBeenCalledWith(['wyk'], 'nowy'));
    await odswiezenie.zwolnij([nowe[2]]); // stan bazy sprzed przywrócenia
    zakladka('Do rozliczenia');
    jest('WYKLUCZONY');
    jest('XYZ');
    niema('BIEDRONKA');
  });

  it('wykluczony i od razu przywrócony wiersz zostaje na liście', async () => {
    api.ustawStatusKolejki.mockResolvedValue(1);
    await otworz();
    const odswiezenie = odroczona();
    api.getKolejka.mockImplementation(({ status = 'nowy' } = {}) =>
      (status === 'nowy' ? odswiezenie.obietnica : Promise.resolve([{ ...nowe[2], status: 'wykluczony' }])));
    wyklucz('XYZ');
    await waitFor(() => expect(api.getKolejka).toHaveBeenCalledTimes(2));
    await przywroc();
    await waitFor(() => expect(api.ustawStatusKolejki).toHaveBeenCalledWith(['xyz'], 'nowy'));
    await odswiezenie.zwolnij(nowe.slice(0, 2));
    zakladka('Do rozliczenia');
    jest('XYZ');
  });

  it.each([
    ['sprzed przywrócenia', () => nowe],
    ['po przywróceniu', () => [...nowe, { ...wykluczone[0], status: 'nowy' }]],
  ])('pierwsze wczytanie kolejki ze stanem %s: wiersz jest raz', async (_, stan) => {
    const wczytanie = odroczona();
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    api.getKolejka.mockImplementation(({ status = 'nowy' } = {}) =>
      (status === 'nowy' ? wczytanie.obietnica : Promise.resolve(wykluczone)));
    renderuj();
    await przywroc();
    await zapis.zwolnij(1);
    await wczytanie.zwolnij(stan());
    zakladka('Do rozliczenia');
    jest('WYKLUCZONY');
    jest('BIEDRONKA');
  });

  it('wczytanie, które już widzi przywrócony wiersz, wyprzedza odpowiedź: bez duplikatu', async () => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    const wczytanie = odroczona();
    api.getKolejka.mockImplementation(({ status = 'nowy' } = {}) =>
      (status === 'nowy' ? wczytanie.obietnica : Promise.resolve(wykluczone)));
    renderuj();
    await przywroc();
    await wczytanie.zwolnij([...nowe, { ...wykluczone[0], status: 'nowy' }]);
    await zapis.zwolnij(1);
    zakladka('Do rozliczenia');
    jest('WYKLUCZONY');
  });

  it('korzysta z reguły dodanej, zanim przyszła odpowiedź', async () => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    api.addRegula.mockResolvedValue(regula('wykluczony'));
    await otworz();
    await przywroc();
    zakladka('Do rozliczenia');
    dodajRegule('wykluczony');
    await screen.findByText(/Reguła dodana/);
    await zapis.zwolnij(1);
    expect(wiersz('WYKLUCZONY').getByLabelText('Kategoria')).toHaveValue('Jedzenie');
  });

  it('spóźniona lista wykluczonych nie pokazuje znów przywróconego wiersza', async () => {
    api.ustawStatusKolejki.mockResolvedValue(1);
    await otworz();
    zakladka('Wykluczone');
    await screen.findByText('WYKLUCZONY');
    zakladka('Do rozliczenia');
    const spozniona = odroczona();
    api.getKolejka.mockReturnValueOnce(spozniona.obietnica);
    const przedPrzywroceniem = wykluczone;
    await przywroc(); // na liście z poprzedniego wczytania
    wykluczone = [];
    await spozniona.zwolnij(przedPrzywroceniem);
    await waitFor(() => expect(screen.queryByText('WYKLUCZONY')).not.toBeInTheDocument());
    expect(screen.getByText('Brak wykluczonych operacji.')).toBeInTheDocument();
  });
});

describe('konto zmienia się w trakcie zapisu (#200)', () => {
  beforeEach(() => {
    ustawBiezacego('A');
    ai.isAIEnabled.mockReturnValue(true);
  });
  afterEach(() => ustawBiezacego(undefined));

  it('reguły AI z zatwierdzenia mają autora z chwili kliknięcia', async () => {
    const zapis = odroczona();
    api.zatwierdzKolejke.mockReturnValue(zapis.obietnica);
    await otworz();
    await waitFor(() => expect(screen.getByText('Zatwierdź 2')).toBeEnabled());
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    ustawBiezacego('B');
    await zapis.zwolnij(wynikZatwierdzenia('bie', 'orl'));
    expect(api.zatwierdzKolejke.mock.lastCall[1]).toBe('A');
    ai.saveCategoryRulesBatch.mock.calls.forEach(args => expect(args[1]).toBe('A'));
    expect(ai.saveCategoryRulesBatch).toHaveBeenCalled();
  });

  it('nowa reguła też', async () => {
    const zapis = odroczona();
    api.addRegula.mockReturnValue(zapis.obietnica);
    await otworz();
    dodajRegule('xyz');
    ustawBiezacego('B');
    await zapis.zwolnij(regula('xyz'));
    ai.saveCategoryRule.mock.calls.forEach(args => expect(args[4]).toBe('A'));
    expect(ai.saveCategoryRule).toHaveBeenCalled();
  });
});
