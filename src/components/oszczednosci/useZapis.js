import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../contexts/ToastContext';
import { radaPoBledzie } from '../../lib/bladPobrania';
import { wynikNieznany } from '../../lib/limitCzasu';
import { biezacyUzytkownik } from '../../lib/wlasciciel';
import { logger } from '../../utils/logger';

/**
 * Zapis z okna formularza: blokada przycisków, komunikat błędu i odświeżenie listy.
 * `bledy`: kod błędu bazy → komunikat; `czesciowo`: co dopisać, gdy zapisała się tylko część,
 * także gdy los reszty jest nieznany; `poZamknieciu()`: komunikat, gdy okna już nie ma i nie da się ponowić.
 * Takie zapisy można powtarzać, więc po zerwanym połączeniu radzimy spróbować jeszcze raz.
 */
export function useZapis({ onZamknij, onZmiana, bledy = {}, modul = 'Oszczednosci',
  odrzucone = 'Baza odrzuciła te wartości. Sprawdź kwoty i miesiące.', czesciowo = null, poZamknieciu = () => null }) {
  const { addToast } = useToast();
  const [trwa, setTrwa] = useState(false);
  const [blad, setBlad] = useState(null);
  const otwartyRef = useRef(true);
  useEffect(() => {
    otwartyRef.current = true;
    return () => { otwartyRef.current = false; };
  }, []);

  const powod = (err) => bledy[err?.code]
    ?? (/^(22...|23514)$/.test(err?.code ?? '') ? odrzucone : null)
    ?? `${wynikNieznany(err) ? 'Nie wiadomo, czy zmiana dotarła.' : 'Nie udało się zapisać.'} ${radaPoBledzie(err)}`;
  const dopisek = (err) => czesciowo ?? (wynikNieznany(err) ? null : 'Część zmian jest już zapisana.');
  const opisBledu = (err) => [powod(err), err?.czesciowo && dopisek(err)].filter(Boolean).join(' ');

  const wykonaj = async (operacja, potwierdzenie) => {
    const autor = biezacyUzytkownik(); // przed pierwszym await — wpis jest jego
    setTrwa(true);
    setBlad(null);
    try {
      await operacja(autor);
    } catch (err) {
      logger.warn(modul, 'Nie udało się zapisać', err);
      if (biezacyUzytkownik() !== autor) return; // komunikat zobaczyłby ktoś inny
      onZmiana();
      if (otwartyRef.current) {
        setBlad(opisBledu(err));
        setTrwa(false);
      } else {
        addToast(poZamknieciu() ?? opisBledu(err), 'error');
      }
      return;
    }
    if (biezacyUzytkownik() !== autor) return;
    addToast(potwierdzenie);
    onZmiana();
    if (otwartyRef.current) {
      setTrwa(false); // zapis z listy, a nie z okna: nic się nie zamyka
      onZamknij();
    }
  };

  // W trakcie zapisu okno zamyka tylko „wstecz” (jak w FormularzWpisu).
  const zamknij = () => {
    if (trwa && window.history.state?.modal) return;
    onZamknij();
  };
  return { trwa, blad, setBlad, wykonaj, zamknij };
}
