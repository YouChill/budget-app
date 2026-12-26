import * as api from '../services/api';
import { logger } from '../utils/logger';
import { useDaneOkresu } from './useDaneOkresu';

const iso = (rok, miesiac, dzien) =>
  `${rok}-${String(miesiac).padStart(2, '0')}-${String(dzien).padStart(2, '0')}`;

/**
 * Liczniki kolejki importu (#132): wszystkie operacje w statusie 'nowy'
 * (pozycja w pasku) i te z oglądanego miesiąca (baner „sumy są
 * niepełne"). null = baza bez migracji kolejki, offline albo jeszcze nie
 * pobrano (licznik miesiąca — dla tego miesiąca). `blad`: ostatnie pobranie się
 * nie udało, więc nie wiadomo, czy sumy są pełne (#239).
 */
export function useKolejkaLicznik({ month, year, enabled = true }) {
  const { dane, ostatnie, blad, refresh } = useDaneOkresu({
    klucz: `${year}-${month}`,
    pobierz: async () => {
      const ostatni = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const [wszystkie, wMiesiacu] = await Promise.all([
        api.getLicznikKolejki(),
        api.getLicznikKolejki({ od: iso(year, month, 1), do: iso(year, month, ostatni) }),
      ]);
      return { wszystkie, wMiesiacu };
    },
    onError: (err) => logger.warn('useKolejkaLicznik', 'Nie udało się pobrać licznika kolejki', err),
    tabele: ['transakcje_dowody'],
    enabled,
  });

  // Licznik całej kolejki nie zależy od miesiąca, więc nie znika przy zmianie.
  return { wszystkie: ostatnie?.wszystkie ?? null, wMiesiacu: dane?.wMiesiacu ?? null, blad, refresh };
}
