import * as api from '../../services/media';
import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { logger } from '../../utils/logger';

// Koszty są z wydatków, a „czeka na bank” ze zobowiązań, więc ich zmiana też odświeża.
const TABELE = ['media', 'transakcje', 'zobowiazania', 'osoby'];

/** `rodzaje`: stała tablica, np. ['gaz']. */
export const useMedia = (rodzaje, opcje) => useDaneOkresu({
  klucz: rodzaje.join(), pobierz: () => api.getMedia(rodzaje), tabele: TABELE,
  onError: (err) => logger.warn('Media', 'Nie udało się pobrać', err), ...opcje,
});
