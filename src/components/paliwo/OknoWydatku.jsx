import { useState } from 'react';
import * as api from '../../services/paliwo';
import { useDaneOkresu } from '../../hooks/useDaneOkresu';
import { formatCurrency } from '../../utils/calculations';
import { logger } from '../../utils/logger';
import Button from '../Button';
import ModalShell from '../ModalShell';
import { useZapis } from '../oszczednosci/useZapis';
import { dataPl, liczba } from '../prad/format';
import { Stan } from '../prad/wspolne';
import { BLEDY_LACZENIA, OKNO_RECZNE, naPaliwo, przesunDni, wedlugTrafnosci } from './laczenie';

const Roznica = ({ t, w }) => {
  if (!t.kwota_paragonu) return 'Tankowanie nie ma kwoty, więc do kosztu kilometra policzymy cały wydatek. Jeśli obejmuje też inne zakupy, dopisz najpierw kwotę za paliwo.';
  if (w.kwota === t.kwota_paragonu) return null;
  return `Kwoty się różnią. Do kosztu kilometra policzymy ${formatCurrency(t.kwota_paragonu)} z tankowania, a w sumach wydatków zostanie ${formatCurrency(w.kwota)}.`;
};

function Wybor({ t, polaczone, zapis }) {
  const [od, doDnia] = [przesunDni(t.data, -OKNO_RECZNE.przed), przesunDni(t.data, OKNO_RECZNE.po)];
  const zapytanie = useDaneOkresu({
    klucz: t.id, pobierz: () => api.getWydatkiOkresu(od, doDnia),
    onError: (err) => logger.warn('Paliwo', 'Nie udało się pobrać wydatków', err),
  });
  const [wybrany, setWybrany] = useState(null);
  return (
    <>
      <div className="px-6 py-2 space-y-3 overflow-y-auto">
        <p className="text-sm text-gray-600">Wydatki od {dataPl(od)} do {dataPl(doDnia)}, najpierw najbardziej pasujące.</p>
        <Stan zapytanie={zapytanie} czego="wydatków">
          {(wydatki) => {
            const lista = wedlugTrafnosci(wydatki.filter(w => !polaczone.has(w.id)), t);
            if (!lista.length) return <p className="text-sm text-gray-600">W tych dniach nie ma wydatku do połączenia.</p>;
            return (
              <fieldset className="divide-y divide-gray-100">
                <legend className="sr-only">Wydatek</legend>
                {lista.map(w => (
                  <label key={w.id} className="flex items-start gap-3 min-h-11 py-2 text-sm">
                    <input type="radio" name="wydatek" checked={wybrany?.id === w.id} onChange={() => setWybrany(w)} className="mt-0.5 h-5 w-5 shrink-0 accent-indigo-600" />
                    <span className="min-w-0 flex-1 text-gray-800 break-words">{dataPl(w.data)}
                      <span className="block text-gray-500">{[naPaliwo(w) ? 'Paliwo' : w.podkategoria || w.kategoria, w.komentarz].filter(Boolean).join(', ')}</span>
                    </span>
                    <span className="shrink-0 font-medium text-gray-800 tabular-nums">{formatCurrency(w.kwota)}</span>
                  </label>
                ))}
              </fieldset>
            );
          }}
        </Stan>
        {wybrany && <p role="status" className="text-sm text-gray-600"><Roznica t={t} w={wybrany} />{!naPaliwo(wybrany) && ' Ten wydatek jest w innej kategorii. Po połączeniu doliczymy go w całości do kosztu paliwa w tym module, a w Miesiącu i Roku nic się nie zmieni.'}</p>}
      </div>
      <Stopka zapis={zapis}>
        <Button className="min-h-11" disabled={zapis.trwa || !wybrany}
          onClick={() => zapis.wykonaj((autor) => api.polaczZWydatkiem(t.id, wybrany.id, autor), 'Tankowanie połączone z wydatkiem')}>
          {zapis.trwa ? 'Zapisywanie…' : 'Połącz'}
        </Button>
      </Stopka>
    </>
  );
}

const Stopka = ({ zapis, children }) => (
  <div className="px-6 pb-6 pt-3 space-y-3">
    {zapis.blad && <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">{zapis.blad}</p>}
    <div className="flex items-center justify-end gap-2">
      <Button variant="secondary" className="min-h-11" disabled={zapis.trwa} onClick={zapis.zamknij}>Anuluj</Button>
      {children}
    </div>
  </div>
);

/** Ręczne połączenie tankowania z wydatkiem albo rozłączenie. `polaczone` to id wydatków już zajętych. */
export default function OknoWydatku({ tankowanie, polaczone, onZamknij, onZmiana }) {
  const [t] = useState(tankowanie); // lista pod oknem odświeża się w trakcie
  const zapis = useZapis({ onZamknij, onZmiana, bledy: BLEDY_LACZENIA, modul: 'Paliwo' });
  return (
    <ModalShell onClose={zapis.zamknij} labelId="wydatek-tytul">
      <div className="px-6 pt-6 pb-2">
        <h2 id="wydatek-tytul" className="text-lg font-semibold text-gray-800">{t.transakcja_id ? 'Połączony wydatek' : 'Wybierz wydatek'}</h2>
        <p className="mt-1 text-sm text-gray-500">Tankowanie z {dataPl(t.data)}: {liczba(t.litry, 2)} l{t.kwota_paragonu ? `, ${formatCurrency(t.kwota_paragonu)}` : ''}</p>
      </div>
      {t.transakcja_id ? (
        <>
          <div className="px-6 py-2 space-y-2 text-sm text-gray-600">
            {t.wydatek_kwota != null && <p>Wydatek: {formatCurrency(t.wydatek_kwota)}{t.wydatek_data && `, ${dataPl(t.wydatek_data)}`}.</p>}
            <p>Rozłączenie nie usuwa ani wydatku, ani tankowania.</p>
          </div>
          <Stopka zapis={zapis}>
            <Button className="min-h-11" disabled={zapis.trwa}
              onClick={() => zapis.wykonaj((autor) => api.rozlaczWydatek(t.id, t.transakcja_id, autor), 'Tankowanie rozłączone')}>
              {zapis.trwa ? 'Zapisywanie…' : 'Rozłącz'}
            </Button>
          </Stopka>
        </>
      ) : <Wybor t={t} polaczone={polaczone} zapis={zapis} />}
    </ModalShell>
  );
}
