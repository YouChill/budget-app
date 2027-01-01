import { useRef } from 'react';
import * as api from '../../services/paliwo';
import { formatCurrency } from '../../utils/calculations';
import Button from '../Button';
import { useZapis } from '../oszczednosci/useZapis';
import { dataPl, liczba } from '../prad/format';
import { Karta, Szczegoly } from '../prad/wspolne';
import { BLEDY_LACZENIA, kwotaWydatku } from './laczenie';

const opisTankowania = (t) => `${dataPl(t.data)}, ${liczba(t.litry, 2)} l${t.kwota_paragonu ? `, ${formatCurrency(t.kwota_paragonu)}` : ''}`;
const NIC = () => {};

/** Pewne pary do połączenia jednym kliknięciem oraz to, co zostało po obu stronach. */
export default function Laczenie({ pary, tankowania, wydatki, onWybierz, onZmiana }) {
  const zapis = useZapis({ onZamknij: NIC, onZmiana, bledy: BLEDY_LACZENIA, modul: 'Paliwo' });
  const ref = useRef(null);
  const polacz = (tankowanie, wydatek) => zapis.wykonaj(async (autor) => {
    await api.polaczZWydatkiem(tankowanie.id, wydatek.id, autor);
    // Przycisk zniknie razem z parą. Fokusu z okna otwartego w międzyczasie nie zabieramy.
    const { activeElement } = document;
    if (activeElement === document.body || ref.current?.contains(activeElement)) ref.current?.focus();
  }, 'Tankowanie połączone z wydatkiem');
  // Karta znika sama, ale nie z komunikatem o błędzie, który zmienił listę.
  if (!pary.length && !tankowania.length && !wydatki.length && !zapis.blad) {
    // Pusty element trzyma fokus po połączeniu ostatniej pary.
    return <div ref={ref} tabIndex={-1} className="sr-only" />;
  }
  const wybierz = (tankowanie) => {
    zapis.setBlad(null); // dotyczył próby z karty
    onWybierz(tankowanie);
  };
  return (
    <div ref={ref} tabIndex={-1} role="group" aria-label="Połącz z wydatkami" className="outline-none">
      <Karta tytul="Połącz z wydatkami" opis="Połączenie pozwala policzyć koszt kilometra. Nie zmienia kwot ani liczby wydatków.">
        {zapis.blad && <p role="alert" className="mb-3 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">{zapis.blad}</p>}
        {pary.length > 0 && (
          <ul aria-label="Pasujące pary" className="divide-y divide-gray-100">
            {pary.map(({ tankowanie, wydatek }) => (
              <li key={tankowanie.id} className="py-3 flex items-center justify-between gap-3">
                <div className="min-w-0 text-sm">
                  <p className="font-medium text-gray-800">Tankowanie: {opisTankowania(tankowanie)}</p>
                  <p className="text-gray-600 break-words">Wydatek: {dataPl(wydatek.data)}, {kwotaWydatku(wydatek)}{wydatek.komentarz && `, ${wydatek.komentarz}`}</p>
                </div>
                <div className="shrink-0 flex flex-col items-center">
                  <Button variant="secondary" disabled={zapis.trwa} onClick={() => polacz(tankowanie, wydatek)}
                    aria-label={`Połącz: ${opisTankowania(tankowanie)}`} className="min-h-11">Połącz</Button>
                  <button disabled={zapis.trwa} onClick={() => wybierz(tankowanie)} aria-label={`Wybierz inny wydatek: ${opisTankowania(tankowanie)}`}
                    className="min-h-11 px-2 text-sm font-medium text-indigo-700 hover:underline disabled:opacity-50">Wybierz inny</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!pary.length && <p className="text-sm text-gray-600">Nie ma teraz par, które na pewno do siebie pasują.</p>}
        {tankowania.length > 0 && (
          <Szczegoly tytul={`Tankowania bez wydatku (${tankowania.length})`}>
            <ul className="divide-y divide-gray-100">
              {tankowania.map(({ tankowanie, kandydaci }) => (
                <li key={tankowanie.id} className="py-1 flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 text-gray-800">{opisTankowania(tankowanie)}
                    {kandydaci.length > 0 && <span className="block text-gray-500">pasujące wydatki: {kandydaci.length}</span>}
                  </span>
                  <button onClick={() => wybierz(tankowanie)} aria-label={`Wybierz wydatek: ${opisTankowania(tankowanie)}`}
                    className="shrink-0 min-h-11 px-2 font-medium text-indigo-700 hover:underline">Wybierz wydatek</button>
                </li>
              ))}
            </ul>
          </Szczegoly>
        )}
        {wydatki.length > 0 && (
          <Szczegoly tytul={`Wydatki na paliwo bez tankowania (${wydatki.length})`}>
            <p className="text-xs text-gray-500">Od pierwszego wpisanego tankowania.</p>
            <ul className="divide-y divide-gray-100">
              {wydatki.map(w => (
                <li key={w.id} className="py-2 flex items-start justify-between gap-2 text-sm">
                  <span className="min-w-0 text-gray-800 break-words">{dataPl(w.data)}{w.komentarz && <span className="text-gray-500">, {w.komentarz}</span>}</span>
                  <span className="shrink-0 font-medium text-gray-800 tabular-nums">{formatCurrency(w.kwota)}</span>
                </li>
              ))}
            </ul>
          </Szczegoly>
        )}
      </Karta>
    </div>
  );
}
