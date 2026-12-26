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
  getWykluczoneSposrod: vi.fn(async () => new Set()),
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
  api.getWykluczoneSposrod.mockResolvedValue(new Set());
});

const widok = (props) => (
  <ToastProvider><Kolejka kategorie={kategorie} osoby={['Ala', 'Ola']} {...props} /></ToastProvider>
);
const renderuj = (props = {}) => render(widok(props));
const otworz = async (props) => {
  const { rerender } = renderuj(props);
  await screen.findByDisplayValue('BIEDRONKA');
  return (noweProps) => rerender(widok(noweProps));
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

    expect(screen.getByRole('alert')).toHaveTextContent('Nie udało się zatwierdzić');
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
    expect(await screen.findByRole('alert')).toHaveTextContent('Nie udało się zatwierdzić');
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

describe('powrót po zalogowaniu (#214)', () => {
  // Zapis kończy się błędem, sesja znika, a po zalogowaniu baza ma stan `wBazie`.
  const przerwanyZapis = async (blad, wBazie) => {
    api.zatwierdzKolejke.mockRejectedValue(blad);
    const zmienProps = await otworz();
    zmien('XYZ', 'Osoba', 'Ola');
    api.getKolejka.mockRejectedValue(new Error('Użytkownik nie zalogowany'));
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await screen.findByRole('alert');
    zmienProps({ bezSesji: true });
    api.getKolejka.mockImplementation(wBazie);
    await act(async () => { zmienProps({ bezSesji: false }); });
    expect(wiersz('XYZ').getByLabelText('Osoba')).toHaveValue('Ola');
  };

  it('część wysłanych operacji została: mówi ile, bez technicznego błędu', async () => {
    await przerwanyZapis(new Error('JWT expired'), async () => nowe.slice(1));
    niema('BIEDRONKA');
    expect(screen.getByRole('alert')).toHaveTextContent('Ostatni zapis się nie powiódł. Do zatwierdzenia została 1 operacja.');
  });

  it('zapis się udał, a zginęła tylko odpowiedź: bez komunikatu', async () => {
    await przerwanyZapis(new TypeError('Failed to fetch'), async () => [nowe[2]]);
    niema('BIEDRONKA');
    niema('ORLEN');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('nie udało się sprawdzić: mówi to wprost', async () => {
    await przerwanyZapis(new Error('JWT expired'), async () => { throw new Error('sieć'); });
    expect(screen.getByRole('alert')).toHaveTextContent('nie udało się sprawdzić, co zapisano');
  });

  it.each([
    [{ message: 'internal error', code: 'XX000' }, 'Nie udało się zatwierdzić operacji. Spróbuj ponownie.'],
    [{ message: 'violates foreign key', code: '23503' }, 'Wybierz „Dodaj jako nową”'],
  ])('błąd serwera %o nie pokazuje surowego tekstu', async (blad, tekst) => {
    api.zatwierdzKolejke.mockRejectedValue(blad);
    await otworz();
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(await screen.findByRole('alert')).toHaveTextContent(tekst);
    expect(screen.getByRole('alert')).not.toHaveTextContent(blad.message);
  });

  it('zerwane połączenie przy zatwierdzaniu ma polski komunikat', async () => {
    api.zatwierdzKolejke.mockRejectedValue(new TypeError('Failed to fetch'));
    await otworz();
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nie udało się połączyć z serwerem');
  });
});

describe('serwer nie odpowiada na czas (#226)', () => {
  const limit = () => Object.assign(new Error('Serwer nie odpowiedział na czas'), { code: 'LIMIT_CZASU' });
  const zatwierdz = async (kolejka) => {
    api.zatwierdzKolejke.mockRejectedValue(limit());
    await otworz();
    const odswiezenie = odroczona();
    api.getKolejka.mockReturnValue(odswiezenie.obietnica);
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sprawdzamy, co się zapisało');
    zablokowany('BIEDRONKA');
    await kolejka(odswiezenie);
    return screen.getByRole('alert');
  };

  it('odświeżenie też milczy: wiersze wracają, komunikat mówi, że ponowienie jest bezpieczne', async () => {
    const komunikat = await zatwierdz(o => o.odrzuc(limit()));
    expect(komunikat).toHaveTextContent('nie wiadomo, czy operacje się zapisały. Zatwierdź je ponownie za chwilę, nic nie zapisze się dwa razy');
    odblokowany('BIEDRONKA');
    expect(screen.getByText('Zatwierdź 2')).toBeEnabled();
  });

  it('nic się nie zapisało: mówi, że operacje nadal czekają', async () => {
    expect(await zatwierdz(o => o.zwolnij(nowe))).toHaveTextContent('operacje nadal czekają');
    odblokowany('BIEDRONKA');
  });

  it('zapisało się mimo limitu: wiersze znikają', async () => {
    expect(await zatwierdz(o => o.zwolnij([nowe[2]]))).toHaveTextContent('wszystkie wysłane operacje są już rozliczone');
    niema('BIEDRONKA');
  });
});

describe('odpowiedź po końcu sesji (#214)', () => {
  it.each([[true, 1], [false, 0]])('sesja trwa: %s → zapisów reguł AI: %i', async (trwa, ile) => {
    ai.isAIEnabled.mockReturnValue(true);
    const zapis = odroczona();
    api.zatwierdzKolejke.mockReturnValue(zapis.obietnica);
    const onZmiana = vi.fn();
    let sesja = true;
    await otworz({ onZmiana, czySesjaTrwa: () => sesja });
    await waitFor(() => expect(screen.getByText('Zatwierdź 2')).toBeEnabled());
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    sesja = trwa;
    await zapis.zwolnij(wynikZatwierdzenia('bie', 'orl'));
    expect(ai.saveCategoryRulesBatch).toHaveBeenCalledTimes(ile);
    expect(onZmiana).toHaveBeenCalledTimes(ile);
    expect(screen.queryAllByText(/Zatwierdzono/)).toHaveLength(ile);
    niema('BIEDRONKA');
  });

  it.each([[true, 1], [false, 0]])('wykluczenie, sesja trwa: %s → powiadomień i odświeżeń: %i', async (trwa, ile) => {
    const zapis = odroczona();
    api.ustawStatusKolejki.mockReturnValue(zapis.obietnica);
    const onZmiana = vi.fn();
    let sesja = true;
    await otworz({ onZmiana, czySesjaTrwa: () => sesja });
    const pobran = api.getKolejka.mock.calls.length;
    wyklucz('XYZ');
    sesja = trwa;
    await zapis.zwolnij(0); // ktoś był szybszy — stąd powiadomienie
    expect(screen.queryAllByText(/już rozliczona na innym/)).toHaveLength(ile);
    expect(api.getKolejka).toHaveBeenCalledTimes(pobran + ile);
    expect(onZmiana).toHaveBeenCalledTimes(ile);
  });

  it.each([
    ['zatwierdzanie', () => { api.zatwierdzKolejke.mockRejectedValue(new Error('x')); fireEvent.click(screen.getByText('Zatwierdź 2')); }],
    ['wykluczanie', () => { api.ustawStatusKolejki.mockRejectedValue(new Error('x')); wyklucz('BIEDRONKA'); }],
  ])('%s: błąd po zapisie nie odświeża danych następnej osoby', async (_, zacznij) => {
    const onZmiana = vi.fn();
    let sesja = true;
    await otworz({ onZmiana, czySesjaTrwa: () => sesja });
    nowe = [nowe[2]];
    zacznij();
    sesja = false;
    await waitFor(() => niema('BIEDRONKA'));
    expect(onZmiana).not.toHaveBeenCalled();
  });

  it('nowa reguła też nie trafia do AI innego konta', async () => {
    ai.isAIEnabled.mockReturnValue(true);
    const zapis = odroczona();
    api.addRegula.mockReturnValue(zapis.obietnica);
    let sesja = true;
    await otworz({ czySesjaTrwa: () => sesja });
    dodajRegule('xyz');
    sesja = false;
    await zapis.zwolnij(regula('xyz'));
    expect(ai.saveCategoryRule).not.toHaveBeenCalled();
  });
});

describe('komunikat błędu (#216)', () => {
  it('znika przy ponowieniu', async () => {
    api.zatwierdzKolejke.mockRejectedValueOnce(new Error('sieć'));
    await otworz();
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await screen.findByRole('alert');
    api.zatwierdzKolejke.mockResolvedValue(wynikZatwierdzenia('bie', 'orl'));
    fireEvent.click(screen.getByText('Zatwierdź 2'));
    await waitFor(() => niema('BIEDRONKA'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([[-400, 1], [300, 0]])('gdy jest na wysokości %i px, przewinięć: %i', async (top, ile) => {
    const przewin = vi.fn();
    Element.prototype.scrollIntoView = przewin; // jsdom go nie ma
    const ramka = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 40 });
    try {
      api.zatwierdzKolejke.mockRejectedValue(new Error('x'));
      await otworz();
      fireEvent.click(screen.getByText('Zatwierdź 2'));
      await screen.findByRole('alert');
      await waitFor(() => odblokowany('BIEDRONKA'));
      expect(przewin).toHaveBeenCalledTimes(ile);
    } finally {
      ramka.mockRestore();
      delete Element.prototype.scrollIntoView;
    }
  });

  it('nieudane wczytanie kolejki zostaje widoczne mimo innych działań', async () => {
    api.ustawStatusKolejki.mockResolvedValue(1);
    api.getKolejka.mockImplementation(async ({ status = 'nowy' } = {}) => {
      if (status === 'nowy') throw new Error('sieć');
      return wykluczone;
    });
    renderuj();
    await screen.findByRole('alert');
    zakladka('Wykluczone');
    fireEvent.click(await screen.findByRole('button', { name: /Przywróć/ }));
    await waitFor(() => expect(api.ustawStatusKolejki).toHaveBeenCalled());
    expect(screen.getByRole('alert')).toHaveTextContent('Nie udało się wczytać kolejki');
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
