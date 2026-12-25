import { Link } from 'react-router';
import Ikona from './ikony';

export function Plakietka({ liczba, className = '' }) {
  if (!(liczba > 0)) return null;
  return (
    <span aria-hidden="true" className={`min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-white text-[10px] font-bold leading-[18px] text-center ${className}`}>
      {liczba > 999 ? '999+' : liczba}
    </span>
  );
}

// Wiersz nawigacji w lewym pasku i w menu „Więcej": link albo — offline —
// wyszarzona pozycja z opisem.
export default function PozycjaNawigacji({ pozycja, adres, aktywna, isOffline, liczba, zwinieta = false, onClick }) {
  const { id, etykieta } = pozycja;
  const niedostepna = isOffline && pozycja.offline === false;
  const licznik = pozycja.licznik && !isOffline ? liczba : null;
  const wspolne = `relative flex items-center gap-3 rounded-xl min-h-11 px-3 text-sm font-medium transition-colors ${zwinieta ? 'justify-center' : ''}`;

  if (niedostepna) {
    return (
      <a
        role="link"
        aria-disabled="true"
        aria-label={`${etykieta} — niedostępne offline`}
        title="Niedostępne offline"
        className={`${wspolne} text-gray-300 cursor-not-allowed`}
      >
        <Ikona nazwa={id} />
        {!zwinieta && <><span className="flex-1 truncate">{etykieta}</span><span className="text-xs font-normal text-gray-400">offline</span></>}
      </a>
    );
  }

  return (
    <Link
      to={adres}
      onClick={onClick}
      aria-current={aktywna ? 'page' : undefined}
      aria-label={licznik > 0 ? `${etykieta} (${licznik})` : etykieta}
      title={zwinieta ? etykieta : undefined}
      className={`${wspolne} ${aktywna ? 'bg-indigo-100 text-indigo-700' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
    >
      <Ikona nazwa={id} />
      {!zwinieta && <span className="flex-1 truncate">{etykieta}</span>}
      <Plakietka liczba={licznik} className={zwinieta ? 'absolute top-1 right-1' : ''} />
    </Link>
  );
}
