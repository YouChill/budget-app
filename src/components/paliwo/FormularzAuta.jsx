import { useRef, useState } from 'react';
import * as api from '../../services/paliwo';
import { useToast } from '../../contexts/ToastContext';
import ConfirmDialog from '../ConfirmDialog';
import { Okno, POLE } from '../oszczednosci/okno';
import { useZapis } from '../oszczednosci/useZapis';
import { PALIWA } from './obliczenia';

const BLEDY = {
  23505: 'Jest już używane auto o tej nazwie.',
  23503: 'To auto ma już tankowania, więc nie da się go usunąć. Możesz wpisać datę końca używania.',
  BRAK_WPISU: 'Tego auta już nie ma. Mogło zostać usunięte na innym urządzeniu.',
};

/** Nowe auto albo zmiana istniejącego; usunąć da się tylko auto bez tankowań. */
export default function FormularzAuta({ auto, kolejnosc, maTankowania, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const zapis = useZapis({ onZamknij, onZmiana, bledy: BLEDY, modul: 'Paliwo', odrzucone: 'Baza odrzuciła te wartości. Sprawdź datę.' });
  const [poczatkowe] = useState(() => ({ nazwa: auto?.nazwa ?? '', paliwo: auto?.paliwo ?? 'benzyna', aktywne_do: auto?.aktywne_do ?? '' }));
  const [pola, setPola] = useState(poczatkowe);
  const [pytaOUsuniecie, setPytaOUsuniecie] = useState(false);
  // Id jest stałe, dopóki okno jest otwarte: ponowiony zapis nie doda auta drugi raz.
  const [noweId] = useState(() => (auto ? null : crypto.randomUUID()));
  const bylaProbaRef = useRef(false); // nie wiadomo, co jest w bazie, więc wysyłamy wszystko
  const dataRef = useRef(null);
  const ustaw = (pole) => (e) => setPola(p => ({ ...p, [pole]: e.target.value }));

  const zapisz = () => {
    const nazwa = pola.nazwa.trim();
    if (!nazwa) return zapis.setBlad('Uzupełnij pole „Nazwa”.');
    if (dataRef.current?.validity.badInput) return zapis.setBlad('Dokończ datę w polu „Używane do”.');
    if (!auto) return zapis.wykonaj((autor) => api.dodajAuto(noweId, { nazwa, paliwo: pola.paliwo, kolejnosc }, autor), 'Auto dodane');
    const wszystkie = { nazwa, paliwo: pola.paliwo, aktywne_do: pola.aktywne_do || null };
    const zmiany = Object.fromEntries(Object.entries(wszystkie).filter(([pole, w]) => bylaProbaRef.current || (w ?? '') !== poczatkowe[pole]));
    if (!Object.keys(zmiany).length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    bylaProbaRef.current = true;
    return zapis.wykonaj((autor) => api.zmienAuto(auto.id, zmiany, autor), 'Zmiany zapisane');
  };
  const usun = () => {
    setPytaOUsuniecie(false);
    zapis.wykonaj((autor) => api.usunAuto(auto.id, autor), 'Auto usunięte');
  };

  return (
    <Okno tytul={auto ? 'Auto' : 'Nowe auto'} zapis={zapis} onSubmit={zapisz} onAnuluj={onZamknij}
      akcja={auto && !maTankowania && (
        <button type="button" disabled={zapis.trwa} onClick={() => setPytaOUsuniecie(true)} className="min-h-11 px-2 text-sm font-medium text-rose-600 hover:underline disabled:opacity-50">Usuń</button>
      )}>
      <label className="block text-sm font-medium text-gray-700">
        Nazwa
        <input type="text" value={pola.nazwa} onChange={ustaw('nazwa')} maxLength={80} autoComplete="off" className={POLE} />
        <span className="mt-1 block text-xs font-normal text-gray-500">Bez numeru rejestracyjnego.</span>
      </label>
      <label className="block text-sm font-medium text-gray-700">
        Paliwo
        <select value={pola.paliwo} onChange={ustaw('paliwo')} className={POLE}>
          {Object.entries(PALIWA).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>)}
        </select>
      </label>
      {auto && (
        <label className="block text-sm font-medium text-gray-700">
          Używane do <span className="font-normal text-gray-500">(opcjonalnie)</span>
          <input ref={dataRef} type="date" min="2000-01-01" max="2100-12-31" value={pola.aktywne_do} onChange={ustaw('aktywne_do')} className={POLE} />
          <span className="mt-1 block text-xs font-normal text-gray-500">Puste, jeśli nadal jeździ. Historia tankowań zostaje.</span>
        </label>
      )}
      {pytaOUsuniecie && (
        <ConfirmDialog title="Usunąć to auto?" message="Tej operacji nie można cofnąć." onCancel={() => setPytaOUsuniecie(false)} onConfirm={usun} />
      )}
    </Okno>
  );
}
