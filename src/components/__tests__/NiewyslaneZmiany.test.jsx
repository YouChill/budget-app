import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
vi.mock('../../services/api', () => ({ processOfflineOperation: vi.fn() }));

import NiewyslaneZmiany from '../NiewyslaneZmiany';

const transakcja = { data: '2026-12-02', typ: 'Wydatek', kwota: 5, kategoria: 'Dom' };
const dodanie = (inne) => ({ id: 'd', action: 'addTransakcja', payload: { transakcja: { ...transakcja, id: 't' } }, ...inne });
const edycja = (id, inne) => ({ id, action: 'updateTransakcja', payload: { id: 't', transakcja }, ...inne });
const pola = (id, inne) => edycja(id, { payload: { id: 't', transakcja: { ...transakcja, zmienione: ['kwota'] } }, ...inne });
const usuniecie = { id: 'u', action: 'deleteTransakcja', payload: { id: 't' } };

const otworz = (operacje, inne) => {
  const onUsun = vi.fn();
  render(<NiewyslaneZmiany operacje={operacje} isOffline={false} isSyncing={false} onWyslij={vi.fn()} onUsun={onUsun} onClose={vi.fn()} {...inne} />);
  return { onUsun, user: userEvent.setup(), usun: (i) => screen.getAllByRole('button', { name: /^Usuń: / })[i] };
};
const pytanie = () => screen.queryByRole('dialog', { name: 'Usunąć niewysłaną zmianę?' });

describe('pytanie o usunięcie mówi prawdę o skutku', () => {
  it.each([
    ['dodanie odrzucone', [dodanie({ blad: 'dane', attempts: 1 })], 'Transakcja nie trafi do budżetu.', 'Mogła już dotrzeć'],
    ['dodanie po awarii serwera', [dodanie({ blad: 'serwer', attempts: 1 })], 'Mogła już dotrzeć', 'nie trafi do budżetu'],
    ['jedyna edycja', [edycja('e1')], 'Transakcja zostanie w budżecie bez tej edycji.', 'nadal czeka'],
    ['edycja przed następną edycją', [edycja('e1', { blad: 'dane', attempts: 1 }), edycja('e2')], 'Późniejsza edycja tej transakcji nadal czeka na wysłanie. Zapisze wszystkie jej dane', 'bez tej edycji'],
    ['edycja przed edycją samych zmienionych pól', [pola('e1'), pola('e2')], 'Transakcja zostanie w budżecie bez tej edycji. Późniejsza edycja tej transakcji nadal czeka na wysłanie. Zapisze tylko to, co w niej zmieniono.', 'wszystkie jej dane'],
    ['to samo, gdy czeka dodanie', [dodanie(), pola('e1'), pola('e2')], 'Dodanie tej transakcji nadal czeka na wysłanie, już bez tej edycji. Późniejsza edycja', 'zostanie w budżecie', 1],
    ['to samo po awarii serwera', [pola('e1', { blad: 'serwer', attempts: 1 }), pola('e2')], 'Mogła już dotrzeć mimo błędu — sprawdź to na liście miesiąca. Późniejsza edycja', 'bez tej edycji'],
    ['wśród późniejszych jest edycja ze starszej wersji', [pola('e1'), edycja('e2'), pola('e3')], 'Zapisze wszystkie jej dane', 'bez tej edycji'],
    ['edycja przed usunięciem', [edycja('e1'), usuniecie], 'Usunięcie tej transakcji nadal czeka na wysłanie.', 'zostanie w budżecie'],
    ['edycja przed edycją i usunięciem', [edycja('e1'), edycja('e2'), usuniecie], 'Usunięcie tej transakcji nadal czeka na wysłanie.', 'Późniejsza edycja'],
    ['edycja, gdy czeka dodanie', [dodanie(), edycja('e1')], 'Dodanie tej transakcji nadal czeka na wysłanie, już bez tej edycji.', 'zostanie w budżecie', 1],
    ['usunięcie, gdy czeka dodanie', [dodanie(), usuniecie], 'Dodanie tej transakcji nadal czeka na wysłanie.', 'zostanie w budżecie', 1],
    ['ostatnia edycja', [edycja('e1'), edycja('e2')], 'Transakcja zostanie w budżecie bez tej edycji.', 'nadal czeka', 1],
  ])('%s', async (_, operacje, jest, niema, ktora = 0) => {
    const { user, usun } = otworz(operacje);
    await user.click(usun(ktora));
    expect(pytanie()).toHaveTextContent(jest);
    expect(pytanie()).not.toHaveTextContent(niema);
  });
});

it('w trakcie wysyłki „Usuń" jest nieaktywne i o nic nie pyta', async () => {
  const { user, usun, onUsun } = otworz([edycja('e1')], { isSyncing: true });
  expect(usun(0)).toHaveAttribute('aria-disabled', 'true');
  await user.click(usun(0));
  expect(pytanie()).not.toBeInTheDocument();
  expect(onUsun).not.toHaveBeenCalled();
});
