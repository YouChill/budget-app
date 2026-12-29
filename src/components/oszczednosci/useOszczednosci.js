import * as api from '../../services/oszczednosci';
import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { logger } from '../../utils/logger';

const TABELE = ['oszczednosci'];

export const useOszczednosci = (opcje) => useDaneOkresu({
  klucz: 'oszczednosci', pobierz: api.getOszczednosci, tabele: TABELE,
  onError: (err) => logger.warn('Oszczednosci', 'Nie udało się pobrać', err), ...opcje,
});
