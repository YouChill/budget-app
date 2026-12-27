import * as api from '../services/api';
import { logger } from '../utils/logger';
import { useDaneOkresu } from './useDaneOkresu';

const BRAK = [];

export function useBudgets({ month, year, enabled = true }) {
  const { dane, isLoading, blad, refresh } = useDaneOkresu({
    klucz: `${year}-${month}`,
    pobierz: () => api.getBudgets(month, year),
    onError: (err) => logger.warn('useBudgets', 'Nie udało się pobrać budżetów', err),
    tabele: ['budzety'],
    enabled,
  });

  // Bez `wczytane` pusta lista nie znaczy, że limitów nie ma.
  return { budgets: Array.isArray(dane) ? dane : BRAK, wczytane: dane !== undefined, isLoading, blad, refresh };
}
