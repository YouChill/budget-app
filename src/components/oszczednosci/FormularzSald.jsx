import { useState } from 'react';
import * as api from '../../services/oszczednosci';
import { useToast } from '../../contexts/ToastContext';
import { formatCurrency } from '../../utils/calculations';
import { liczbaZPola } from '../prad/obliczenia';
import { miesiacRok } from '../prad/format';
import { istniejeW, miesiaceWstecz, przesun, saldoDo } from './obliczenia';
import { Okno, POLE } from './okno';
import { useZapis } from './useZapis';

const LATA_WSTECZ = 10;
const doPola = (saldo) => String(saldo).replace('.', ',');
const klucz = (miesiac, kontoId) => `${miesiac} ${kontoId}`;
const BLEDY = { 23503: 'Jednego z tych kont już nie ma. Mogło zostać usunięte na innym urządzeniu. Zamknij okno i spróbuj jeszcze raz.' };

/**
 * Salda wszystkich kont za jeden miesiąc. Po zmianie miesiąca wpisane kwoty zostają
 * i zapisują się razem, więc zaległe miesiące można uzupełnić za jednym razem.
 * Zapisują się tylko pola zmienione od otwarcia okna.
 */
export default function FormularzSald({ konta, salda, miesiacStartowy, biezacy, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const zapis = useZapis({ onZamknij, onZmiana, bledy: BLEDY });
  // Lista pod oknem odświeża się w trakcie: porównujemy ze stanem z chwili otwarcia.
  const [naStarcie] = useState(() => new Map(salda.map(s => [klucz(s.miesiac, s.konto_id), doPola(s.saldo)])));
  const [miesiac, setMiesiac] = useState(miesiacStartowy);
  const [teksty, setTeksty] = useState({});
  // Po próbie o nieznanym wyniku w bazie może być już nowa kwota, więc wysyłamy także przywrócone.
  const [wyslane, setWyslane] = useState([]);

  const wartosc = (k) => teksty[k] ?? naStarcie.get(k) ?? '';
  const zmienione = Object.keys(teksty).filter(k => teksty[k].trim() !== (naStarcie.get(k) ?? '') || wyslane.includes(k));
  const inneMiesiace = [...new Set(zmienione.map(k => k.split(' ')[0]))].filter(m => m !== miesiac).sort();
  const widoczne = konta.filter(k => istniejeW(k, miesiac));
  const od = [przesun(biezacy, -12 * LATA_WSTECZ), salda[0]?.miesiac ?? biezacy].sort()[0];

  const zapisz = () => {
    const zmiany = [];
    for (const k of zmienione) {
      const [m, konto_id] = k.split(' ');
      const saldo = liczbaZPola(teksty[k]);
      const gdzie = `${konta.find(x => x.id === konto_id).nazwa}, ${miesiacRok(m)}`;
      if (Number.isNaN(saldo)) return zapis.setBlad(`${gdzie}: wpisz kwotę, np. 1234,56.`);
      if (saldo < 0) return zapis.setBlad(`${gdzie}: saldo nie może być ujemne.`);
      zmiany.push({ konto_id, miesiac: m, saldo });
    }
    if (!zmiany.length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    setWyslane(zmienione);
    return zapis.wykonaj((autor) => api.zapiszSalda(zmiany, autor), 'Salda zapisane');
  };

  return (
    <Okno tytul="Salda za miesiąc" opis="Wpisz stan na koniec miesiąca. Puste pole oznacza brak salda, a nie zero."
      zapis={zapis} onSubmit={zapisz} onAnuluj={onZamknij}>
      <label className="block text-sm font-medium text-gray-700">
        Miesiąc
        <select value={miesiac} onChange={(e) => setMiesiac(e.target.value)} className={POLE}>
          {miesiaceWstecz(od, biezacy).map(m => <option key={m} value={m}>{miesiacRok(m)}</option>)}
        </select>
      </label>
      {widoczne.map(({ id, nazwa }) => {
        const k = klucz(miesiac, id);
        const poprzednie = saldoDo(salda, id, przesun(miesiac, -1));
        const ustaw = (v) => setTeksty(t => ({ ...t, [k]: v }));
        return (
          <div key={id}>
            <label className="block text-sm font-medium text-gray-700 break-words">
              {nazwa}
              <input type="text" inputMode="decimal" autoComplete="off" value={wartosc(k)} onChange={(e) => ustaw(e.target.value)} className={POLE} />
            </label>
            {poprzednie && (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-xs text-gray-500">
                <span>Poprzednio: {formatCurrency(poprzednie.saldo)} ({miesiacRok(poprzednie.miesiac)})</span>
                {wartosc(k) === '' && (
                  <button type="button" onClick={() => ustaw(doPola(poprzednie.saldo))} aria-label={`Bez zmian: ${nazwa}`}
                    className="min-h-11 text-sm font-medium text-indigo-700 hover:underline">Bez zmian</button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {!widoczne.length && <p className="text-sm text-gray-600">W tym miesiącu nie było otwartych kont.</p>}
      {inneMiesiace.length > 0 && (
        <p className="text-sm text-gray-600">Zapiszą się też zmiany za: {inneMiesiace.map(miesiacRok).join(', ')}.</p>
      )}
    </Okno>
  );
}
