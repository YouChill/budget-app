import { useState } from 'react';
import LoginPage from './components/LoginPage';
import Aplikacja from './Aplikacja';
import { Icons } from './components/Icons';
import { useAuth } from './contexts/AuthContext';

// Bramka logowania. Nie zmienia adresu: po zalogowaniu otwiera się widok,
// na który wskazywał link, a supabase-js zdąży odczytać token z fragmentu
// URL (potwierdzenie e-maila, reset hasła).
export default function App() {
  const { user, isAuthenticated, isLoading, isRecoveringPassword, isLoggingOut, logout } = useAuth();
  const [ostatni, setOstatni] = useState(null);
  const [saNiezapisane, setSaNiezapisane] = useState(false);
  if (user && user !== ostatni) setOstatni(user);

  // W trakcie wylogowania dane znikają z ekranu od razu, a widoki przestają
  // wysyłać zmiany.
  if (isLoading || isLoggingOut) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-gray-50 via-gray-100 to-indigo-50 flex items-center justify-center">
        <div className="flex items-center gap-3 text-gray-500">
          <Icons.Loader />
          <span>{isLoggingOut ? 'Wylogowywanie…' : 'Ładowanie...'}</span>
        </div>
      </div>
    );
  }

  const logowanie = !isAuthenticated || isRecoveringPassword;
  // Sesja skończyła się bez „Wyloguj" (wygasła albo wylogowano w innej karcie),
  // a w kolejce są niezatwierdzone zmiany (#214): aplikacja zostaje w pamięci —
  // niewidoczna i nieaktywna — pod oknem logowania. Nic nie trafia na dysk.
  const zablokowana = logowanie && saNiezapisane;
  const wlasciciel = user ?? ostatni;

  return (
    <>
      {(!logowanie || zablokowana) && (
        <div inert={zablokowana} className={zablokowana ? 'invisible' : undefined}>
          {/* key: inne konto = czysty stan (kategorie i transakcje poprzedniego
              gospodarstwa nie mogą mignąć po przelogowaniu). */}
          <Aplikacja
            key={wlasciciel.id}
            user={wlasciciel}
            onLogout={logout}
            zablokowana={zablokowana}
            onNiezapisane={setSaNiezapisane}
          />
        </div>
      )}
      {logowanie && (
        <div className={zablokowana ? 'fixed inset-0 z-[90] overflow-y-auto' : undefined}>
          <LoginPage niezapisaneZmiany={zablokowana} />
        </div>
      )}
    </>
  );
}
