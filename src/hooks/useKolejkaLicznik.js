import { useState } from 'react';
import * as api from '../services/api';
import { logger } from '../utils/logger';
import { useDaneOkresu } from './useDaneOkresu';

const iso = (rok, miesiac, dzien) =>
  `${rok}-${String(miesiac).padStart(2, '0')}-${String(dzien).padStart(2, '0')}`;

/**
 * Liczniki kolejki importu (#132): wszystkie operacje w statusie 'nowy'
 * (pozycja w pasku) i te z oglądanego miesiąca (baner „sumy są
 * niepełne"). null = baza bez migracji kolejki, offline albo jeszcze nie
 * pobrano. Licznik miesiąca zostaje z ostatniego udanego pobrania dla tego
 * miesiąca, więc bez sieci wraca razem z nim (#261). `blad`: ostatnie pobranie się
 * nie udało, więc nie wiadomo, czy sumy są pełne (#239).
 */
export function useKolejkaLicznik({ month, year, enabled = true }) {
  const klucz = `${year}-${month}`;
  const { dane, ostatnie, isLoading, blad, refresh } = useDaneOkresu({
    klucz,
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

  const [miesiace, setMiesiace] = useState({});
  if (dane && miesiace[klucz] !== dane.wMiesiacu) setMiesiace({ ...miesiace, [klucz]: dane.wMiesiacu });

  // Licznik całej kolejki nie zależy od miesiąca, więc nie znika przy zmianie.
  return { wszystkie: ostatnie?.wszystkie ?? null, wMiesiacu: (dane ? dane.wMiesiacu : miesiace[klucz]) ?? null, isLoading, blad, refresh };
}
