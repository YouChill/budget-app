import { Plakietka } from './PozycjaNawigacji';

/**
 * Moduł w nawigacji: nagłówek, który po kliknięciu zwija pozycje. Zwinięty mówi, że
 * jest w nim otwarty widok (kolor) i ile operacji czeka na rozliczenie (plakietka).
 */
export default function SekcjaModulu({ modul, idListy, poziom: Naglowek, zwinieta, onZwin, aktywnaId, liczba, children }) {
  const { id, etykieta, pozycje } = modul;
  const aktywna = zwinieta && pozycje.some(p => p.id === aktywnaId);
  const czeka = zwinieta && pozycje.some(p => p.licznik) ? liczba : null;
  return (
    <div className="pb-2">
      <Naglowek>
        <button
          onClick={() => onZwin(id)}
          aria-expanded={!zwinieta}
          aria-controls={idListy}
          aria-current={aktywna || undefined}
          aria-label={czeka > 0 ? `${etykieta} (do rozliczenia: ${czeka})` : undefined}
          className={`w-full min-h-11 lg:min-h-9 px-3 flex items-center gap-2 rounded-xl text-xs font-semibold uppercase tracking-wide hover:bg-gray-100 transition-colors ${aktywna ? 'text-indigo-700' : 'text-gray-500'}`}
        >
          <span className="flex-1 text-left">{etykieta}</span>
          <Plakietka liczba={czeka} />
          <svg aria-hidden="true" className={`shrink-0 transition-transform ${zwinieta ? '-rotate-90' : ''}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </Naglowek>
      <ul id={idListy} aria-label={etykieta} hidden={zwinieta} className="space-y-0.5">{children}</ul>
    </div>
  );
}
