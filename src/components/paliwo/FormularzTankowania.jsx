import { useRef, useState } from 'react';
import * as api from '../../services/paliwo';
import { useToast } from '../../contexts/ToastContext';
import { wynikNieznany } from '../../lib/limitCzasu';
import { oglosZmiany } from '../../lib/zmianyDanych';
import { formatCurrency, roundTo2 } from '../../utils/calculations';
import ConfirmDialog from '../ConfirmDialog';
import { Okno, POLE } from '../oszczednosci/okno';
import { useZapis } from '../oszczednosci/useZapis';
import { liczba } from '../prad/format';
import { liczbaZPola } from '../prad/obliczenia';
import { ostrzezenia } from './obliczenia';

const BLEDY = {
  23503: 'Tego auta już nie ma. Mogło zostać usunięte na innym urządzeniu. Zamknij okno i otwórz je jeszcze raz.',
  BRAK_WPISU: 'Tego tankowania już nie ma. Mogło zostać usunięte na innym urządzeniu.',
};
// Okna już nie ma, a nowe nada inne id, więc wpisanie od nowa mogłoby zdublować to, co dotarło.
const PO_ZAMKNIECIU = {
  wydatek: 'Wydatek jest już zapisany. Jeśli tankowania nie ma na liście, wpisz je bez „Dodaj też wydatek”.',
  oba: 'Nie wiadomo, czy wydatek i tankowanie się zapisały. Sprawdź Miesiąc i listę tankowań, zanim wpiszesz je jeszcze raz.',
  tankowanie: 'Nie wiadomo, czy tankowanie się zapisało. Sprawdź listę, zanim wpiszesz je jeszcze raz.',
};
const naTekst = (n) => (n == null ? '' : String(n).replace('.', ','));
const doGroszy = (n) => (n === null || Number.isNaN(n) ? n : roundTo2(n));
const POLA = ['auto_id', 'data', 'litry', 'kwota_paragonu', 'przebieg_km', 'do_pelna', 'pominieto_poprzednie', 'uwagi'];

