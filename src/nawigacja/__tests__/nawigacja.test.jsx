import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import PasekBoczny from '../PasekBoczny';
import PasekDolny from '../PasekDolny';
import { useZwinietyPasek } from '../useZwinietyPasek';
import { POZYCJE, adresPozycji, czytajMiesiac, czytajRok, pozycjaDlaAdresu } from '../konfiguracja';

const okresy = { miesiac: { month: 3, year: 2026 }, rok: 2025 };
const Adres = () => <output>{useLocation().pathname}</output>;

const Zwijany = (props) => {
  const [zwiniety, onZwin] = useZwinietyPasek();
  return <PasekBoczny {...props} zwiniety={zwiniety} onZwin={onZwin} />;
};

const renderuj = (Komponent, props = {}) => {
  const wszystkie = { user: { email: 'a@test' }, onLogout: vi.fn(), isOffline: false, kolejkaLiczba: 5, aktywnaId: 'miesiac', okresy, ...props };
  render(<MemoryRouter><Komponent {...wszystkie} /><Adres /></MemoryRouter>);
  return wszystkie;
};

beforeEach(() => localStorage.clear());

describe('konfiguracja nawigacji', () => {
  it('okres w adresie: poprawne i niepoprawne wartości', () => {
    expect(czytajMiesiac('2026-12')).toEqual({ month: 12, year: 2026 });
    for (const zly of ['2026-13', '2026-00', '2026-1', '0001-01', '2026-12-01', '', undefined]) expect(czytajMiesiac(zly)).toBeNull();
    expect(czytajRok('2026')).toBe(2026);
    for (const zly of ['1999', '9999', '26', 'abcd', undefined]) expect(czytajRok(zly)).toBeNull();
  });

  it('każda pozycja ma unikalny adres, który ją rozpoznaje', () => {
    const adresy = POZYCJE.map(p => adresPozycji(p, okresy));
    expect(new Set(adresy).size).toBe(POZYCJE.length);
    POZYCJE.forEach((p, i) => expect(pozycjaDlaAdresu(adresy[i])).toBe(p));
    expect(adresy).toContain('/wydatki/miesiac/2026-03');
    expect(pozycjaDlaAdresu('/wydatki/rokoko')).toBeUndefined();
  });
});

describe('PasekBoczny', () => {
  const nav = () => within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));

  it('struktura z #173, dokładnie jedna pozycja aktywna', () => {
    renderuj(Zwijany, { aktywnaId: 'budzety' });
    expect(nav().getAllByRole('link').map(l => l.getAttribute('aria-label'))).toEqual([
      'Miesiąc', 'Rok', 'Do rozliczenia (5)', 'Budżety', 'Import CSV',
      'Pulpit', 'Zużycie', 'Pompa ciepła', 'Dziennik ustawień', 'Taryfy i faktury',
      'Ustawienia',
    ]);
    expect(nav().getAllByRole('link', { current: 'page' })).toEqual([nav().getByRole('link', { name: 'Budżety' })]);
  });

  it('zwinięcie zostawia nazwy i licznik, stan jest zapamiętany', async () => {
    const user = userEvent.setup();
    renderuj(Zwijany);
    await user.click(screen.getByRole('button', { name: 'Zwiń pasek' }));
    expect(screen.getByRole('button', { name: 'Rozwiń pasek' })).toHaveAttribute('aria-expanded', 'false');
    const kolejka = nav().getByRole('link', { name: 'Do rozliczenia (5)' });
    expect(kolejka).toHaveTextContent('5');
    expect(kolejka).toHaveAttribute('title', 'Do rozliczenia');

    renderuj(Zwijany);
    expect(screen.getAllByRole('button', { name: 'Rozwiń pasek' })).toHaveLength(2);
  });

  it('offline: wyszarzone pozycje bez adresu i licznika', () => {
    renderuj(Zwijany, { isOffline: true });
    for (const nazwa of ['Do rozliczenia', 'Budżety', 'Import CSV', 'Ustawienia']) {
      const link = nav().getByRole('link', { name: `${nazwa} — niedostępne offline` });
      expect(link).toHaveAttribute('aria-disabled', 'true');
      expect(link).not.toHaveAttribute('href');
    }
    expect(nav().queryByText('5')).not.toBeInTheDocument();
  });

  it('wylogowanie nie przekazuje zdarzenia jako powodu', async () => {
    const { onLogout } = renderuj(Zwijany);
    await userEvent.click(screen.getByRole('button', { name: 'Wyloguj się' }));
    expect(onLogout).toHaveBeenCalledWith();
  });
});

describe('PasekDolny', () => {
  it('cztery pozycje i „Więcej" z licznikiem', () => {
    renderuj(PasekDolny);
    const nav = within(screen.getByRole('navigation', { name: 'Skróty' }));
    expect(nav.getAllByRole('link').map(l => l.textContent)).toEqual(['Miesiąc', 'Rok', 'Energia', 'Wydajność']);
    expect(nav.getByRole('link', { current: 'page' })).toHaveTextContent('Miesiąc');
    expect(nav.getByRole('button', { name: 'Więcej (do rozliczenia: 5)' })).toHaveTextContent('5');
  });

  it('menu: reszta pozycji i konto, focus zostaje w środku, Escape zamyka', async () => {
    const user = userEvent.setup();
    renderuj(PasekDolny, { aktywnaId: 'ustawienia' });
    const wiecej = screen.getByRole('button', { name: /^Więcej/ });
    await user.click(wiecej);
    const menu = screen.getByRole('dialog', { name: 'Więcej' });
    expect(within(menu).getAllByRole('link').map(l => l.getAttribute('aria-label'))).toEqual(
      ['Do rozliczenia (5)', 'Budżety', 'Import CSV', 'Ustawienia']);
    expect(within(menu).getByRole('link', { current: 'page' })).toHaveTextContent('Ustawienia');
    expect(within(menu).getByText('a@test')).toBeInTheDocument();

    for (let i = 0; i < 8; i++) {
      await user.tab();
      expect(menu).toContainElement(document.activeElement);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(wiecej).toHaveFocus();
  });

  it('wybór pozycji zamyka menu i zmienia widok', async () => {
    const user = userEvent.setup();
    renderuj(PasekDolny);
    await user.click(screen.getByRole('button', { name: /^Więcej/ }));
    await user.click(screen.getByRole('link', { name: 'Import CSV' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('/wydatki/import'));
  });
});
