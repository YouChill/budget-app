import * as api from '../services/api';
import { logger } from '../utils/logger';
import { useDaneOkresu } from './useDaneOkresu';

const BRAK = [];

export function useBudgets({ month, year, enabled = true }) {
  const { dane, blad, refresh } = useDaneOkresu({
    klucz: `${year}-${month}`,
    pobierz: () => api.getBudgets(month, year),
    onError: (err) => logger.warn('useBudgets', 'Nie udało się pobrać budżetów', err),
    tabele: ['budzety'],
    enabled,
  });

  return { budgets: Array.isArray(dane) ? dane : BRAK, blad, refresh };
}
