import { useState } from 'react';
import * as api from '../../services/oszczednosci';
import { useToast } from '../../contexts/ToastContext';
import { formatCurrency, roundTo2 } from '../../utils/calculations';
import { liczbaZPola } from '../prad/obliczenia';
import { miesiacRok } from '../prad/format';
import { istniejeW, miesiaceWstecz, przesun, saldoDo } from './obliczenia';
import { Okno, POLE } from './okno';
import { useZapis } from './useZapis';

const LATA_WSTECZ = 10;
const doPola = (saldo) => String(saldo).replace('.', ',');
const klucz = (miesiac, kontoId) => `${miesiac} ${kontoId}`;
const NIEDOSTEPNE = 'Jedno z tych kont usunięto albo zamknięto na innym urządzeniu. Nic nie zapisano. Zapisz jeszcze raz, żeby zachować pozostałe kwoty.';
const BLEDY = {
  23503: NIEDOSTEPNE,
  KONTO_NIEDOSTEPNE: NIEDOSTEPNE,
  ZMIENIONY_OBOK: 'Któreś z tych sald zmieniono na innym urządzeniu. Nic nie zapisano. Zamknij okno i otwórz je jeszcze raz, żeby zobaczyć aktualne kwoty.',
};

/**
 * Salda wszystkich kont za jeden miesiąc. Po zmianie miesiąca wpisane kwoty zostają
 * i zapisują się razem, więc zaległe miesiące można uzupełnić za jednym razem.
 * Zapisują się tylko pola zmienione od otwarcia okna.
 */
export default function FormularzSald({ konta, salda, miesiacStartowy, biezacy, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const zapis = useZapis({ onZamknij, onZmiana, bledy: BLEDY });
  // Lista pod oknem odświeża się w trakcie: porównujemy ze stanem z chwili otwarcia.
  const [naStarcie] = useState(() => new Map(salda.map(s => [klucz(s.miesiac, s.konto_id), s.saldo])));
  const [nazwy] = useState(() => new Map(konta.map(k => [k.id, k.nazwa])));
  const [miesiac, setMiesiac] = useState(miesiacStartowy);
  const [teksty, setTeksty] = useState({});
  // Kwoty z wcześniejszych prób: mogą być już w bazie, więc wysyłamy także przywrócone.
  const [proby, setProby] = useState({}); // klucz → [saldo]

  const wartosc = (k) => teksty[k] ?? (naStarcie.has(k) ? doPola(naStarcie.get(k)) : '');
  const doZapisu = Object.keys(teksty).filter(k => teksty[k].trim() !== (naStarcie.has(k) ? doPola(naStarcie.get(k)) : '') || proby[k]);
  // Konto mogło zniknąć albo zostać zamknięte na innym urządzeniu już po otwarciu okna.
  const dostepne = (k) => {
    const [m, id] = k.split(' ');
    return konta.some(x => x.id === id && istniejeW(x, m));
  };
  const zmienione = doZapisu.filter(dostepne);
  const pominiete = [...new Set(doZapisu.filter(k => !dostepne(k)).map(k => nazwy.get(k.split(' ')[1])))];
  const inneMiesiace = [...new Set(zmienione.map(k => k.split(' ')[0]))].filter(m => m !== miesiac).sort();
  const widoczne = konta.filter(k => istniejeW(k, miesiac));
  const od = [przesun(biezacy, -12 * LATA_WSTECZ), salda[0]?.miesiac ?? biezacy].sort()[0];

  const zapisz = () => {
    const zmiany = [];
    for (const k of zmienione) {
      const [m, konto_id] = k.split(' ');
      const wpisane = liczbaZPola(teksty[k]);
      const saldo = wpisane === null || Number.isNaN(wpisane) ? wpisane : roundTo2(wpisane);
      const gdzie = `${konta.find(x => x.id === konto_id).nazwa}, ${miesiacRok(m)}`;
      if (Number.isNaN(saldo)) return zapis.setBlad(`${gdzie}: wpisz kwotę, np. 1234,56.`);
      if (saldo < 0) return zapis.setBlad(`${gdzie}: saldo nie może być ujemne.`);
      zmiany.push({ konto_id, miesiac: m, saldo, mozliwe: [naStarcie.get(k) ?? null, ...(proby[k] ?? [])] });
    }
    if (!zmiany.length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    setProby(p => ({ ...p, ...Object.fromEntries(zmiany.map(z => [klucz(z.miesiac, z.konto_id), [...(p[klucz(z.miesiac, z.konto_id)] ?? []), z.saldo]])) }));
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
      {pominiete.length > 0 && (
        <p role="status" className="text-sm text-amber-800">Nie zapiszą się kwoty kont usuniętych albo zamkniętych na innym urządzeniu: {pominiete.join(', ')}.</p>
      )}
      {inneMiesiace.length > 0 && (
        <p className="text-sm text-gray-600">Zapiszą się też zmiany za: {inneMiesiace.map(miesiacRok).join(', ')}.</p>
      )}
    </Okno>
  );
}
