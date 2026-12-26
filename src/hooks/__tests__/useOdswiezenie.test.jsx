import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../lib/przeladowanie', () => ({ przeladujStrone: vi.fn(), przeladujMimoZmian: vi.fn() }));
vi.mock('../../lib/nowaWersja', () => ({ przejmijCzekajacy: vi.fn() }));

import { zglosNiezapisane } from '../../lib/niezapisane';
import { przejmijCzekajacy } from '../../lib/nowaWersja';
import { przeladujMimoZmian, przeladujStrone } from '../../lib/przeladowanie';
import { useOdswiezenie } from '../useOdswiezenie';

const PYTANIE = 'Odświeżyć mimo niezapisanych zmian?';
function Przycisk() {
  const { odswiez, pytanie } = useOdswiezenie();
  return <><button onClick={odswiez}>Jest nowa wersja</button>{pytanie}</>;
}
const kliknij = () => fireEvent.click(screen.getByText('Jest nowa wersja'));
let przejal;

beforeEach(() => {
  vi.clearAllMocks();
  przejmijCzekajacy.mockImplementation(() => new Promise(r => { przejal = () => act(async () => r()); }));
  render(<Przycisk />);
});

it('filtr: odświeża bez pytania (#263)', async () => {
  const odwolaj = zglosNiezapisane({ filtr: true });
  kliknij();
  await przejal();
  odwolaj();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(przeladujStrone).toHaveBeenCalledTimes(1);
});

it('formularz otwarty w trakcie czekania na service workera: pyta zamiast przeładować (#263)', async () => {
  kliknij();
  const odwolaj = zglosNiezapisane();
  await przejal();
  expect(screen.getByRole('dialog', { name: PYTANIE })).toBeInTheDocument();
  expect(przeladujStrone).not.toHaveBeenCalled();
  odwolaj();
});

it('po zgodzie pyta drugi raz tylko o to, co zaczęto później', async () => {
  const pierwsze = zglosNiezapisane();
  const zgodz = async () => {
    przejmijCzekajacy.mockClear();
    fireEvent.click(await screen.findByRole('button', { name: 'Odśwież' }));
    await waitFor(() => expect(przejmijCzekajacy).toHaveBeenCalled());
  };
  kliknij();
  await zgodz();
  const drugie = zglosNiezapisane();
  await przejal();
  expect(przeladujMimoZmian).not.toHaveBeenCalled();
  await zgodz();
  await przejal();
  expect(przeladujMimoZmian).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  pierwsze();
  drugie();
});