const Pole = ({ etykieta, opcjonalne, pomoc, children }) => (
  <label className="block text-sm font-medium text-gray-700">
    {etykieta}{opcjonalne && <span className="font-normal text-gray-500"> (opcjonalnie)</span>}
    {children}
    {pomoc && <span className="mt-1 block text-xs font-normal text-gray-500">{pomoc}</span>}
  </label>
);
const Zaznacz = ({ etykieta, pomoc, wartosc, onZmiana }) => (
  <label className="flex items-start gap-3 min-h-11 py-2 text-sm font-medium text-gray-700">
    <input type="checkbox" checked={wartosc} onChange={(e) => onZmiana(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-indigo-600" />
    <span>{etykieta}{pomoc && <span className="block text-xs font-normal text-gray-500">{pomoc}</span>}</span>
  </label>
);

/**
 * Nowe tankowanie albo zmiana istniejącego. `auta` to auta do wyboru, pierwsze jest domyślne;
 * przy jednym nie ma o co pytać. Nietypowe wartości tylko ostrzegają. Działa tylko z siecią,
 * a po nieudanym zapisie wpisane dane zostają w oknie.
 */
export default function FormularzTankowania({ wpis, auta, tankowania, osoby, dzis, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const moglZostacRef = useRef(null); // klucz PO_ZAMKNIECIU: co mogło zostać w bazie po nieudanych próbach
  const wysylaRef = useRef(false);
  const zamknij = () => {
    // W trakcie zapisu o wyniku powie jego własny komunikat.
    if (moglZostacRef.current && !wysylaRef.current) addToast(PO_ZAMKNIECIU[moglZostacRef.current], 'error'); // widać dłużej niż 'info'
    onZamknij();
  };
  const zapis = useZapis({
    onZamknij: zamknij, onZmiana, bledy: BLEDY, modul: 'Paliwo',
    odrzucone: 'Baza odrzuciła te wartości. Sprawdź datę i liczby.',
    czesciowo: 'Wydatek jest już zapisany. Ponowienie w tym oknie go nie powtórzy.',
    poZamknieciu: () => PO_ZAMKNIECIU[moglZostacRef.current],
  });
  const [poczatkowe] = useState(() => ({
    auto_id: wpis?.auto_id ?? auta[0].id, data: wpis?.data ?? dzis, litry: naTekst(wpis?.litry), kwota_paragonu: naTekst(wpis?.kwota_paragonu),
    przebieg_km: naTekst(wpis?.przebieg_km), do_pelna: wpis?.do_pelna ?? true, pominieto_poprzednie: wpis?.pominieto_poprzednie ?? false, uwagi: wpis?.uwagi ?? '',
  }));
  const [pola, setPola] = useState(poczatkowe);
  const [zWydatkiem, setZWydatkiem] = useState(false);
  const [osoba, setOsoba] = useState(osoby[0] ?? '');
  const [pytaOUsuniecie, setPytaOUsuniecie] = useState(false);
  // Id są stałe, dopóki okno jest otwarte: ponowiony zapis nie doda nic drugi raz.
  const [noweId] = useState(() => (wpis ? null : { tankowanie: crypto.randomUUID(), wydatek: crypto.randomUUID() }));
  const bylaProbaRef = useRef(false); // nie wiadomo, co jest w bazie, więc wysyłamy wszystko
  const wydatekWyslanyRef = useRef(false);
  const dataRef = useRef(null);
  const ustaw = (pole) => (w) => setPola(p => ({ ...p, [pole]: w }));
  const zPola = (pole) => ({ value: pola[pole], onChange: (e) => ustaw(pole)(e.target.value), className: POLE });

  const wartosci = (z) => ({
    ...z, litry: doGroszy(liczbaZPola(z.litry)), kwota_paragonu: doGroszy(liczbaZPola(z.kwota_paragonu)),
    przebieg_km: liczbaZPola(z.przebieg_km), uwagi: z.uwagi.trim() || null,
  });
  const w = wartosci(pola);
  const uwagi = ostrzezenia({ ...w, id: wpis?.id, created_at: wpis?.created_at }, tankowania);
  const cena = w.litry > 0 && w.kwota_paragonu > 0 ? w.kwota_paragonu / w.litry : null;

  const problem = () => {
    if (dataRef.current.validity.badInput || !w.data) return 'Uzupełnij pole „Data”.';
    if (w.data < '2000-01-01') return 'W polu „Data” podaj datę od 2000 roku.';
    if (w.data > dzis && w.data !== poczatkowe.data) return 'Data nie może być z przyszłości.';
    if (w.litry === null) return 'Uzupełnij pole „Litry”.';
    if (!(w.litry > 0)) return 'W polu „Litry” wpisz liczbę większą od zera, np. 42,5.';
    if (w.kwota_paragonu !== null && !(w.kwota_paragonu > 0)) return 'W polu „Kwota za paliwo” wpisz kwotę większą od zera, np. 250,40.';
    if (w.przebieg_km !== null && !(w.przebieg_km > 0 && Number.isInteger(w.przebieg_km))) return 'W polu „Przebieg” wpisz pełne kilometry, np. 123456.';
    if (zWydatkiem && w.kwota_paragonu === null) return 'Żeby dodać wydatek, uzupełnij pole „Kwota za paliwo”.';
    if (zWydatkiem && !osoba) return 'Żeby dodać wydatek, wybierz osobę. Osoby dodaje się w Ustawieniach.';
    return null;
  };

  const zapisz = () => {
    const blad = problem();
    if (blad) return zapis.setBlad(blad);
    const rekord = Object.fromEntries(POLA.map(p => [p, w[p]]));
    if (!wpis) {
      const wydatek = zWydatkiem ? {
        id: noweId.wydatek, data: w.data, typ: 'Wydatek', kwota: w.kwota_paragonu, kategoria: 'Transport', podkategoria: 'Paliwo', osoba,
        komentarz: `Tankowanie ${liczba(w.litry, 2)} l`,
      } : null;
      const cofnijWydatek = !wydatek && wydatekWyslanyRef.current ? noweId.wydatek : null;
      if (wydatek) wydatekWyslanyRef.current = true;
      return zapis.wykonaj(async (autor) => {
        wysylaRef.current = true;
        try {
          await api.dodajTankowanie(noweId.tankowanie, rekord, { wydatek, cofnijWydatek }, autor);
          moglZostacRef.current = null;
        } catch (err) {
          if (err.czesciowo) moglZostacRef.current = 'wydatek';
          else if (wynikNieznany(err)) {
            if (cofnijWydatek || (wydatek && moglZostacRef.current !== 'wydatek')) moglZostacRef.current = 'oba';
            else moglZostacRef.current ??= 'tankowanie';
          }
          throw err;
        } finally {
          wysylaRef.current = false;
          // Miesiąc i Pulpit mają pokazać wydatek od razu, także po błędzie w połowie.
          if (wydatek || cofnijWydatek) oglosZmiany(['transakcje']);
        }
      }, wydatek ? 'Tankowanie i wydatek dodane' : 'Tankowanie dodane');
    }
    const przedtem = wartosci(poczatkowe);
    const zmiany = Object.fromEntries(Object.entries(rekord).filter(([pole, wartosc]) => bylaProbaRef.current || wartosc !== przedtem[pole]));
    if (!Object.keys(zmiany).length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    bylaProbaRef.current = true;
    return zapis.wykonaj((autor) => api.zmienTankowanie(wpis.id, zmiany, autor), 'Zmiany zapisane');
  };
  const usun = () => {
    setPytaOUsuniecie(false);
    zapis.wykonaj((autor) => api.usunTankowanie(wpis.id, autor), 'Tankowanie usunięte');
  };

  return (
    <Okno tytul={wpis ? 'Tankowanie' : 'Nowe tankowanie'} zapis={zapis} onSubmit={zapisz} onAnuluj={zamknij}
      akcja={wpis && (
        <button type="button" disabled={zapis.trwa} onClick={() => setPytaOUsuniecie(true)} className="min-h-11 px-2 text-sm font-medium text-rose-600 hover:underline disabled:opacity-50">Usuń</button>
      )}>
      {auta.length > 1 && (
        <Pole etykieta="Auto">
          <select {...zPola('auto_id')}>{auta.map(a => <option key={a.id} value={a.id}>{a.nazwa}</option>)}</select>
        </Pole>
      )}
      <div className="grid grid-cols-2 items-end gap-3">
        <Pole etykieta="Litry"><input type="text" inputMode="decimal" autoComplete="off" {...zPola('litry')} /></Pole>
        <Pole etykieta="Kwota za paliwo" opcjonalne={!zWydatkiem}><input type="text" inputMode="decimal" autoComplete="off" {...zPola('kwota_paragonu')} /></Pole>
      </div>
      {cena !== null && <p className="text-xs text-gray-500">Cena: {liczba(cena, 2)} zł/l</p>}
      <Pole etykieta="Przebieg w km" opcjonalne pomoc="Cały stan licznika. Bez niego nie policzymy spalania.">
        <input type="text" inputMode="numeric" autoComplete="off" {...zPola('przebieg_km')} />
      </Pole>
      <Pole etykieta="Data"><input ref={dataRef} type="date" min="2000-01-01" max={dzis} {...zPola('data')} /></Pole>
      <div>
        <Zaznacz etykieta="Do pełna" wartosc={pola.do_pelna} onZmiana={ustaw('do_pelna')} />
        <Zaznacz etykieta="Brakuje poprzedniego tankowania" pomoc="Spalanie policzymy dopiero przy następnym tankowaniu do pełna."
          wartosc={pola.pominieto_poprzednie} onZmiana={ustaw('pominieto_poprzednie')} />
        {!wpis && (
          <Zaznacz etykieta="Dodaj też wydatek" pomoc="Przy płatności gotówką. Płatność kartą przyjdzie z wyciągu bankowego."
            wartosc={zWydatkiem} onZmiana={setZWydatkiem} />
        )}
      </div>
      {zWydatkiem && (
        <Pole etykieta="Osoba" pomoc="Wydatek trafi do kategorii Transport, Paliwo.">
          <select value={osoba} onChange={(e) => setOsoba(e.target.value)} className={POLE}>
            {!osoby.includes(osoba) && <option value={osoba}>{osoba || 'Wybierz…'}</option>}
            {osoby.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </Pole>
      )}
      <Pole etykieta="Uwagi" opcjonalne><input type="text" maxLength={500} autoComplete="off" {...zPola('uwagi')} /></Pole>
      {wpis?.wydatek_kwota != null && (
        <p className="text-sm text-gray-600">Połączony wydatek: {formatCurrency(wpis.wydatek_kwota)}. Zmiany w tym oknie go nie zmieniają.</p>
      )}
      {uwagi.length > 0 && (
        <div role="status" className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800 space-y-1">
          {uwagi.map(u => <p key={u}>{u}</p>)}
          <p>Jeśli wszystko się zgadza, zapisz.</p>
        </div>
      )}
      {pytaOUsuniecie && (
        <ConfirmDialog title="Usunąć to tankowanie?"
          message={wpis.transakcja_id ? 'Połączony wydatek zostanie. Tej operacji nie można cofnąć.' : 'Tej operacji nie można cofnąć.'}
          onCancel={() => setPytaOUsuniecie(false)} onConfirm={usun} />
      )}
    </Okno>
  );
}
