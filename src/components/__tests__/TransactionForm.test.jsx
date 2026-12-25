import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
