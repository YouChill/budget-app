import { useEffect, useState } from 'react';
import { dzis } from '../../services/energia';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import { formatCurrency } from '../../utils/calculations';
import { miesiacRok } from '../prad/format';
import { opisZmianyKont, zmiana } from '../oszczednosci/format';
import { bezSaldaZa, miesiacDaty, ostatniMiesiac, przesun } from '../oszczednosci/obliczenia';
import { useOszczednosci } from '../oszczednosci/useOszczednosci';
import { bezSieci } from './bezSieci';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const OSZCZEDNOSCI = POZYCJE.find(p => p.id === 'oszczednosci');

/** Domyślnie zasłonięte (#292); zasłaniają się też po wyjściu z aplikacji. */
function Kwoty({ m }) {
  const [widoczne, setWidoczne] = useState(false);
  useEffect(() => {
    const zaslon = () => { if (document.hidden) setWidoczne(false); };
    document.addEventListener('visibilitychange', zaslon);
    return () => document.removeEventListener('visibilitychange', zaslon);
  }, []);
  const konta = opisZmianyKont(m);
  return (
    <button onClick={() => setWidoczne(w => !w)} aria-pressed={widoczne} aria-label={widoczne ? undefined : 'Pokaż kwoty oszczędności'}
      className="block w-full min-h-11 text-left rounded-xl">
      {widoczne ? (
        <Liczba podpis={(
          <>
            {m.przyrost === null ? 'pierwszy miesiąc z saldami' : `przyrost w miesiącu: ${zmiana(m.przyrost)}${m.przyrost_pewny ? '' : ' (niepewny)'}`}
            {m.przyrost !== null && konta && <span className="block">{konta}</span>}
            <span className="block mt-1 text-xs">Dotknij, żeby zasłonić.</span>
          </>
        )}>{formatCurrency(m.stan)}</Liczba>
      ) : <Liczba podpis="Dotknij, żeby pokazać kwoty."><span aria-hidden="true">•••••• zł</span></Liczba>}
    </button>
  );
}

/** Stan łączny z ostatniego miesiąca z saldami i przypomnienie o brakujących. */
export default function KafelekOszczednosci({ isOffline }) {
  const { dane, isLoading, blad, refresh } = useOszczednosci({ enabled: !isOffline });
  const m = dane && ostatniMiesiac(dane.miesiace);
  const poprzedni = przesun(miesiacDaty(dzis()), -1);
  const brakuje = dane ? bezSaldaZa(dane.konta, dane.salda, poprzedni).length : 0;
  const pusto = dane?.konta.length === 0;
  return (
    <KafelekObszaru
      tytul="Oszczędności"
      opis={!isOffline && m ? miesiacRok(m.miesiac) : null}
      ikona="oszczednosci"
      wyciszony={pusto && !isOffline}
      link={isOffline ? null : { adres: OSZCZEDNOSCI.sciezka, etykieta: pusto ? 'Dodaj konto' : brakuje ? 'Wpisz salda' : 'Zobacz oszczędności' }}
      wczytywanie={!dane && isLoading}
      brak={isOffline ? bezSieci('Te dane wymagają sieci.')
        : !dane && !isLoading && { tekst: 'Nie udało się wczytać oszczędności.', onPonow: refresh }}
    >
      {m ? <Kwoty m={m} /> : (
        <p className={`text-sm ${pusto ? 'text-gray-500' : 'text-gray-600'}`}>{pusto ? 'Nie ma jeszcze kont.' : 'Nie ma jeszcze żadnego salda.'}</p>
      )}
      {m && !m.komplet && <p className="text-xs text-gray-500">Część sald jest starsza niż {miesiacRok(m.miesiac)}.</p>}
      {brakuje > 0 && <p className="text-sm text-gray-600">Czas uzupełnić salda za {miesiacRok(poprzedni)}.</p>}
      {blad && <Uwaga onPonow={refresh}>Nie udało się odświeżyć. Widać poprzednie dane.</Uwaga>}
    </KafelekObszaru>
  );
}
