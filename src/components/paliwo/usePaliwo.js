import * as api from '../../services/paliwo';
import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { logger } from '../../utils/logger';

// Koszty są z wydatków, więc zmiana transakcji też odświeża.
const TABELE = ['paliwo', 'transakcje', 'osoby'];

export const usePaliwo = (opcje) => useDaneOkresu({
  klucz: 'paliwo', pobierz: api.getPaliwo, tabele: TABELE,
  onError: (err) => logger.warn('Paliwo', 'Nie udało się pobrać', err), ...opcje,
});
