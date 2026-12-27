import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { logger } from '../../utils/logger';

/** `opcje` jak w useDaneOkresu, np. `enabled`, `tabele`. */
export const useDanePradu = (klucz, pobierz, opcje) =>
  useDaneOkresu({ klucz, pobierz, onError: (err) => logger.warn('Prad', `Nie udało się pobrać: ${klucz}`, err), ...opcje });
