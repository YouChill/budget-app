import LoginPage from './components/LoginPage';
import Aplikacja from './Aplikacja';
import { Icons } from './components/Icons';
import { useAuth } from './contexts/AuthContext';

// Bramka logowania. Nie zmienia adresu: po zalogowaniu otwiera się widok,
// na który wskazywał link, a supabase-js zdąży odczytać token z fragmentu
// URL (potwierdzenie e-maila, reset hasła).
export default function App() {
  const { user, isAuthenticated, isLoading, isRecoveringPassword, isLoggingOut, logout } = useAuth();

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

  if (!isAuthenticated || isRecoveringPassword) {
    return <LoginPage />;
  }

  // key: inne konto = czysty stan (kategorie i transakcje poprzedniego
  // gospodarstwa nie mogą mignąć po przelogowaniu).
  return <Aplikacja key={user.id} user={user} onLogout={logout} />;
}
