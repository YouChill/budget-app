import { useRef, useState } from 'react';
import * as api from '../../services/oszczednosci';
import { useToast } from '../../contexts/ToastContext';
import ConfirmDialog from '../ConfirmDialog';
import { liczbaZPola } from '../prad/obliczenia';
import { miesiacRok } from '../prad/format';
import { OPAKOWANIA, RODZAJE, miesiaceWstecz, przesun } from './obliczenia';
import { Okno, POLE } from './okno';
import { useZapis } from './useZapis';

const BLEDY = {
  23505: 'Jest już otwarte konto o tej nazwie.',
  23503: 'To konto ma już salda, więc nie da się go usunąć. Możesz je zamknąć.',
  BRAK_WPISU: 'Tego konta już nie ma. Mogło zostać usunięte na innym urządzeniu.',
};

const Wybor = ({ etykieta, pomoc, wartosc, onZmiana, children }) => (
  <label className="block text-sm font-medium text-gray-700">
    {etykieta}
    <select value={wartosc} onChange={(e) => onZmiana(e.target.value)} className={POLE}>{children}</select>
    {pomoc && <span className="mt-1 block text-xs font-normal text-gray-500">{pomoc}</span>}
  </label>
);
const Opcje = ({ lista }) => Object.entries(lista).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>);
const OpcjeMiesiecy = ({ lista }) => lista.map(m => <option key={m} value={m}>{miesiacRok(m)}</option>);

