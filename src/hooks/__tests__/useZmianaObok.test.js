import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../../services/api', () => ({ getTransakcja: vi.fn(), processOfflineOperation: vi.fn() }));

import * as api from '../../services/api';
import { addToQueue } from '../../services/offlineQueue';
import { oglosZmiany } from '../../lib/zmianyDanych';
import { odroczone } from '../../test/odroczone';
import { trescTransakcji, useZmianaObok } from '../useZmianaObok';

const A = { id: 't1', data: '2026-11-02', typ: 'Wydatek', kwota: 40, kategoria: 'Jedzenie', podkategoria: null, osoba: 'Osoba A', komentarz: null };
const B = { ...A, kwota: 50 };
const C = { ...A, kwota: 60 };
const zFormularza = ({ id: _id, ...t }) => ({ ...t, podkategoria: '', komentarz: '' });

let baza;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  baza = A;
  api.getTransakcja.mockImplementation(async () => baza);
});
const otworz = async (edycja = {}, props = {}) => {
  const edytowana = { id: 't1', podstawa: null, zListy: A, ...edycja };
  const hook = renderHook((p) => useZmianaObok(p), { initialProps: { edytowana, userId: 'u1', isOffline: false, ...props } });
  await act(async () => {});
  return { ...hook, edytowana, zmieniona: () => hook.result.current.zmienionaObok };
};
const zdarzenie = (wBazie, tabele = ['transakcje']) => act(async () => {
  baza = wBazie;
  oglosZmiany(tabele);
});
const wKolejce = (action, transakcja, przed) =>
  addToQueue({ action, userId: 'u1', payload: { action, ...(action === 'addTransakcja' ? {} : { id: 't1' }), transakcja }, ...(przed ? { przed } : {}) });

describe('zmiana na innym urządzeniu', () => {
  it.each([['edycja', B], ['usunięcie', null], ['przeniesienie do innego miesiąca', { ...A, data: '2026-10-02' }]])('%s: alarm do zamknięcia formularza', async (_, wBazie) => {
    const { zmieniona, rerender, edytowana } = await otworz();
    expect(zmieniona()).toBe(false);
    await zdarzenie(wBazie);
    expect(zmieniona()).toBe(true);
    await zdarzenie(A); // cofnięcie niczego nie odwołuje
    expect(zmieniona()).toBe(true);
    rerender({ edytowana: null, userId: 'u1', isOffline: false });
    expect(zmieniona()).toBe(false);
    rerender({ edytowana: { ...edytowana }, userId: 'u1', isOffline: false });
    await act(async () => {});
    expect(zmieniona()).toBe(false);
  });

  it('nieaktualna lista: wykryta od razu po otwarciu', async () => {
    baza = B;
    expect((await otworz()).zmieniona()).toBe(true);
  });

  it('po powrocie sieci sprawdza jeszcze raz', async () => {
    const { zmieniona, rerender, edytowana } = await otworz({}, { isOffline: true });
    expect(api.getTransakcja).not.toHaveBeenCalled();
    baza = B;
    rerender({ edytowana, userId: 'u1', isOffline: false });
    await act(async () => {});
    expect(zmieniona()).toBe(true);
  });
});

describe('bez fałszywych alarmów', () => {
  it('zdarzenie bez zmiany treści, inna tabela, kwota jako tekst, puste pola', async () => {
    const { zmieniona } = await otworz();
    await zdarzenie({ ...A });
    await zdarzenie({ ...A, kwota: '40.00', podkategoria: '', komentarz: '' });
    expect(zmieniona()).toBe(false);
    const ile = api.getTransakcja.mock.calls.length;
    await zdarzenie(B, ['budzety', 'transakcje_dowody']);
    expect(api.getTransakcja).toHaveBeenCalledTimes(ile);
    expect(zmieniona()).toBe(false);
  });

  it('własny zapis z formularza, także ponowiony z inną treścią', async () => {
    const { zmieniona, result } = await otworz();
    act(() => result.current.zapisywana(zFormularza(B)));
    await zdarzenie(A); // zapis w drodze
    await zdarzenie(B);
    act(() => result.current.zapisywana(zFormularza(C)));
    await zdarzenie(C);
    expect(zmieniona()).toBe(false);
    await zdarzenie(B); // do poprzedniej treści wrócił już ktoś inny
    expect(zmieniona()).toBe(true);
  });

  it('czekająca edycja wysyła się przy otwartym formularzu', async () => {
    wKolejce('updateTransakcja', zFormularza(B), A);
    // Lista ma już wersję z kolejki, baza jeszcze starą.
    const { zmieniona } = await otworz({ podstawa: zFormularza(B), zListy: { ...B, _offline: true } });
    expect(zmieniona()).toBe(false);
    localStorage.clear();
    await zdarzenie(B);
    expect(zmieniona()).toBe(false);
  });

  it('niedodana jeszcze transakcja: brak w bazie to nie usunięcie, ale po dodaniu już tak', async () => {
    baza = null;
    wKolejce('addTransakcja', { ...zFormularza(A), id: 't1' });
    const { zmieniona } = await otworz({ podstawa: { ...zFormularza(A), id: 't1' } });
    expect(zmieniona()).toBe(false);
    await zdarzenie(A);
    expect(zmieniona()).toBe(false);
    await zdarzenie(null);
    expect(zmieniona()).toBe(true);
  });

  it('nieudane sprawdzenie i odpowiedzi w odwróconej kolejności', async () => {
    const zapytania = odroczone(api.getTransakcja);
    const { zmieniona, result } = await otworz();
    await act(async () => zapytania.odrzuc('t1'));
    expect(zmieniona()).toBe(false);
    act(() => result.current.zapisywana(zFormularza(B)));
    await act(async () => { oglosZmiany(['transakcje']); });
    await act(async () => { oglosZmiany(['transakcje']); });
    await act(async () => zapytania.oddajOstatnie(B));
    await act(async () => zapytania.oddaj('t1', A)); // sprzed własnego zapisu
    expect(zmieniona()).toBe(false);
  });
});

it('trescTransakcji: każda zmiana pola daje inną treść', () => {
  for (const zmiana of [{ data: '2026-11-03' }, { typ: 'Przychód' }, { kwota: 40.01 }, { kategoria: 'X' }, { podkategoria: 'X' }, { osoba: 'X' }, { komentarz: 'X' }]) {
    expect(trescTransakcji({ ...A, ...zmiana })).not.toBe(trescTransakcji(A));
  }
});
