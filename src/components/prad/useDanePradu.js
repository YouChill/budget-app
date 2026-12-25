import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { logger } from '../../utils/logger';

export const useDanePradu = (klucz, pobierz) =>
  useDaneOkresu({ klucz, pobierz, onError: (err) => logger.warn('Prad', `Nie udało się pobrać: ${klucz}`, err) });
