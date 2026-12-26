import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TransactionForm from '../TransactionForm';

const kategorie = { Wydatek: { Jedzenie: ['Zakupy'], Transport: [] }, Przychód: {} };
const PUSTE = { Wydatek: {}, Przychód: {} };

function otworz(props = {}) {
  const onSubmit = vi.fn();
  const formularz = (p) => <TransactionForm onSubmit={onSubmit} onClose={vi.fn()} kategorie={kategorie} osoby={['Ala', 'Ola']} {...p} />;
  const { rerender } = render(formularz(props));
  return { onSubmit, zmien: (p) => rerender(formularz(p)) };
}
const zaznaczona = (osoba) => expect(screen.getByRole('button', { name: osoba })).toHaveClass('bg-indigo-500');
const wypelnij = async (user) => {
  await user.type(screen.getByLabelText('Kwota (PLN)'), '5');
  await user.selectOptions(screen.getByLabelText('Kategoria'), 'Jedzenie');
};
const wyslij = (user, nazwa = /Dodaj transakcję/) => user.click(screen.getByRole('button', { name: nazwa }));

describe('TransactionForm — id nowej transakcji (#248)', () => {
  it('stałe przy ponowieniu, także po poprawce; nowy formularz ma nowe', async () => {
    const user = userEvent.setup();
    const { onSubmit } = otworz();
    await wypelnij(user);
    await wyslij(user);
    await user.type(screen.getByLabelText('Kwota (PLN)'), '0');
    await wyslij(user);
    const [pierwsze, drugie] = onSubmit.mock.calls.map(([t]) => t);
    expect(pierwsze.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(drugie).toMatchObject({ id: pierwsze.id, kwota: 50 });
    cleanup();

    const nastepny = otworz();
    await wypelnij(user);
    await wyslij(user);
    expect(nastepny.onSubmit.mock.lastCall[0].id).not.toBe(pierwsze.id);
  });
});

describe('TransactionForm — słowniki po otwarciu', () => {
  it('domyślna osoba ustawia się, gdy lista dojdzie; kategoria czeka na wybór', async () => {
    const user = userEvent.setup();
    const { onSubmit, zmien } = otworz({ osoby: [], kategorie: PUSTE });
    zmien({});
    zaznaczona('Ala');
    expect(screen.getByLabelText('Kategoria')).toHaveValue('');
    expect(screen.getByLabelText('Podkategoria')).toBeDisabled();
    await wypelnij(user);
    await wyslij(user);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Ala', kategoria: 'Jedzenie', podkategoria: '' }));
  });

  it('odświeżenie słowników nie zmienia wyboru użytkownika', async () => {
    const user = userEvent.setup();
    const { zmien } = otworz();
    await user.click(screen.getByRole('button', { name: 'Ola' }));
    await wypelnij(user);
    zmien({ osoby: ['Adam', 'Ala', 'Ola'], kategorie: structuredClone(kategorie) });
    zaznaczona('Ola');
    expect(screen.getByLabelText('Kategoria')).toHaveValue('Jedzenie');
  });

  it('edycja: osoba transakcji zostaje, także spoza słownika', async () => {
    const user = userEvent.setup();
    const { onSubmit, zmien } = otworz({
      osoby: [],
      editData: { id: 't', data: '2026-12-01', typ: 'Wydatek', kwota: 7, kategoria: 'Jedzenie', podkategoria: 'Zakupy', osoba: 'Dawna' },
    });
    zmien({ editData: { id: 't' } });
    await wyslij(user, /Zapisz zmiany/);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Dawna', podkategoria: 'Zakupy' }));
  });

  it('bez osoby nie zapisuje i mówi dlaczego', async () => {
    const user = userEvent.setup();
    const { onSubmit, zmien } = otworz({ osoby: [] });
    await wypelnij(user);
    await wyslij(user);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Transakcja musi mieć osobę');
    zmien({});
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await wyslij(user);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Ala' }));
  });
});

describe('TransactionForm — edycja transakcji bez osoby', () => {
  const bezOsoby = { id: 't', data: '2026-12-01', typ: 'Wydatek', kwota: 7, kategoria: 'Jedzenie', podkategoria: 'Zakupy', osoba: null, komentarz: '' };
  const zadnaNieZaznaczona = () => ['Ala', 'Ola'].forEach(osoba =>
    expect(screen.getByRole('button', { name: osoba })).not.toHaveClass('bg-indigo-500'));

  it('żadna osoba nie jest zaznaczona, formularz prosi o wybór i bez niego nie zapisuje', async () => {
    const user = userEvent.setup();
    const { onSubmit } = otworz({ editData: bezOsoby });
    zadnaNieZaznaczona();
    expect(screen.getByText(/Ta transakcja nie ma osoby/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/Komentarz/), 'nowy');
    await wyslij(user, /Zapisz zmiany/);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Wybierz osobę');
    zadnaNieZaznaczona();

    await user.click(screen.getByRole('button', { name: 'Ola' }));
    expect(screen.queryByText(/Ta transakcja nie ma osoby/)).not.toBeInTheDocument();
    await wyslij(user, /Zapisz zmiany/);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Ola', komentarz: 'nowy' }));
  });

  it('słownik osób, który dojdzie później, też niczego nie zaznacza', () => {
    const { zmien } = otworz({ osoby: [], editData: bezOsoby });
    zmien({ editData: bezOsoby });
    zadnaNieZaznaczona();
  });

  it('nowa transakcja nadal ma domyślną osobę', () => {
    otworz();
    zaznaczona('Ala');
    expect(screen.queryByText(/nie ma osoby/)).not.toBeInTheDocument();
  });
});

describe('TransactionForm — osoba usunięta ze słownika', () => {
  const editData = { id: 't', data: '2026-12-01', typ: 'Wydatek', kwota: 7, kategoria: 'Jedzenie', podkategoria: 'Zakupy', osoba: 'Dawna', komentarz: '' };
  const wyjasnienie = () => screen.queryByText(/nie ma już na liście/);

  it('jest dodatkową, zaznaczoną pozycją z dopiskiem, a zapis bez zmiany ją zachowuje', async () => {
    const user = userEvent.setup();
    const { onSubmit } = otworz({ editData });
    zaznaczona('Dawna spoza listy');
    expect(wyjasnienie()).toHaveTextContent('„Dawna”');
    ['Ala', 'Ola'].forEach(o => expect(screen.getByRole('button', { name: o })).not.toHaveClass('bg-indigo-500'));
    await user.type(screen.getByLabelText(/Komentarz/), 'nowy');
    await wyslij(user, /Zapisz zmiany/);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Dawna', komentarz: 'nowy' }));
  });

  it('po wybraniu innej osoby można wrócić do dawnej', async () => {
    const user = userEvent.setup();
    const { onSubmit } = otworz({ editData });
    await user.click(screen.getByRole('button', { name: 'Ola' }));
    zaznaczona('Ola');
    expect(wyjasnienie()).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Dawna/ }));
    zaznaczona('Dawna spoza listy');
    await wyslij(user, /Zapisz zmiany/);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ osoba: 'Dawna' }));
  });

  it('niewczytany słownik: osoba jest zaznaczona, ale bez twierdzenia, że ją usunięto', () => {
    const { zmien } = otworz({ osoby: [], editData });
    zaznaczona('Dawna');
    expect(wyjasnienie()).not.toBeInTheDocument();
    zmien({ editData, osoby: ['Ala', 'Dawna'] });
    expect(screen.getAllByRole('button', { name: /Dawna/ })).toHaveLength(1);
    expect(wyjasnienie()).not.toBeInTheDocument();
  });

  it('osoba z listy i nowa transakcja nie mają dodatkowej pozycji', () => {
    otworz({ editData: { ...editData, osoba: 'Ola' } });
    zaznaczona('Ola');
    expect(screen.queryByText('spoza listy')).not.toBeInTheDocument();
  });
});

