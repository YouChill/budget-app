import * as api from '../../services/paliwo';
import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { logger } from '../../utils/logger';
import { odNajnowszych } from './obliczenia';

// Koszty są z wydatków, więc zmiana transakcji też odświeża.
const TABELE = ['paliwo', 'transakcje', 'osoby'];

const pobierz = async () => {
  const dane = await api.getPaliwo();
  return { ...dane, tankowania: odNajnowszych(dane.tankowania) };
};

export const usePaliwo = (opcje) => useDaneOkresu({
  klucz: 'paliwo', pobierz, tabele: TABELE,
  onError: (err) => logger.warn('Paliwo', 'Nie udało się pobrać', err), ...opcje,
});
