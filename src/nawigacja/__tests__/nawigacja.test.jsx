import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import PasekBoczny from '../PasekBoczny';
import PasekDolny from '../PasekDolny';
import { useZwinietyPasek } from '../useZwinietyPasek';
import { zbudujNawigacje, adresPozycji, czytajMiesiac, czytajRok, pozycjaDlaAdresu } from '../konfiguracja';

const okresy = { miesiac: { month: 3, year: 2026 }, rok: 2025 };
const Adres = () => <output>{useLocation().pathname}</output>;

// Układ bez modułu Prąd i z nim (domyślny od #170) — oba są danymi w konfiguracja.js.
const BEZ_PRADU = zbudujNawigacje({ prad: false });
const Z_PRADEM = zbudujNawigacje({ prad: true });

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

  it.each([['bez Prądu', BEZ_PRADU], ['z Prądem', Z_PRADEM]])('%s: unikalne adresy, telefon bez dziur i powtórzeń', (_, { pozycje, dolny, wiecej }) => {
    const adresy = pozycje.map(p => adresPozycji(p, okresy));
    expect(new Set(adresy).size).toBe(pozycje.length);
    const telefon = [...dolny, ...wiecej];
    expect(dolny).toHaveLength(4);
    expect(new Set(telefon.map(p => p.id)).size).toBe(telefon.length);
    telefon.forEach(p => expect(p.sciezka).toBeTruthy());
    // Każdy widok Wydatków i Ustawienia są osiągalne na telefonie.
    for (const p of BEZ_PRADU.pozycje) expect(telefon.map(t => t.id)).toContain(p.id);
  });

  it('adres rozpoznaje pozycję', () => {
    Z_PRADEM.pozycje.forEach(p => expect(pozycjaDlaAdresu(adresPozycji(p, okresy)).id).toBe(p.id));
    expect(adresPozycji(BEZ_PRADU.pozycje[0], okresy)).toBe('/wydatki/miesiac/2026-03');
    expect(pozycjaDlaAdresu('/WYDATKI/BUDZETY').id).toBe('budzety');
    expect(pozycjaDlaAdresu('/wydatki/rokoko')).toBeUndefined();
    expect(pozycjaDlaAdresu('/prad/nieznany')).toBeUndefined();
  });
});

describe('PasekBoczny', () => {
  const nav = () => within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));

  it('struktura z #173, dokładnie jedna pozycja aktywna', () => {
    renderuj(Zwijany, { aktywnaId: 'budzety', nawigacja: BEZ_PRADU });
    expect(nav().getAllByRole('link').map(l => l.getAttribute('aria-label'))).toEqual([
      'Miesiąc', 'Rok', 'Do rozliczenia (5)', 'Budżety', 'Import CSV', 'Ustawienia',
    ]);
    expect(screen.queryByText('Prąd')).not.toBeInTheDocument();
    expect(nav().getAllByRole('link', { current: 'page' })).toEqual([nav().getByRole('link', { name: 'Budżety' })]);
  });

  it('układ z modułem Prąd (#170)', () => {
    renderuj(Zwijany, { nawigacja: Z_PRADEM });
    expect(within(nav().getByRole('list', { name: 'Prąd' })).getAllByRole('link').map(l => l.textContent)).toEqual(
      ['Pulpit', 'Zużycie', 'Pompa ciepła', 'Dziennik ustawień', 'Taryfy i faktury']);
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
  const nav = () => within(screen.getByRole('navigation', { name: 'Skróty' }));
  const nazwy = (w) => w.getAllByRole('link').map(l => l.getAttribute('aria-label'));

  it('bez Prądu: licznik przy „Do rozliczenia", bez plakietki na „Więcej"', async () => {
    renderuj(PasekDolny, { nawigacja: BEZ_PRADU });
    expect(nazwy(nav())).toEqual(['Miesiąc', 'Rok', 'Do rozliczenia (5)', 'Budżety']);
    expect(nav().getByRole('link', { current: 'page' })).toHaveTextContent('Miesiąc');
    await userEvent.click(nav().getByRole('button', { name: 'Więcej' }));
    expect(nazwy(within(screen.getByRole('dialog')))).toEqual(['Import CSV', 'Ustawienia']);
  });

  it('z Prądem: kolejka w menu, plakietka na „Więcej"', async () => {
    renderuj(PasekDolny);
    expect(nazwy(nav())).toEqual(['Miesiąc', 'Rok', 'Energia', 'Wydajność']);
    const wiecej = nav().getByRole('button', { name: 'Więcej (do rozliczenia: 5)' });
    expect(wiecej).toHaveTextContent('5');
    await userEvent.click(wiecej);
    expect(nazwy(within(screen.getByRole('dialog')))).toEqual(['Do rozliczenia (5)', 'Budżety', 'Import CSV', 'Ustawienia']);
  });

  it('offline: skróty bez sieci wyszarzone, bez licznika', () => {
    renderuj(PasekDolny, { isOffline: true, nawigacja: BEZ_PRADU });
    expect(nazwy(nav())).toEqual(['Miesiąc', 'Rok', 'Do rozliczenia — niedostępne offline', 'Budżety — niedostępne offline']);
    expect(nav().getByRole('link', { name: /^Budżety/ })).not.toHaveAttribute('href');
    expect(nav().queryByText('5')).not.toBeInTheDocument();
  });

  it('menu: konto, aktywna pozycja, focus zostaje w środku, Escape zamyka', async () => {
    const user = userEvent.setup();
    renderuj(PasekDolny, { aktywnaId: 'ustawienia' });
    const wiecej = screen.getByRole('button', { name: /^Więcej/ });
    await user.click(wiecej);
    const menu = screen.getByRole('dialog', { name: 'Więcej' });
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
