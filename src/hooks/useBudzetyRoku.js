import * as api from '../services/api';
import { logger } from '../utils/logger';
import { useDaneOkresu } from './useDaneOkresu';

const BRAK = [];

// Wszystkie budżety roku — do widoku zarządzania budżetami.
export function useBudzetyRoku(rok) {
  const { dane, isLoading, blad, refresh } = useDaneOkresu({
    klucz: rok,
    pobierz: () => api.getAllBudgetsForYear(rok),
    onError: (err) => logger.warn('Budgets', 'Nie udało się pobrać budżetów rocznych', err),
    tabele: ['budzety'],
  });

  return { budzety: Array.isArray(dane) ? dane : BRAK, isLoading, blad, refresh };
}
