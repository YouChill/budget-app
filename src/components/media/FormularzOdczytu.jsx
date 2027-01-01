import { useRef, useState } from 'react';
import * as api from '../../services/media';
import { useToast } from '../../contexts/ToastContext';
import { wynikNieznany } from '../../lib/limitCzasu';
import ConfirmDialog from '../ConfirmDialog';
import { Okno } from '../oszczednosci/okno';
import { useZapis } from '../oszczednosci/useZapis';
import { liczbaZPola } from '../prad/obliczenia';
import { ostrzezeniaOdczytu } from './obliczenia';
import { Ostrzezenia, Pole, PrzyciskUsun } from './pola';
import { naTekst, niedokonczona, polaZe, pozaZakresem } from './polaFormularza';

const BLEDY = {
  23505: 'Odczyt z tą datą już jest na liście. Popraw go albo zmień datę.',
  BRAK_WPISU: 'Tego odczytu już nie ma. Mógł zostać usunięty na innym urządzeniu.',
};
const PO_ZAMKNIECIU = 'Nie wiadomo, czy odczyt się zapisał. Sprawdź listę, zanim wpiszesz go jeszcze raz.';

/** Nowy odczyt albo zmiana istniejącego. `odczyty` tego licznika, od najnowszych. */
export default function FormularzOdczytu({ licznik, wpis, odczyty, dzis, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const nieznanyRef = useRef(false);
  const wysylaRef = useRef(false);
  const zamknij = () => {
    if (nieznanyRef.current && !wysylaRef.current) addToast(PO_ZAMKNIECIU, 'error');
    onZamknij();
  };
  const zapis = useZapis({
    onZamknij: zamknij, onZmiana, bledy: BLEDY, modul: 'Media', odrzucone: 'Baza odrzuciła te wartości. Sprawdź datę i stan.',
    poZamknieciu: () => (nieznanyRef.current ? PO_ZAMKNIECIU : null),
  });
  const [poczatkowe] = useState(() => ({ data: wpis?.data ?? dzis, stan_m3: naTekst(wpis?.stan_m3), uwagi: wpis?.uwagi ?? '' }));
  const [pola, setPola] = useState(poczatkowe);
  const [noweId] = useState(() => crypto.randomUUID()); // ponowiony zapis nie doda odczytu drugi raz
  const [pytaOUsuniecie, setPytaOUsuniecie] = useState(false);
  const bylaProbaRef = useRef(false);
  const ramkaRef = useRef(null);
  const pole = polaZe(pola, (nazwa) => (w) => setPola(p => ({ ...p, [nazwa]: w })));

  const wartosci = (z) => ({ data: z.data, stan_m3: liczbaZPola(z.stan_m3), uwagi: z.uwagi.trim() || null });
  const w = wartosci(pola);

  const problem = () => {
    if (niedokonczona(ramkaRef.current) || !w.data) return 'Uzupełnij pole „Data”.';
    if (pozaZakresem(w.data)) return 'W polu „Data” podaj datę od 2000 roku.';
    if (w.data > dzis && w.data !== poczatkowe.data) return 'Data nie może być z przyszłości.';
    if (w.stan_m3 === null) return 'Uzupełnij pole „Stan licznika”.';
    return w.stan_m3 >= 0 ? null : 'W polu „Stan licznika” wpisz liczbę, np. 1234,5.';
  };
  const wyslij = (operacja, potwierdzenie) => zapis.wykonaj(async (autor) => {
    wysylaRef.current = true;
    try {
      await operacja(autor);
      nieznanyRef.current = false;
    } catch (err) {
      if (wynikNieznany(err)) nieznanyRef.current = true;
      throw err;
    } finally {
      wysylaRef.current = false;
    }
  }, potwierdzenie);

  const zapisz = () => {
    const blad = problem();
    if (blad) return zapis.setBlad(blad);
    if (!wpis) return wyslij((autor) => api.dodajOdczyt(noweId, { ...w, licznik }, autor), 'Odczyt dodany');
    const przedtem = wartosci(poczatkowe);
    const zmiany = Object.fromEntries(Object.entries(w).filter(([nazwa, wartosc]) => bylaProbaRef.current || wartosc !== przedtem[nazwa]));
    if (!Object.keys(zmiany).length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    bylaProbaRef.current = true;
    return wyslij((autor) => api.zmienOdczyt(wpis.id, zmiany, autor), 'Zmiany zapisane');
  };

  return (
    <Okno tytul={wpis ? 'Odczyt licznika' : 'Nowy odczyt licznika'} zapis={zapis} onSubmit={zapisz} onAnuluj={zamknij}
      akcja={wpis && <PrzyciskUsun zapis={zapis} onClick={() => setPytaOUsuniecie(true)} />}>
      <div ref={ramkaRef} className="space-y-4">
        <Pole etykieta="Stan licznika, m³" pomoc="Cały stan, a nie zużycie od ostatniego odczytu."><input {...pole.liczba('stan_m3')} /></Pole>
        <Pole etykieta="Data"><input {...pole.data('data')} max={dzis} /></Pole>
        <Pole etykieta="Uwagi" opcjonalne><input maxLength={500} {...pole.tekst('uwagi')} /></Pole>
      </div>
      <Ostrzezenia lista={ostrzezeniaOdczytu({ ...w, id: wpis?.id }, odczyty)} />
      {pytaOUsuniecie && (
        <ConfirmDialog title="Usunąć ten odczyt?" message="Tej operacji nie można cofnąć." onCancel={() => setPytaOUsuniecie(false)}
          onConfirm={() => { setPytaOUsuniecie(false); wyslij((autor) => api.usunOdczyt(wpis.id, autor), 'Odczyt usunięty'); }} />
      )}
    </Okno>
  );
}
