import { brakPolaczenia } from '../../lib/bladPobrania';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import { odmiana } from '../../utils/format';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const KOLEJKA = POZYCJE.find(p => p.id === 'kolejka');

/** Operacje z wyciągów, które czekają na kategorię; wyciszony, gdy nic nie czeka. */
export default function KafelekKolejki({ isOffline, kolejka }) {
  const { wszystkie, wMiesiacu, isLoading, blad, refresh } = kolejka;
  const nieznane = wszystkie === null;
  // Baza bez migracji kolejki: nie ma czego pokazać.
  if (!isOffline && nieznane && !isLoading && !blad) return null;
  const pusta = wszystkie === 0 && !isOffline && !blad;
  return (
    <KafelekObszaru
      tytul="Do rozliczenia"
      ikona="kolejka"
      wyciszony={pusta}
      link={isOffline || pusta ? null : { adres: KOLEJKA.sciezka, etykieta: 'Rozlicz' }}
      wczytywanie={nieznane && isLoading}
      brak={isOffline ? { tekst: `Ta liczba wymaga sieci. ${brakPolaczenia()}` }
        : nieznane && blad && !isLoading && { tekst: 'Nie udało się pobrać liczby operacji.', onPonow: refresh }}
    >
      {pusta ? <p className="text-sm text-gray-500">Nic nie czeka na rozliczenie.</p> : (
        <Liczba podpis={wMiesiacu !== null && `w tym z bieżącego miesiąca: ${wMiesiacu}`}>
          {wszystkie} {odmiana(wszystkie, 'operacja', 'operacje', 'operacji')}
        </Liczba>
      )}
      {blad && <Uwaga onPonow={refresh}>Nie udało się odświeżyć. Liczba może być nieaktualna.</Uwaga>}
    </KafelekObszaru>
  );
}
