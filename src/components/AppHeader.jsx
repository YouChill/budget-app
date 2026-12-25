import { getMonthName } from '../utils/calculations';
import { Icons } from './Icons';

const STRZALKA = 'rounded-xl w-11 h-11 flex items-center justify-center text-gray-600 hover:bg-gray-100 transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent';

// ‹ | etykieta | › — ta sama struktura dla miesiąca i roku. Etykieta okresu
// jest przyciskiem „wróć do dziś", bez osobnego przycisku zajmującego miejsce.
export function NawigacjaOkresu({ etykieta, biezacy, opisPowrotu, poprzedni, nastepny, onPowrot }) {
  return (
    <div className="flex items-center bg-white rounded-2xl shadow-sm border border-gray-100">
      <button {...poprzedni} className={STRZALKA}><Icons.ChevronLeft /></button>
      <button
        onClick={onPowrot}
        disabled={biezacy}
        title={biezacy ? undefined : `Wróć do ${opisPowrotu}`}
        aria-label={biezacy ? undefined : `${etykieta} — wróć do ${opisPowrotu}`}
        className="rounded-xl px-1 sm:px-3 min-h-11 text-sm font-medium text-gray-700 min-w-[124px] sm:min-w-[140px] text-center capitalize hover:bg-gray-100 disabled:hover:bg-transparent transition-colors"
        aria-live="polite"
      >
        {etykieta}
      </button>
      <button {...nastepny} className={STRZALKA}><Icons.ChevronRight /></button>
    </div>
  );
}

// Nagłówek treści: nazwa widoku i — w widokach Miesiąc/Rok — nawigacja okresu.
// Przełączanie widoków, konto i wylogowanie są w pasku (src/nawigacja).
export default function AppHeader({
  tytul,
  modul,
  widok,
  tytulRef,
  podBanerem = false,
  currentPeriod,
  isCurrentMonth,
  onChangeMonth,
  onCurrentMonth,
  selectedYear,
  onChangeYear,
  onCurrentYear,
  currentYear,
  minYear,
  maxYear,
}) {
  return (
    <header className={`backdrop-blur-lg bg-white/70 border-b border-gray-200/50 ${podBanerem ? '' : 'pt-[env(safe-area-inset-top)]'}`}>
      <div className="max-w-4xl mx-auto px-4 py-2 min-h-16 flex items-center justify-between gap-2">
        <div className="min-w-0">
          {modul && <p className="text-xs text-gray-500 truncate">{modul}</p>}
          <h1 ref={tytulRef} tabIndex={-1} className="text-lg sm:text-xl font-bold text-gray-800 truncate outline-none">{tytul}</h1>
        </div>

        {widok === 'miesiac' && (
          <NawigacjaOkresu
            etykieta={getMonthName(currentPeriod.month, currentPeriod.year)}
            biezacy={isCurrentMonth}
            opisPowrotu="bieżącego miesiąca"
            onPowrot={onCurrentMonth}
            poprzedni={{ onClick: () => onChangeMonth(-1), 'aria-label': 'Poprzedni miesiąc' }}
            nastepny={{ onClick: () => onChangeMonth(1), 'aria-label': 'Następny miesiąc' }}
          />
        )}
        {widok === 'rok' && (
          <NawigacjaOkresu
            etykieta={String(selectedYear)}
            biezacy={selectedYear === currentYear}
            opisPowrotu="bieżącego roku"
            onPowrot={() => onCurrentYear()}
            poprzedni={{ onClick: () => onChangeYear(-1), disabled: selectedYear <= minYear, 'aria-label': 'Poprzedni rok' }}
            nastepny={{ onClick: () => onChangeYear(1), disabled: selectedYear >= maxYear, 'aria-label': 'Następny rok' }}
          />
        )}
      </div>
    </header>
  );
}
