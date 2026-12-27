import { Icons } from '../components/Icons';
import { NAWIGACJA, PULPIT, USTAWIENIA, adresPozycji } from './konfiguracja';
import PozycjaNawigacji from './PozycjaNawigacji';
import SekcjaModulu from './SekcjaModulu';
import { useZwinieteModuly } from './useZwinieteModuly';
import Ikona from './ikony';

// Stały lewy pasek (≥ 1024 px): moduły z widokami, ustawienia i konto.
// Zwinięty pokazuje same ikony — z licznikiem i podpowiedzią.
export default function PasekBoczny({ user, onLogout, isOffline, kolejkaLiczba, aktywnaId, okresy, zwiniety, onZwin }) {
  const [zwinieteModuly, przelaczModul] = useZwinieteModuly();
  const wiersz = (pozycja) => (
    <li key={pozycja.id}>
      <PozycjaNawigacji
        pozycja={pozycja}
        adres={adresPozycji(pozycja, okresy)}
        aktywna={pozycja.id === aktywnaId}
        isOffline={isOffline}
        liczba={kolejkaLiczba}
        zwinieta={zwiniety}
      />
    </li>
  );
  const nazwa = user?.name || user?.email;

  return (
    <aside className={`hidden lg:flex fixed inset-y-0 left-0 z-40 flex-col bg-white/80 backdrop-blur-lg border-r border-gray-200/70 ${zwiniety ? 'w-18' : 'w-60'}`}>
      <div className={`flex items-center gap-2 px-3 py-4 ${zwiniety ? 'flex-col' : ''}`}>
        <div className="w-10 h-10 shrink-0 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 p-2 text-white shadow-lg flex items-center justify-center">
          <Icons.Wallet />
        </div>
        {!zwiniety && <span className="flex-1 min-w-0 truncate text-sm font-bold text-gray-800">Budżet Domowy</span>}
        <button
          onClick={onZwin}
          aria-expanded={!zwiniety}
          aria-controls="nawigacja-glowna"
          aria-label={zwiniety ? 'Rozwiń pasek' : 'Zwiń pasek'}
          title={zwiniety ? 'Rozwiń pasek' : 'Zwiń pasek'}
          className="rounded-xl w-11 h-11 shrink-0 flex items-center justify-center text-gray-500 hover:bg-gray-100 hover:text-gray-900 transition-colors"
        >
          {zwiniety ? <Icons.ChevronRight /> : <Icons.ChevronLeft />}
        </button>
      </div>

      <nav id="nawigacja-glowna" aria-label="Główna nawigacja" className="flex-1 overflow-y-auto px-3 pb-3 flex flex-col">
        <ul className="pb-3">{wiersz(PULPIT)}</ul>
        {NAWIGACJA.moduly.map((modul) => (zwiniety ? (
          // Same ikony: bez nagłówka nie byłoby czym rozwinąć, więc widać wszystkie.
          <ul key={modul.id} aria-label={modul.etykieta} className="border-t border-gray-200 py-2 space-y-0.5">{modul.pozycje.map(wiersz)}</ul>
        ) : (
          <SekcjaModulu
            key={modul.id}
            modul={modul}
            idListy={`modul-${modul.id}`}
            poziom="h2"
            zwinieta={zwinieteModuly.includes(modul.id)}
            onZwin={przelaczModul}
            aktywnaId={aktywnaId}
            liczba={isOffline ? null : kolejkaLiczba}
          >
            {modul.pozycje.map(wiersz)}
          </SekcjaModulu>
        )))}
        <ul className="mt-auto border-t border-gray-200 pt-2">{wiersz(USTAWIENIA)}</ul>
      </nav>

      <div className={`border-t border-gray-200 p-3 flex items-center gap-2 ${zwiniety ? 'flex-col' : ''}`}>
        <div className="w-8 h-8 shrink-0 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600" title={user?.email}>
          <Icons.User />
        </div>
        {!zwiniety && <span className="flex-1 min-w-0 truncate text-sm text-gray-600" title={user?.email}>{nazwa}</span>}
        <button
          onClick={() => onLogout()}
          aria-label="Wyloguj się"
          title="Wyloguj się"
          className="rounded-xl w-11 h-11 shrink-0 flex items-center justify-center text-gray-500 hover:bg-rose-100 hover:text-rose-600 transition-colors"
        >
          <Ikona nazwa="wyloguj" />
        </button>
      </div>
    </aside>
  );
}
