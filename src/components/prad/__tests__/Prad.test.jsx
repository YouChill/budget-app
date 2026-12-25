import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import * as api from '../../../services/energia';
import Prad from '../Prad';

vi.mock('../../../services/energia', async (oryginal) => {
  const modul = await oryginal();
  return { ...modul, getWydajnosc: vi.fn(modul.getWydajnosc) };
});

const renderuj = (widok, adres = '/') => render(<MemoryRouter initialEntries={[adres]}><Prad widok={widok} /></MemoryRouter>);

describe('moduł Prąd na danych przykładowych', () => {
  it.each([
    ['prad-pulpit', 'Zwrot rok po roku'],
    ['prad-zuzycie', 'Koszt według faktur'],
    ['prad-pompa', 'Profil doby'],
    ['prad-dziennik', 'Zmiany ustawień pompy'],
    ['prad-taryfy', 'Taryfy'],
    ['prad-wydajnosc', 'Fotowoltaika: oddanie na nasłonecznienie'],
  ])('%s pokazuje treść i oznaczenie, że liczby są zmyślone', async (widok, naglowek) => {
    renderuj(widok);
    expect(await screen.findByRole('heading', { name: naglowek })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('zmyślone');
  });

  it('błąd pobrania: komunikat i ponowienie, bez liczb', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.getWydajnosc.mockRejectedValueOnce(new Error('sieć'));
    renderuj('prad-wydajnosc');
    expect(await screen.findByRole('alert')).toHaveTextContent('Nie udało się wczytać');
    expect(screen.queryByText(/kWh/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
    expect(await screen.findByText('Ogrzewanie i CWU')).toBeInTheDocument();
  });

  it('miesiąc bez faktury: „brak faktury"', async () => {
    renderuj('prad-zuzycie');
    const wiersz = await screen.findByRole('row', { name: /listopad 2026/ });
    expect(wiersz).toHaveTextContent('brak faktury');
  });
});
