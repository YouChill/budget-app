import { Link, useSearchParams } from 'react-router';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import Pulpit from './Pulpit';
import Zuzycie from './Zuzycie';
import Pompa from './Pompa';
import Dziennik from './Dziennik';
import Taryfy from './Taryfy';
import Wydajnosc from './Wydajnosc';

// Moduł Prąd (#170): jeden leniwy fragment aplikacji ze wszystkimi widokami.
const WIDOKI = {
  'prad-pulpit': Pulpit,
  'prad-zuzycie': Zuzycie,
  'prad-pompa': Pompa,
  'prad-dziennik': Dziennik,
  'prad-taryfy': Taryfy,
  'prad-wydajnosc': Wydajnosc,
};

// Wariant B przejść na telefonie: zakładki modułu nad treścią.
function Zakladki({ widok, szukaj }) {
  return (
    <nav aria-label="Widoki modułu Prąd" className="lg:hidden -mx-4 px-4 overflow-x-auto">
      <ul className="flex gap-2 w-max">
        {POZYCJE.filter(p => p.id.startsWith('prad-') && p.wPasku !== false).map(p => (
          <li key={p.id}>
            <Link to={`${p.sciezka}?${szukaj}`} aria-current={p.id === widok ? 'page' : undefined}
              className={`flex items-center min-h-11 rounded-full border px-4 text-sm font-medium whitespace-nowrap ${p.id === widok ? 'bg-indigo-100 border-indigo-200 text-indigo-700' : 'bg-white border-gray-200 text-gray-600'}`}>
              {p.etykieta}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default function Prad({ widok }) {
  const [parametry] = useSearchParams();
  // Warianty do wyboru w etapie 1: ?b=naglowek,wykres,przejscia,wydajnosc
  const wariantB = (parametry.get('b') ?? '').split(',');
  const Widok = WIDOKI[widok];
  return (
    <div className="space-y-6">
      <p role="note" className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
        Projekt ekranu. Wszystkie liczby są zmyślone.
      </p>
      {wariantB.includes('przejscia') && widok !== 'prad-wydajnosc' && <Zakladki widok={widok} szukaj={parametry} />}
      <Widok wariantB={wariantB} />
    </div>
  );
}
