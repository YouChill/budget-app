import { useRef, useState } from 'react';
import * as api from '../../services/energia';
import Button from '../Button';
import FormularzWpisu, { PrzyciskEdycji } from './FormularzWpisu';
import { chwilaZWarszawy, czasWarszawski, zPoprawka } from './obliczenia';
import { dataPl, liczba, zeZnakiem } from './format';
import { useDanePradu } from './useDanePradu';
import { Karta, Stan, Znacznik } from './wspolne';

const KATEGORIE = { krzywa: 'Krzywa grzewcza', obnizenie: 'Obniżenie', cwu: 'CWU', inne: 'Inne' };

const POLA = [
  { nazwa: 'od', etykieta: 'Od kiedy', typ: 'datetime-local', wymagane: true },
  { nazwa: 'do', etykieta: 'Do kiedy', typ: 'datetime-local', pomoc: 'Puste, jeśli ustawienie nadal obowiązuje.' },
  { nazwa: 'kategoria', etykieta: 'Czego dotyczy', opcje: KATEGORIE, wymagane: true },
  { nazwa: 'opis', etykieta: 'Co zmieniono', typ: 'dlugi', wymagane: true },
  { nazwa: 'wynik', etykieta: 'Ocena po czasie', typ: 'dlugi' },
];
const BLEDY = { 23505: 'Jest już wpis tego rodzaju z tą samą datą i godziną.' };
const sprawdz = (w) => (w.do && w.do <= w.od ? 'Koniec musi być później niż początek.' : null);
const doBazy = (w) => ({ ...w, od: chwilaZWarszawy(w.od), do: w.do && chwilaZWarszawy(w.do) });

const chwilaPl = (chwila) => {
  const [data, godzina] = czasWarszawski(chwila).split('T');
  return godzina === '00:00' ? dataPl(data) : `${dataPl(data)}, ${godzina}`;
};

function Efekt({ nazwa, przed, po, zmiana }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{nazwa}</dt>
      <dd>
        {zmiana == null ? <span className="text-sm text-gray-500">za mało danych</span> : (
          <>
            <span className="text-lg font-bold text-gray-800">{zeZnakiem(zmiana, 1)}%</span>
            <span className="block text-xs text-gray-500">{liczba(przed, 1)} → {liczba(po, 1)} kWh na dobę</span>
          </>
        )}
      </dd>
    </div>
  );
}

const parametryPl = (parametry) => Object.entries(parametry ?? {})
  .map(([nazwa, w]) => `${nazwa}: ${typeof w === 'object' ? JSON.stringify(w) : w}`).join(', ');

function Wpis({ z, onEdytuj }) {
  const e = z.efekt;
  return (
    <li className="rounded-2xl bg-white/80 border border-gray-100 shadow-sm p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">
          <Znacznik ton="info">{KATEGORIE[z.kategoria]}</Znacznik>{chwilaPl(z.od)} – {z.do ? chwilaPl(z.do) : 'nadal'}
        </div>
        <PrzyciskEdycji opis={z.opis} onClick={onEdytuj} />
      </div>
      <p className="font-medium text-gray-800 break-words">{z.opis}</p>
      {parametryPl(z.parametry) && <p className="text-sm text-gray-600 break-words">Parametry: {parametryPl(z.parametry)}</p>}
      {e && (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-4">
            <Efekt nazwa="Ogrzewanie" przed={e.ogrzewanie_przed_kwh_dobe} po={e.ogrzewanie_po_kwh_dobe} zmiana={e.ogrzewanie_zmiana_proc} />
            <Efekt nazwa="CWU" przed={e.cwu_przed_kwh_dobe} po={e.cwu_po_kwh_dobe} zmiana={e.cwu_zmiana_proc} />
          </dl>
          {e.ogrzewanie_zmiana_proc == null && (
            <p className="mt-2 text-xs text-gray-500">Dni grzewcze z danymi: {e.ogrzewanie_dni_przed} przed zmianą i {e.ogrzewanie_dni_po} po niej, z {e.okno_dni}.</p>
          )}
          {e.inne_zmiany_w_oknie > 0 && (
            <p className="mt-2 text-xs text-amber-800">W tym samym czasie były inne zmiany ({e.inne_zmiany_w_oknie}), więc efektu nie da się przypisać tylko tej.</p>
          )}
        </>
      )}
      {z.wynik && <p className="mt-2 text-sm text-gray-600 break-words"><span className="font-medium">Ocena:</span> {z.wynik}</p>}
    </li>
  );
}

const NOWY = () => ({ od: czasWarszawski(Date.now()), kategoria: 'krzywa' });
const doFormularza = (z) => ({ ...z, od: czasWarszawski(z.od), do: z.do && czasWarszawski(z.do) });

// Efekt policzono dla poprzedniej daty; nowy przyjdzie z odświeżoną listą.
const bezEfektu = ({ id, zmiany }) => ({ id, zmiany: 'od' in zmiany ? { ...zmiany, efekt: null } : zmiany });

export default function Dziennik() {
  const zapytanie = useDanePradu('dziennik', api.getZmiany);
  const [edytowany, setEdytowany] = useState(null); // {} = nowy wpis
  const dodajRef = useRef(null);
  return (
    <Stan zapytanie={zapytanie}>
      {(zmiany) => (
        <>
          <Karta tytul="Zmiany ustawień pompy" opis="Efekt: 14 dni przed zmianą i po niej, ogrzewanie przeliczone na tę samą temperaturę"
            akcja={<Button ref={dodajRef} onClick={() => setEdytowany({})} className="shrink-0 min-h-11">Dodaj</Button>}>
            {zmiany.length === 0 && <p className="text-sm text-gray-600">Nie ma jeszcze wpisów. Dodaj zmianę, a po dwóch tygodniach zobaczysz jej efekt.</p>}
          </Karta>
          {zmiany.length > 0 && <ul className="space-y-3">{zmiany.map(z => <Wpis key={z.id} z={z} onEdytuj={() => setEdytowany(z)} />)}</ul>}
          {edytowany && (
            <FormularzWpisu tabela="zmiany" tytul={edytowany.id ? 'Zmiana ustawień' : 'Nowa zmiana ustawień'} id={edytowany.id}
              poczatkowe={edytowany.id ? doFormularza(edytowany) : NOWY()} pola={POLA} sprawdz={sprawdz} doBazy={doBazy} bledy={BLEDY}
              onZamknij={() => setEdytowany(null)} onZmiana={(z) => (z ? zapytanie.popraw(lista => zPoprawka(lista, bezEfektu(z))) : zapytanie.refresh())} fokusPoUsunieciu={dodajRef} />
          )}
        </>
      )}
    </Stan>
  );
}
