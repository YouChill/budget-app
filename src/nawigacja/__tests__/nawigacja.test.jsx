import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import PasekBoczny from '../PasekBoczny';
import PasekDolny from '../PasekDolny';
import { useZwinietyPasek } from '../useZwinietyPasek';
import { useZwinieteModuly } from '../useZwinieteModuly';
import { NAWIGACJA, POZYCJE, PRZENIESIONE, USTAWIENIA, adresPozycji, czytajMiesiac, czytajRok, pozycjaDlaAdresu } from '../konfiguracja';

const okresy = { miesiac: { month: 3, year: 2026 }, rok: 2025 };
const Adres = () => <output>{useLocation().pathname}</output>;

const Zwijany = (props) => {
  const [zwiniety, onZwin] = useZwinietyPasek();
  return <PasekBoczny {...props} zwiniety={zwiniety} onZwin={onZwin} />;
};

const renderuj = (Komponent, props = {}) => {
  const wszystkie = { user: { email: 'a@test' }, onLogout: vi.fn(), isOffline: false, kolejkaLiczba: 5, aktywnaId: 'miesiac', okresy, ...props };
  const ZModulami = () => {
    const [zwinieteModuly, onZwinModul] = useZwinieteModuly();
    return <Komponent {...wszystkie} zwinieteModuly={zwinieteModuly} onZwinModul={onZwinModul} />;
  };
  render(<MemoryRouter><ZModulami /><Adres /></MemoryRouter>);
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

  it('unikalne adresy, telefon bez dziur i powtórzeń', () => {
    expect(new Set(POZYCJE.map(p => adresPozycji(p, okresy))).size).toBe(POZYCJE.length);
    const telefon = [...NAWIGACJA.dolny, ...NAWIGACJA.wiecej.flatMap(m => m.pozycje), USTAWIENIA];
    expect(NAWIGACJA.dolny).toHaveLength(4);
    expect(new Set(telefon.map(p => p.id)).size).toBe(telefon.length);
    telefon.forEach(p => expect(p.sciezka).toBeTruthy());
    // Każdy widok jest w pasku albo w menu; te z `zPodsumowania` mają wejście
    // w podsumowaniu modułu (test modułu Prąd).
    for (const p of POZYCJE) expect(telefon.some(t => t.id === p.id)).toBe(!p.zPodsumowania);
  });

  it('adres rozpoznaje pozycję', () => {
    POZYCJE.forEach(p => expect(pozycjaDlaAdresu(adresPozycji(p, okresy)).id).toBe(p.id));
    expect(adresPozycji(POZYCJE.find(p => p.id === 'miesiac'), okresy)).toBe('/wydatki/miesiac/2026-03');
    Object.values(PRZENIESIONE).forEach(nowy => expect(pozycjaDlaAdresu(nowy)).toBeDefined());
    expect(pozycjaDlaAdresu('/WYDATKI/BUDZETY').id).toBe('budzety');
    expect(pozycjaDlaAdresu('/wydatki/rokoko')).toBeUndefined();
    expect(pozycjaDlaAdresu('/prad/nieznany')).toBeUndefined();
  });
});

