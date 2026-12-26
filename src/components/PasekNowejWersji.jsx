import { useSyncExternalStore } from 'react';
import { useOdswiezenie } from '../hooks/useOdswiezenie';
import { czyPasek, subskrybujPasek } from '../lib/nowaWersja';

// Nad treścią, więc niczego nie przesuwa; na telefonie obok przycisku „+"
// i nad dolną nawigacją. Pod oknami (z-50), żeby ich nie zasłaniać.
export default function PasekNowejWersji() {
  const widoczny = useSyncExternalStore(subskrybujPasek, czyPasek);
  const { odswiez, pytanie } = useOdswiezenie();
  return (
    <>
      {/* Zawsze w dokumencie: czytnik ogłasza tylko zmianę istniejącego elementu. */}
      <p role="status" className="sr-only">{widoczny ? 'Jest nowa wersja aplikacji' : ''}</p>
      {widoczny && (
        <div className="fixed z-40 left-[calc(1rem+env(safe-area-inset-left))] bottom-[calc(4.5rem+env(safe-area-inset-bottom))] lg:left-64 lg:bottom-4 flex items-center gap-1 rounded-full border border-indigo-100 bg-white pl-4 pr-1 text-sm text-gray-700 shadow-lg">
          <span>Jest nowa wersja</span>
          <button type="button" onClick={odswiez} className="min-h-11 rounded-full px-3 font-semibold text-indigo-700 hover:bg-indigo-50">
            Odśwież
          </button>
        </div>
      )}
      {pytanie}
    </>
  );
}