/** Nowe konto (razem z pierwszym saldem) albo zmiana istniejącego. `salda` są od najstarszych. */
export default function FormularzKonta({ konto, kolejnosc, salda, miesiacStartowy, biezacy, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const zapis = useZapis({ onZamknij, onZmiana, bledy: BLEDY });
  const [poczatkowe] = useState(() => ({
    nazwa: konto?.nazwa ?? '', rodzaj: konto?.rodzaj ?? 'konto', opakowanie: konto?.opakowanie ?? '', zamkniete_od: konto?.zamkniete_od ?? '',
  }));
  const [pola, setPola] = useState(poczatkowe);
  const [saldo, setSaldo] = useState('');
  const [miesiac, setMiesiac] = useState(miesiacStartowy);
  const [pytaOUsuniecie, setPytaOUsuniecie] = useState(false);
  // Id jest stałe, dopóki okno jest otwarte: ponowiony zapis nie doda konta drugi raz.
  const [noweId] = useState(() => (konto ? null : crypto.randomUUID()));
  // Po nieudanej próbie nie wiadomo, co jest w bazie, więc wysyłamy wszystkie pola.
  const bylaProbaRef = useRef(false);
  const miesiaceProbRef = useRef(new Set()); // pierwsze saldo mogło się już zapisać w innym miesiącu
  const ustaw = (pole) => (v) => setPola(p => ({ ...p, [pole]: v }));

  const jego = konto ? salda.filter(s => s.konto_id === konto.id) : [];
  // Zamknięcie przed pierwszym saldem ukryłoby konto w całej historii.
  const zamknieciaOd = jego.length ? przesun(jego[0].miesiac, 1) : biezacy;
  const zamkniecia = [...new Set([...miesiaceWstecz(zamknieciaOd, przesun(biezacy, 1)), ...(poczatkowe.zamkniete_od ? [poczatkowe.zamkniete_od] : [])])].sort().reverse();
  const pominiete = pola.zamkniete_od ? jego.filter(s => s.miesiac >= pola.zamkniete_od).length : 0;

  const zapisz = () => {
    const nazwa = pola.nazwa.trim();
    if (!nazwa) return zapis.setBlad('Uzupełnij pole „Nazwa”.');
    const rekord = { nazwa, rodzaj: pola.rodzaj, opakowanie: pola.opakowanie || null };
    if (!konto) {
      const kwota = liczbaZPola(saldo);
      if (kwota === null) return zapis.setBlad('Uzupełnij pole „Saldo”. Jeśli konto jest puste, wpisz 0.');
      if (Number.isNaN(kwota)) return zapis.setBlad('W polu „Saldo” wpisz kwotę, np. 1234,56.');
      if (kwota < 0) return zapis.setBlad('Saldo nie może być ujemne.');
      miesiaceProbRef.current.add(miesiac);
      const pierwsze = [...miesiaceProbRef.current].map(m => ({ miesiac: m, saldo: m === miesiac ? kwota : null }));
      return zapis.wykonaj((autor) => api.dodajKonto(noweId, { ...rekord, kolejnosc }, pierwsze, autor), 'Konto dodane');
    }
    const wszystkie = { ...rekord, zamkniete_od: pola.zamkniete_od || null };
    const zmiany = Object.fromEntries(Object.entries(wszystkie).filter(([pole, w]) => bylaProbaRef.current || (w ?? '') !== poczatkowe[pole]));
    if (!Object.keys(zmiany).length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    bylaProbaRef.current = true;
    return zapis.wykonaj((autor) => api.zmienKonto(konto.id, zmiany, autor), 'Zmiany zapisane');
  };

  const usun = () => {
    setPytaOUsuniecie(false);
    zapis.wykonaj((autor) => api.usunKonto(konto.id, autor), 'Konto usunięte');
  };

  return (
    <Okno tytul={konto ? 'Konto' : 'Nowe konto'} zapis={zapis} onSubmit={zapisz} onAnuluj={onZamknij}
      akcja={konto && !jego.length && (
        <button type="button" disabled={zapis.trwa} onClick={() => setPytaOUsuniecie(true)} className="min-h-11 px-2 text-sm font-medium text-rose-600 hover:underline disabled:opacity-50">Usuń</button>
      )}>
      <label className="block text-sm font-medium text-gray-700">
        Nazwa
        <input type="text" value={pola.nazwa} onChange={(e) => ustaw('nazwa')(e.target.value)} maxLength={80} autoComplete="off" className={POLE} />
        <span className="mt-1 block text-xs font-normal text-gray-500">Bez numeru konta.</span>
      </label>
      <Wybor etykieta="Rodzaj" wartosc={pola.rodzaj} onZmiana={ustaw('rodzaj')}><Opcje lista={RODZAJE} /></Wybor>
      <Wybor etykieta="Program emerytalny" wartosc={pola.opakowanie} onZmiana={ustaw('opakowanie')}>
        <option value="">Żaden</option><Opcje lista={OPAKOWANIA} />
      </Wybor>
      {!konto && (
        <>
          <label className="block text-sm font-medium text-gray-700">
            Saldo
            <input type="text" inputMode="decimal" autoComplete="off" value={saldo} onChange={(e) => setSaldo(e.target.value)} className={POLE} />
            <span className="mt-1 block text-xs font-normal text-gray-500">W złotych, także dla złota i akcji.</span>
          </label>
          <Wybor etykieta="Saldo na koniec miesiąca" wartosc={miesiac} onZmiana={setMiesiac}>
            <OpcjeMiesiecy lista={miesiaceWstecz(przesun(biezacy, -120), biezacy)} />
          </Wybor>
        </>
      )}
      {konto && (
        <Wybor etykieta="Zamknięte od" wartosc={pola.zamkniete_od} onZmiana={ustaw('zamkniete_od')}
          pomoc={pominiete > 0
            ? 'Od tego miesiąca są już wpisane salda. Zostaną w bazie, ale nie będą liczone.'
            : 'Pierwszy miesiąc bez tego konta. Wcześniejsza historia zostaje.'}>
          <option value="">Nadal otwarte</option><OpcjeMiesiecy lista={zamkniecia} />
        </Wybor>
      )}
      {pytaOUsuniecie && (
        <ConfirmDialog title="Usunąć to konto?" message="Tej operacji nie można cofnąć." onCancel={() => setPytaOUsuniecie(false)} onConfirm={usun} />
      )}
    </Okno>
  );
}