describe('PasekBoczny', () => {
  const nav = () => within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));

  it('struktura z #173, dokładnie jedna pozycja aktywna', () => {
    renderuj(Zwijany, { aktywnaId: 'budzety' });
    expect(nav().getAllByRole('link').map(l => l.getAttribute('aria-label'))).toEqual([
      'Pulpit', 'Miesiąc', 'Rok', 'Do rozliczenia (5)', 'Budżety', 'Oszczędności', 'Import CSV',
      'Podsumowanie', 'Wydajność', 'Zużycie', 'Pompa ciepła', 'Dziennik ustawień', 'Taryfy i faktury', 'Gaz', 'Woda i ścieki', 'Paliwo', 'Ustawienia',
    ]);
    expect(nav().getAllByRole('link', { current: 'page' })).toEqual([nav().getByRole('link', { name: 'Budżety' })]);
  });

  it('moduł zwija się po kliknięciu nagłówka, a stan jest zapamiętany', async () => {
    const user = userEvent.setup();
    renderuj(Zwijany, { aktywnaId: 'budzety' });
    const finanse = nav().getByRole('button', { name: 'Finanse' });
    expect(finanse).toHaveAttribute('aria-expanded', 'true');
    await user.click(finanse);
    expect(nav().queryByRole('link', { name: 'Budżety' })).not.toBeInTheDocument();
    expect(nav().getByRole('link', { name: 'Zużycie' })).toBeInTheDocument();
    const zwiniete = nav().getByRole('button', { name: 'Finanse (do rozliczenia: 5)' });
    expect(zwiniete).toHaveAttribute('aria-expanded', 'false');
    expect(zwiniete).toHaveAttribute('aria-current', 'true'); // w środku jest otwarty widok
    const prad = nav().getByRole('button', { name: 'Prąd' });
    await user.click(prad);
    expect(prad).toHaveAccessibleName('Prąd'); // licznik tylko tam, gdzie jest kolejka
    expect(prad).not.toHaveAttribute('aria-current');
    await user.click(prad);
    cleanup();

    renderuj(Zwijany);
    expect(nav().queryByRole('link', { name: 'Budżety' })).not.toBeInTheDocument();
    // Pasek zwinięty do ikon nie ma nagłówków, więc pokazuje wszystko.
    await user.click(screen.getByRole('button', { name: 'Zwiń pasek' }));
    expect(nav().getByRole('link', { name: 'Budżety' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rozwiń pasek' }));
    await user.click(nav().getByRole('button', { name: /^Finanse/ }));
    expect(nav().getByRole('link', { name: 'Budżety' })).toBeInTheDocument();
  });

  it('zwinięty moduł bez sieci nie pokazuje licznika', async () => {
    localStorage.setItem('nawigacja_zwiniete_moduly', '["wydatki"]');
    renderuj(Zwijany, { isOffline: true });
    expect(nav().getByRole('button', { name: 'Finanse' })).toHaveAttribute('aria-expanded', 'false');
    expect(nav().queryByText('5')).not.toBeInTheDocument();
  });

  it.each(['{zły', '"wydatki"', 'null', '{"a":1}'])('uszkodzony zapis %s: wszystko rozwinięte', (zapis) => {
    localStorage.setItem('nawigacja_zwiniete_moduly', zapis);
    renderuj(Zwijany);
    expect(nav().getByRole('button', { name: 'Finanse' })).toHaveAttribute('aria-expanded', 'true');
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
    for (const nazwa of ['Do rozliczenia', 'Budżety', 'Oszczędności', 'Import CSV', 'Podsumowanie', 'Wydajność', 'Zużycie', 'Gaz', 'Woda i ścieki', 'Paliwo', 'Ustawienia']) {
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

  it('kolejka w menu, plakietka na „Więcej"', async () => {
    renderuj(PasekDolny);
    expect(nazwy(nav())).toEqual(['Pulpit', 'Miesiąc', 'Rok', 'Energia']);
    expect(nav().getByRole('link', { current: 'page' })).toHaveTextContent('Miesiąc');
    const wiecej = nav().getByRole('button', { name: 'Więcej (do rozliczenia: 5)' });
    expect(wiecej).toHaveTextContent('5');
    await userEvent.click(wiecej);
    expect(nazwy(within(screen.getByRole('dialog')))).toEqual(['Do rozliczenia (5)', 'Budżety', 'Oszczędności', 'Import CSV', 'Wydajność', 'Gaz', 'Woda i ścieki', 'Paliwo', 'Ustawienia']);
  });

  it('offline: skróty bez sieci wyszarzone, bez licznika', () => {
    renderuj(PasekDolny, { isOffline: true });
    expect(nazwy(nav())).toEqual(['Pulpit', 'Miesiąc', 'Rok', 'Energia — niedostępne offline']);
    expect(nav().getByRole('link', { name: /^Energia/ })).not.toHaveAttribute('href');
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
    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(menu).toContainElement(document.activeElement);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(wiecej).toHaveFocus();
  });

  it('moduły w menu też się zwijają, menu zostaje otwarte', async () => {
    const user = userEvent.setup();
    renderuj(PasekDolny);
    await user.click(screen.getByRole('button', { name: /^Więcej/ }));
    const menu = within(screen.getByRole('dialog'));
    await user.click(menu.getByRole('button', { name: 'Finanse' }));
    expect(nazwy(menu)).toEqual(['Wydajność', 'Gaz', 'Woda i ścieki', 'Paliwo', 'Ustawienia']);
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
