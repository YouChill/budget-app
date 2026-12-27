import { Link } from 'react-router';
import Ikona from '../../nawigacja/ikony';

const Ponow = ({ onClick }) => (
  <button onClick={() => onClick()} className="min-h-11 font-medium text-indigo-700 hover:underline">Spróbuj ponownie</button>
);

/** Główna liczba kafelka z podpisem. */
export const Liczba = ({ children, podpis }) => (
  <div>
    <p className="text-2xl sm:text-3xl font-bold tracking-tight text-gray-800">{children}</p>
    {podpis && <p className="mt-0.5 text-sm text-gray-500">{podpis}</p>}
  </div>
);

/** Zastrzeżenie do liczb: dane stare albo niepełne. */
export const Uwaga = ({ children, onPonow }) => (
  <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
    {children}
    {onPonow && <div><Ponow onClick={onPonow} /></div>}
  </div>
);

/**
 * Kafelek jednego obszaru na Pulpicie (#285). Każdy sam pobiera albo dostaje swoje
 * dane, więc nowy obszar to nowy kafelek dopisany w Pulpit.jsx. Stany po kolei:
 *   brak         – zamiast treści: { tekst, onPonow } po błędzie, sam { tekst } bez sieci
 *   wczytywanie  – miejsce na liczbę, bez zer udających dane
 *   children     – treść
 * `link` to przejście do szczegółów: { adres, etykieta }.
 */
export default function KafelekObszaru({ tytul, opis, ikona, link, wczytywanie, brak, wyciszony, className = '', children }) {
  const id = `kafelek-${ikona}`;
  return (
    <section aria-labelledby={id} className={`flex flex-col rounded-3xl border border-gray-100 p-4 sm:p-6 ${wyciszony ? 'bg-white/40' : 'bg-white/80 shadow-sm'} ${className}`}>
      <div className="flex items-center gap-2 mb-3">
        <span className={wyciszony ? 'text-gray-400' : 'text-indigo-600'}><Ikona nazwa={ikona} /></span>
        <h2 id={id} className="font-semibold text-gray-800">{tytul}</h2>
        {opis && <span className="ml-auto text-sm text-gray-500">{opis}</span>}
      </div>
      <div className="flex-1 space-y-3">
        {brak ? (
          <div role={brak.onPonow ? 'alert' : undefined} className="text-sm text-gray-600">
            <p>{brak.tekst}</p>
            {brak.onPonow && <Ponow onClick={brak.onPonow} />}
          </div>
        ) : wczytywanie ? (
          <div role="status">
            <span className="sr-only">Ładowanie: {tytul}</span>
            <div className="h-9 w-40 rounded-lg bg-gray-200/70 animate-pulse" />
            <div className="mt-3 h-4 w-28 rounded bg-gray-200/70 animate-pulse" />
          </div>
        ) : children}
      </div>
      {link && (
        <Link to={link.adres} className="mt-2 -mb-2 self-start inline-flex items-center min-h-11 text-sm font-medium text-indigo-700 hover:underline">
          {link.etykieta}<span aria-hidden="true" className="ml-1">→</span>
        </Link>
      )}
    </section>
  );
}
