import Button from './Button';
import { brakPolaczenia } from '../lib/bladPobrania';
import { brakTylkoTokenu } from '../lib/odswiezanieTokenu';

/** Zamiast danych okresu, których nie udało się wczytać — zera udawałyby prawdziwe sumy (#219). */
export function NieWczytano({ czego, powod, onPonow, children }) {
  return (
    <div role="alert" className="rounded-3xl bg-white/80 border border-gray-100 shadow-sm px-6 py-16 text-center space-y-4">
      <p className="text-sm text-gray-600">Nie udało się wczytać {czego}.{powod && ` ${powod}`}</p>
      <div className="flex flex-wrap justify-center gap-3">
        {onPonow && <Button onClick={() => onPonow()}>Spróbuj ponownie</Button>}
        {children}
      </div>
    </div>
  );
}

/** Pasek nad danymi, które są na ekranie, ale nie udało się ich odświeżyć. */
export function Ostrzezenie({ children, onPonow }) {
  return (
    <div role="status" className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800 flex flex-wrap items-center justify-between gap-2">
      <span>{children}</span>
      {onPonow && (
        <button onClick={() => onPonow()} className="font-medium text-amber-900 hover:underline">
          Spróbuj ponownie
        </button>
      )}
    </div>
  );
}

/**
 * Dane okresu z pamięci: bez sieci albo po nieudanym odświeżeniu. Gdy sieć jest,
 * a nie odpowiada samo logowanie, ponowienie ma sens. `braki`: czego brakuje.
 */
export function Nieaktualne({ isOffline, powod, braki, onPonow }) {
  const samoLogowanie = isOffline && brakTylkoTokenu();
  if (isOffline && !samoLogowanie) return <Ostrzezenie>Brak połączenia — dane mogą być nieaktualne{braki}.</Ostrzezenie>;
  const dlaczego = samoLogowanie ? brakPolaczenia() : powod;
  return (
    <Ostrzezenie onPonow={onPonow}>
      Nie udało się odświeżyć danych — mogą być nieaktualne{braki}.{dlaczego && ` ${dlaczego}`}
    </Ostrzezenie>
  );
}
