import { useEffect, useRef, useState } from 'react';
import * as api from '../../services/energia';
import { useToast } from '../../contexts/ToastContext';
import { LIMIT_CZASU } from '../../lib/limitCzasu';
import { radaPo401 } from '../../lib/bladPobrania';
import { biezacyUzytkownik } from '../../lib/wlasciciel';
import { logger } from '../../utils/logger';
import Button from '../Button';
import ConfirmDialog from '../ConfirmDialog';
import ModalShell from '../ModalShell';
import { liczbaZPola } from './obliczenia';

const POLE = 'mt-1 block w-full min-h-11 rounded-xl border border-gray-300 bg-white px-3 py-2 text-base text-gray-800';

const DATY = { date: ['2000-01-01', '2100-12-31'], 'datetime-local': ['2000-01-01T00:00', '2100-12-31T23:59'] };
const zlyRok = (data) => !/^(20\d\d|2100)-/.test(data);

const doPola = (wartosc, typ) => (wartosc == null ? '' : typ === 'liczba' ? String(wartosc).replace('.', ',') : String(wartosc));

function Pole({ pole, wartosc, onZmiana }) {
  const { nazwa: name, etykieta, typ = 'text', opcje, wymagane, pomoc, ujemna } = pole;
  const wspolne = { name, value: wartosc, onChange: (e) => onZmiana(e.target.value), required: wymagane, className: POLE };
  return (
    <label className="block text-sm font-medium text-gray-700">
      {etykieta}{!wymagane && <span className="font-normal text-gray-500"> (opcjonalnie)</span>}
      {opcje ? <select {...wspolne}>{Object.entries(opcje).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>)}</select>
        : typ === 'dlugi' ? <textarea rows={3} {...wspolne} />
          // Klawiatura numeryczna iPhone'a nie ma minusa, więc korekty dostają zwykłą.
          : typ === 'liczba' ? <input type="text" inputMode={ujemna ? undefined : 'decimal'} {...wspolne} />
            : <input type={typ} min={DATY[typ]?.[0]} max={DATY[typ]?.[1]} {...wspolne} />}
      {pomoc && <span className="mt-1 block text-xs font-normal text-gray-500">{pomoc}</span>}
    </label>
  );
}

// Kody PostgreSQL: 22xxx – wartość spoza zakresu lub formatu, 23514 – warunek tabeli.
const odrzucone = (err) => err instanceof RangeError || /^(22...|23514)$/.test(err?.code ?? '');
const nieaktualnaLista = (err) => ['23505', 'BRAK_WPISU', LIMIT_CZASU].includes(err?.code);

const KOMUNIKATY = {
  BRAK_WPISU: 'Tego wpisu już nie ma. Mógł zostać usunięty na innym urządzeniu.',
  [LIMIT_CZASU]: 'Serwer nie odpowiedział na czas i nie wiadomo, czy zmiana dotarła. Zanim spróbujesz ponownie, sprawdź listę.',
};

/**
 * Dodawanie, edycja i usuwanie wpisu. `pola`: [{ nazwa, etykieta, typ, opcje,
 * wymagane, pomoc, ujemna, cena }]; `sprawdz(wartosci)` zwraca komunikat błędu albo null;
 * `doBazy(wartosci)` zamienia wartości na kolumny; `bledy`: kod błędu bazy → komunikat
 * albo funkcja wartości. `onZmiana` odświeża listę, `fokusPoUsunieciu` to ref przycisku.
 */
