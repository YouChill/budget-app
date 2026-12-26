import { useEffect, useState } from 'react';
import * as api from '../services/api';

// Lata, w których są transakcje. null = nie wiadomo (jeszcze nie pobrano, błąd,
// brak sieci): nie wolno wtedy blokować przejścia do poprzednich lat (#238).
export function useAvailableYears({ enabled = true } = {}) {
  const [availableYears, setAvailableYears] = useState(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api.getAvailableYears()
      .then(years => {
        if (!cancelled) setAvailableYears(years);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return availableYears;
}
