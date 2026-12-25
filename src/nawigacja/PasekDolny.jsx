import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import ModalShell from '../components/ModalShell';
import { poZamknieciuModali } from '../lib/historiaModali';
import { Icons } from '../components/Icons';
import { NAWIGACJA, adresPozycji } from './konfiguracja';
import PozycjaNawigacji, { Plakietka } from './PozycjaNawigacji';
import Ikona from './ikony';

const KLASA = 'relative flex flex-col items-center justify-center gap-0.5 w-full min-h-14 text-[11px] font-medium transition-colors';
const kolor = (aktywna) => (aktywna ? 'text-indigo-700' : 'text-gray-500 hover:text-gray-800');

function Skrot({ pozycja, adres, aktywna, niedostepny, liczba }) {
  const etykieta = pozycja.krotka ?? pozycja.etykieta;
  const tresc = (
    <>
      <span className="relative">
        <Ikona nazwa={pozycja.id} />
        <Plakietka liczba={liczba} className="absolute -top-2 left-3" />
      </span>
      <span className="whitespace-nowrap">{etykieta}</span>
    </>
  );
  if (niedostepny) {
    return (
      <a role="link" aria-disabled="true" aria-label={`${etykieta} — niedostępne offline`} title="Niedostępne offline" className={`${KLASA} text-gray-300`}>
        {tresc}
      </a>
    );
  }
  return (
    <Link
      to={adres}
      aria-current={aktywna ? 'page' : undefined}
      aria-label={liczba > 0 ? `${etykieta} (${liczba})` : etykieta}
      className={`${KLASA} ${kolor(aktywna)}`}
    >
      {tresc}
    </Link>
  );
}

// Dolny pasek (< 1024 px): 4 najczęstsze widoki i „Więcej" z resztą.
export default function PasekDolny({ user, onLogout, isOffline, kolejkaLiczba, aktywnaId, okresy, nawigacja = NAWIGACJA }) {
  const [otwarte, setOtwarte] = useState(false);
  const navigate = useNavigate();
  const liczba = isOffline ? null : kolejkaLiczba;
  // Licznik jest przy kolejce, a na „Więcej" tylko wtedy, gdy kolejka jest w menu.
  const wMenu = nawigacja.wiecej.some(p => p.licznik) ? liczba : null;
  const zamknij = () => setOtwarte(false);

  // Menu ma własny wpis w historii („wstecz" je zamyka). Najpierw go zdejmujemy,
  // dopiero potem zmieniamy widok — inaczej cofnięcie menu cofnęłoby też widok.
  const przejdz = (adres) => (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    zamknij();
    poZamknieciuModali(() => navigate(adres));
  };

  // Tak samo wylogowanie: pytanie o niezatwierdzone zmiany pojawia się już po
  // zamknięciu menu.
  const wyloguj = () => {
    zamknij();
    poZamknieciuModali(() => onLogout());
  };

  return (
    <>
      <nav
        aria-label="Skróty"
        className="lg:hidden fixed inset-x-0 bottom-0 z-40 bg-white/95 backdrop-blur-lg border-t border-gray-200 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      >
        <ul className="grid grid-cols-5 max-w-xl mx-auto">
          {nawigacja.dolny.map((pozycja) => (
            <li key={pozycja.id}>
              <Skrot
                pozycja={pozycja}
                adres={adresPozycji(pozycja, okresy)}
                aktywna={pozycja.id === aktywnaId}
                niedostepny={isOffline && pozycja.offline === false}
                liczba={pozycja.licznik ? liczba : null}
              />
            </li>
          ))}
          <li>
            <button
              onClick={() => setOtwarte(true)}
              aria-haspopup="dialog"
              aria-expanded={otwarte}
              aria-label={wMenu > 0 ? `Więcej (do rozliczenia: ${wMenu})` : 'Więcej'}
              className={`${KLASA} ${kolor(nawigacja.wiecej.some(p => p.id === aktywnaId))}`}
            >
              <span className="relative">
                <Ikona nazwa="wiecej" />
                <Plakietka liczba={wMenu} className="absolute -top-2 left-3" />
              </span>
              Więcej
            </button>
          </li>
        </ul>
      </nav>

      {otwarte && (
        <ModalShell onClose={zamknij} labelId="wiecej-tytul">
          <div className="flex items-center justify-between border-b border-gray-100 pl-6 pr-3 py-2 shrink-0">
            <h2 id="wiecej-tytul" className="text-lg font-semibold text-gray-800">Więcej</h2>
            <button onClick={zamknij} aria-label="Zamknij menu" className="rounded-full w-11 h-11 flex items-center justify-center text-gray-500 hover:bg-gray-100">
              <Icons.X />
            </button>
          </div>
          <div className="overflow-y-auto p-3">
            <nav aria-label="Pozostałe widoki">
              <ul className="space-y-1">
                {nawigacja.wiecej.map((pozycja) => {
                  const adres = adresPozycji(pozycja, okresy);
                  return (
                    <li key={pozycja.id}>
                      <PozycjaNawigacji
                        pozycja={pozycja}
                        adres={adres}
                        aktywna={pozycja.id === aktywnaId}
                        isOffline={isOffline}
                        liczba={kolejkaLiczba}
                        onClick={przejdz(adres)}
                      />
                    </li>
                  );
                })}
              </ul>
            </nav>
            <section aria-label="Konto" className="mt-3 border-t border-gray-100 pt-3 flex items-center gap-3 px-3">
              <span className="text-indigo-600"><Icons.User /></span>
              <span className="flex-1 min-w-0 truncate text-sm text-gray-600">{user?.email}</span>
              <button
                onClick={wyloguj}
                className="rounded-xl min-h-11 px-3 flex items-center gap-2 text-sm font-medium text-rose-600 hover:bg-rose-50"
              >
                <Ikona nazwa="wyloguj" />
                Wyloguj się
              </button>
            </section>
          </div>
        </ModalShell>
      )}
    </>
  );
}