export default function FormularzWpisu({ tabela, tytul, id = null, poczatkowe, pola, sprawdz, doBazy = (w) => w, bledy = {}, onZamknij, onZmiana, fokusPoUsunieciu }) {
  const { addToast } = useToast();
  const [naStarcie] = useState(() => Object.fromEntries(pola.map(p => [p.nazwa, doPola(poczatkowe[p.nazwa], p.typ)])));
  const [teksty, setTeksty] = useState(naStarcie);
  const [blad, setBlad] = useState(null);
  const [trwa, setTrwa] = useState(false);
  const [pytaOUsuniecie, setPytaOUsuniecie] = useState(false);

  const otwartyRef = useRef(true);
  const usunietyRef = useRef(false);
  useEffect(() => {
    otwartyRef.current = true;
    const przyciskDodaj = fokusPoUsunieciu?.current;
    return () => {
      otwartyRef.current = false;
      // Przycisk „Edytuj", do którego wraca fokus, znika razem z usuniętym wpisem.
      if (usunietyRef.current) setTimeout(() => przyciskDodaj?.focus(), 0);
    };
  }, [fokusPoUsunieciu]);

  // W trakcie zapisu okno zamyka tylko „wstecz" (wpis modala zniknął już wtedy
  // z historii); Escape i kliknięcie w tło nic nie robią.
  const zamknij = () => {
    if (trwa && window.history.state?.modal) return;
    onZamknij();
  };

  const komunikat = (err, wartosci) => {
    const wlasny = bledy[err?.code];
    if (wlasny) return typeof wlasny === 'function' ? wlasny(wartosci) : wlasny;
    if (odrzucone(err)) return 'Baza odrzuciła te wartości. Sprawdź daty i liczby.';
    return KOMUNIKATY[err?.code] ?? `Nie udało się zapisać. ${radaPo401(err) ?? 'Sprawdź połączenie i spróbuj ponownie.'}`;
  };

  const wykonaj = async (operacja, potwierdzenie, wartosci) => {
    const autor = biezacyUzytkownik(); // przed pierwszym await — wpis jest jego
    setTrwa(true);
    setBlad(null);
    try {
      await operacja(autor);
    } catch (err) {
      logger.warn('Prad', `Nie udało się zapisać: ${tabela}`, err);
      if (biezacyUzytkownik() !== autor) return; // komunikat zobaczyłby ktoś inny
      if (nieaktualnaLista(err)) onZmiana();
      if (otwartyRef.current) {
        setBlad(komunikat(err, wartosci));
        setTrwa(false);
      } else {
        addToast(komunikat(err, wartosci), 'error');
      }
      return;
    }
    if (biezacyUzytkownik() !== autor) return;
    addToast(potwierdzenie);
    onZmiana();
    // Okno zamknięte przyciskiem „wstecz": nie zamykamy tego, które otwarto po nim.
    if (otwartyRef.current) onZamknij();
  };

  const zapisz = (e) => {
    e.preventDefault();
    const wartosci = {};
    for (const { nazwa, etykieta, typ, ujemna, cena, wymagane } of pola) {
      const tekst = teksty[nazwa].trim();
      // Niedokończona data ma pustą wartość — bez tego zapisałaby się jako brak daty.
      if (e.currentTarget.elements[nazwa].validity.badInput) return setBlad(`Dokończ datę w polu „${etykieta}”.`);
      if (wymagane && tekst === '') return setBlad(`Uzupełnij pole „${etykieta}”.`);
      if (DATY[typ] && tekst && zlyRok(tekst)) return setBlad(`W polu „${etykieta}” podaj datę z lat 2000–2100.`);
      wartosci[nazwa] = typ === 'liczba' ? liczbaZPola(tekst, { cena }) : tekst || null;
      if (Number.isNaN(wartosci[nazwa])) return setBlad(`W polu „${etykieta}” wpisz liczbę, np. 1234,56.`);
      if (typ === 'liczba' && !ujemna && wartosci[nazwa] < 0) return setBlad(`Pole „${etykieta}” nie może być ujemne.`);
    }
    const problem = sprawdz?.(wartosci);
    if (problem) return setBlad(problem);
    // Przy edycji nietknięte daty zostają w bazie takie, jakie były (np. z sekundami).
    const nietkniete = id ? pola.filter(p => DATY[p.typ] && teksty[p.nazwa] === naStarcie[p.nazwa]).map(p => p.nazwa) : [];
    const rekord = () => Object.fromEntries(Object.entries(doBazy(wartosci)).filter(([nazwa]) => !nietkniete.includes(nazwa)));
    return wykonaj((autor) => api.zapiszWpis(tabela, rekord(), id, autor), id ? 'Zmiany zapisane' : 'Wpis dodany', wartosci);
  };

  const usun = () => {
    setPytaOUsuniecie(false);
    wykonaj(async (autor) => {
      await api.usunWpis(tabela, id, autor);
      usunietyRef.current = true;
    }, 'Wpis usunięty');
  };

  return (
    <ModalShell onClose={zamknij} labelId="wpis-tytul">
      <form onSubmit={zapisz} noValidate className="flex flex-col min-h-0">
        <h2 id="wpis-tytul" className="px-6 pt-6 pb-2 text-lg font-semibold text-gray-800">{tytul}</h2>
        <div className="px-6 py-2 space-y-4 overflow-y-auto">
          {pola.map(p => <Pole key={p.nazwa} pole={p} wartosc={teksty[p.nazwa]} onZmiana={(v) => setTeksty(t => ({ ...t, [p.nazwa]: v }))} />)}
        </div>
        <div className="px-6 pb-6 pt-3 space-y-3">
          {blad && <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">{blad}</p>}
          <div className="flex items-center gap-2">
            {id && <button type="button" disabled={trwa} onClick={() => setPytaOUsuniecie(true)} className="min-h-11 px-2 text-sm font-medium text-rose-600 hover:underline disabled:opacity-50">Usuń</button>}
            <Button type="button" variant="secondary" className="ml-auto min-h-11" disabled={trwa} onClick={onZamknij}>Anuluj</Button>
            <Button type="submit" className="min-h-11" disabled={trwa}>{trwa ? 'Zapisywanie…' : 'Zapisz'}</Button>
          </div>
        </div>
      </form>
      {pytaOUsuniecie && (
        <ConfirmDialog title="Usunąć ten wpis?" message="Tej operacji nie można cofnąć."
          onCancel={() => setPytaOUsuniecie(false)}
          onConfirm={usun} />
      )}
    </ModalShell>
  );
}

export const PrzyciskEdycji = ({ opis, onClick }) => (
  <button onClick={onClick} aria-label={`Edytuj: ${opis}`} className="shrink-0 min-h-11 px-2 text-sm font-medium text-indigo-700 hover:underline">Edytuj</button>
);