// Słowniki odświeżają się przy otwartym formularzu (#188).
describe('TransactionForm — słownik zmieniony na innym urządzeniu', () => {
  it.each([
    ['nowa', undefined, /Dodaj transakcję/],
    ['edytowana', { id: 't', data: '2026-12-01', typ: 'Wydatek', kwota: 7, kategoria: 'Transport', podkategoria: '', osoba: 'Ala', komentarz: '' }, /Zapisz zmiany/],
  ])('%s: wybrana kategoria, podkategoria i osoba nie znikają', async (_, editData, przycisk) => {
    const user = userEvent.setup();
    const { onSubmit, zmien } = otworz({ editData, kategorie: { Wydatek: { Transport: [], Dom: ['Remont'] }, Przychód: {} } });
    await user.clear(screen.getByLabelText('Kwota (PLN)'));
    await user.type(screen.getByLabelText('Kwota (PLN)'), '12');
    await user.selectOptions(screen.getByLabelText('Kategoria'), 'Dom');
    await user.selectOptions(screen.getByLabelText('Podkategoria'), 'Remont');
    await user.click(screen.getByRole('button', { name: 'Ola' }));
    zmien({ editData, osoby: ['Ala'], kategorie: { Wydatek: { Transport: [] }, Przychód: {} } });
    expect(screen.getByLabelText('Kategoria')).toHaveValue('Dom');
    expect(screen.getByLabelText('Podkategoria')).toHaveValue('Remont');
    zaznaczona('Ola spoza listy');
    await wyslij(user, przycisk);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ kwota: 12, kategoria: 'Dom', podkategoria: 'Remont', osoba: 'Ola' }));
  });
});

// Listy z ostatniego połączenia albo ich brak (#237).
describe('TransactionForm — bez pobranych list', () => {
  const OBIE = ['kategorii', 'osób'];

  it('listy z pamięci: dopisek i zapis', async () => {
    const user = userEvent.setup();
    const { onSubmit } = otworz({ zPamieci: OBIE, isOffline: true });
    expect(screen.getByText('Lista kategorii i osób jest z ostatniego połączenia i może być nieaktualna.')).toBeInTheDocument();
    await wypelnij(user);
    await wyslij(user);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('nie ma ich na urządzeniu: przyczyna, a z siecią ponowienie; w trakcie pobierania cisza', async () => {
    const onPonow = vi.fn();
    const puste = { brakuje: OBIE, kategorie: PUSTE, osoby: [], onPonow };
    const { zmien } = otworz({ ...puste, isOffline: true });
    expect(screen.getByText(/nie ma listy kategorii i osób. Transakcję zapiszesz, gdy wróci połączenie/)).toBeInTheDocument();
    zmien({ ...puste, wczytywanie: true });
    expect(screen.queryByText(/list|Nie ma żadnej/)).not.toBeInTheDocument();
    zmien(puste);
    expect(screen.getByText(/Nie udało się pobrać kategorii i osób. Bez tego nie zapiszesz/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
    expect(onPonow).toHaveBeenCalledTimes(1);
  });

  it('pobrana, ale pusta lista kieruje do Ustawień', () => {
    otworz({ kategorie: PUSTE });
    expect(screen.getByText('Nie ma żadnej kategorii typu „Wydatek”. Kategorie dodaje się w Ustawieniach.')).toBeInTheDocument();
  });
});
