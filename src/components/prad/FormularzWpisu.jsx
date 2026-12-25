import { useState } from 'react';
import * as api from '../../services/energia';
import { useToast } from '../../contexts/ToastContext';
import { logger } from '../../utils/logger';
import Button from '../Button';
import ConfirmDialog from '../ConfirmDialog';
import ModalShell from '../ModalShell';
import { liczbaZPola } from './obliczenia';

const POLE = 'mt-1 block w-full min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-base text-gray-800';

const doPola = (wartosc, typ) => (wartosc == null ? '' : typ === 'liczba' ? String(wartosc).replace('.', ',') : String(wartosc));

function Pole({ pole, wartosc, onZmiana }) {
  const { etykieta, typ = 'text', opcje, wymagane, pomoc, ujemna } = pole;
  const wspolne = { value: wartosc, onChange: (e) => onZmiana(e.target.value), required: wymagane, className: POLE };
  return (
    <label className="block text-sm font-medium text-gray-700">
      {etykieta}{!wymagane && <span className="font-normal text-gray-500"> (opcjonalnie)</span>}
      {opcje ? <select {...wspolne}>{Object.entries(opcje).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>)}</select>
        : typ === 'dlugi' ? <textarea rows={3} {...wspolne} />
          // Klawiatura numeryczna iPhone'a nie ma minusa, więc korekty dostają zwykłą.
          : typ === 'liczba' ? <input type="text" inputMode={ujemna ? undefined : 'decimal'} {...wspolne} />
            : <input type={typ} {...wspolne} />}
      {pomoc && <span className="mt-1 block text-xs font-normal text-gray-500">{pomoc}</span>}
    </label>
  );
}

const KOMUNIKATY = { BRAK_WPISU: 'Tego wpisu już nie ma. Mógł zostać usunięty na innym urządzeniu.' };

/**
 * Dodawanie, edycja i usuwanie wpisu. `pola`: [{ nazwa, etykieta, typ, opcje,
 * wymagane, pomoc, ujemna }]; `sprawdz(wartosci)` zwraca komunikat błędu albo null;
 * `doBazy(wartosci)` zamienia wartości na kolumny; `bledy`: kod błędu bazy → komunikat.
 */
export default function FormularzWpisu({ tabela, tytul, id = null, poczatkowe, pola, sprawdz, doBazy = (w) => w, bledy = {}, onZamknij, onZapisane }) {
  const { addToast } = useToast();
  const [teksty, setTeksty] = useState(() => Object.fromEntries(pola.map(p => [p.nazwa, doPola(poczatkowe[p.nazwa], p.typ)])));
  const [blad, setBlad] = useState(null);
  const [trwa, setTrwa] = useState(false);
  const [pytaOUsuniecie, setPytaOUsuniecie] = useState(false);

  const wykonaj = async (operacja, potwierdzenie) => {
    setTrwa(true);
    setBlad(null);
    try {
      await operacja();
    } catch (err) {
      logger.warn('Prad', `Nie udało się zapisać: ${tabela}`, err);
      setBlad(bledy[err?.code] ?? KOMUNIKATY[err?.code] ?? 'Nie udało się zapisać. Sprawdź połączenie i spróbuj ponownie.');
      setTrwa(false);
      return;
    }
    addToast(potwierdzenie);
    onZapisane();
  };

  const zapisz = (e) => {
    e.preventDefault();
    const wartosci = {};
    for (const { nazwa, etykieta, typ, ujemna, wymagane } of pola) {
      const tekst = teksty[nazwa].trim();
      if (wymagane && tekst === '') return setBlad(`Uzupełnij pole „${etykieta}”.`);
      wartosci[nazwa] = typ === 'liczba' ? liczbaZPola(tekst) : tekst || null;
      if (Number.isNaN(wartosci[nazwa])) return setBlad(`W polu „${etykieta}” wpisz liczbę.`);
      if (typ === 'liczba' && !ujemna && wartosci[nazwa] < 0) return setBlad(`Pole „${etykieta}” nie może być ujemne.`);
    }
    const problem = sprawdz?.(wartosci);
    if (problem) return setBlad(problem);
    return wykonaj(() => api.zapiszWpis(tabela, doBazy(wartosci), id), id ? 'Zmiany zapisane' : 'Wpis dodany');
  };

  return (
    <ModalShell onClose={onZamknij} labelId="wpis-tytul">
      <form onSubmit={zapisz} noValidate className="flex flex-col min-h-0">
        <h2 id="wpis-tytul" className="px-6 pt-6 pb-2 text-lg font-semibold text-gray-800">{tytul}</h2>
        <div className="px-6 py-2 space-y-4 overflow-y-auto">
          {pola.map(p => <Pole key={p.nazwa} pole={p} wartosc={teksty[p.nazwa]} onZmiana={(v) => setTeksty(t => ({ ...t, [p.nazwa]: v }))} />)}
        </div>
        <div className="px-6 pb-6 pt-3 space-y-3">
          {blad && <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">{blad}</p>}
          <div className="flex items-center gap-2">
            {id && <button type="button" disabled={trwa} onClick={() => setPytaOUsuniecie(true)} className="min-h-11 px-2 text-sm font-medium text-rose-600 hover:underline disabled:opacity-50">Usuń</button>}
            <Button type="button" variant="secondary" className="ml-auto min-h-11" onClick={onZamknij}>Anuluj</Button>
            <Button type="submit" className="min-h-11" disabled={trwa}>{trwa ? 'Zapisywanie…' : 'Zapisz'}</Button>
          </div>
        </div>
      </form>
      {pytaOUsuniecie && (
        <ConfirmDialog title="Usunąć ten wpis?" message="Tej operacji nie można cofnąć."
          onCancel={() => setPytaOUsuniecie(false)}
          onConfirm={() => { setPytaOUsuniecie(false); wykonaj(() => api.usunWpis(tabela, id), 'Wpis usunięty'); }} />
      )}
    </ModalShell>
  );
}

export const PrzyciskEdycji = ({ opis, onClick }) => (
  <button onClick={onClick} aria-label={`Edytuj: ${opis}`} className="shrink-0 min-h-11 px-2 text-sm font-medium text-indigo-700 hover:underline">Edytuj</button>
);
