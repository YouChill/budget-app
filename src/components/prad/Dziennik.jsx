import { useState } from 'react';
import * as api from '../../services/energia';
import { usePobranie } from '../../hooks/usePobranie';
import Button from '../Button';
import ModalShell from '../ModalShell';
import { liczba, okresPl, zeZnakiem } from './format';
import { Karta, Stan, Znacznik } from './wspolne';

const KATEGORIE = { krzywa: 'Krzywa grzewcza', obnizenie: 'Obniżenie', cwu: 'CWU', inne: 'Inne' };
const POLE = 'w-full min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-base text-gray-800';

function Efekt({ nazwa, przed, po, zmiana }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{nazwa}</dt>
      <dd>
        {zmiana == null ? <span className="text-sm text-gray-500">za mało danych</span> : (
          <>
            <span className="text-lg font-bold text-gray-800">{zeZnakiem(zmiana, 1)}%</span>{' '}
            <span className="block text-xs text-gray-500">{liczba(przed, 1)} → {liczba(po, 1)} kWh na dobę</span>
          </>
        )}
      </dd>
    </div>
  );
}

function Wpis({ z }) {
  return (
    <li className="rounded-2xl bg-white/80 border border-gray-100 shadow-sm p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">
        <Znacznik ton="info">{KATEGORIE[z.kategoria]}</Znacznik>{okresPl(z.od, z.do)}
      </div>
      <p className="mt-1 font-medium text-gray-800">{z.opis}</p>
      <dl className="mt-3 grid grid-cols-2 gap-4">
        <Efekt nazwa="Ogrzewanie" przed={z.ogrzewanie_przed_kwh_dobe} po={z.ogrzewanie_po_kwh_dobe} zmiana={z.ogrzewanie_zmiana_proc} />
        <Efekt nazwa="CWU" przed={z.cwu_przed_kwh_dobe} po={z.cwu_po_kwh_dobe} zmiana={z.cwu_zmiana_proc} />
      </dl>
      {z.ogrzewanie_zmiana_proc == null && <p className="mt-2 text-xs text-gray-500">Dni z danymi po zmianie: {z.ogrzewanie_dni_po} z {z.okno_dni}.</p>}
      {z.inne_zmiany_w_oknie > 0 && <p className="mt-2 text-xs text-amber-800">W tym samym czasie były inne zmiany ({z.inne_zmiany_w_oknie}), więc efektu nie da się przypisać tylko tej.</p>}
    </li>
  );
}

function Formularz({ onZamknij, onZapisane }) {
  const [wpis, setWpis] = useState({ od: api.dzis(), kategoria: 'krzywa', opis: '' });
  const [blad, setBlad] = useState(false);
  const pole = (nazwa) => ({ value: wpis[nazwa], onChange: (e) => setWpis({ ...wpis, [nazwa]: e.target.value }), className: POLE, required: true });
  const zapisz = async (e) => {
    e.preventDefault();
    try {
      await api.dodajZmiane(wpis);
      onZapisane();
    } catch {
      setBlad(true);
    }
  };
  return (
    <ModalShell onClose={onZamknij} labelId="zmiana-tytul">
      <form onSubmit={zapisz} className="p-6 space-y-4 overflow-y-auto">
        <h2 id="zmiana-tytul" className="text-lg font-semibold text-gray-800">Nowa zmiana ustawień</h2>
        <label className="block text-sm text-gray-600">Od kiedy<input type="date" {...pole('od')} /></label>
        <label className="block text-sm text-gray-600">Czego dotyczy
          <select {...pole('kategoria')}>{Object.entries(KATEGORIE).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>)}</select>
        </label>
        <label className="block text-sm text-gray-600">Co zmieniono<textarea rows={3} {...pole('opis')} /></label>
        {blad && <p role="alert" className="text-sm text-rose-700">Nie udało się zapisać. Spróbuj ponownie.</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onZamknij}>Anuluj</Button>
          <Button type="submit">Zapisz</Button>
        </div>
      </form>
    </ModalShell>
  );
}

export default function Dziennik() {
  const zapytanie = usePobranie('dziennik', api.getZmiany);
  const [dodawanie, setDodawanie] = useState(false);
  return (
    <Stan zapytanie={zapytanie}>
      {(zmiany) => (
        <>
          <Karta tytul="Zmiany ustawień pompy" opis="Efekt: 14 dni przed zmianą i po niej, przeliczone na tę samą temperaturę"
            akcja={<Button onClick={() => setDodawanie(true)} className="shrink-0 min-h-11">Dodaj</Button>} />
          <ul className="space-y-3">{zmiany.map(z => <Wpis key={z.zmiana_id} z={z} />)}</ul>
          {dodawanie && <Formularz onZamknij={() => setDodawanie(false)} onZapisane={() => { setDodawanie(false); zapytanie.refresh(); }} />}
        </>
      )}
    </Stan>
  );
}
