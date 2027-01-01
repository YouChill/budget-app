import { dzis } from '../../services/energia';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import { formatCurrency } from '../../utils/calculations';
import { miesiacDaty } from '../oszczednosci/obliczenia';
import { kosztNiepelny, ostatnieSpalanie, spalanie } from '../paliwo/obliczenia';
import { usePaliwo } from '../paliwo/usePaliwo';
import { dataPl, miesiacRok } from '../prad/format';
import { bezSieci } from './bezSieci';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const PALIWO = POZYCJE.find(p => p.id === 'paliwo');

/** Koszt paliwa w bieżącym miesiącu (z wydatków) i ostatnie spalanie. */
export default function KafelekPaliwa({ isOffline }) {
  const { dane, isLoading, blad, refresh } = usePaliwo({ enabled: !isOffline });
  const biezacy = miesiacDaty(dzis());
  const m = dane?.miesiace.find(x => x.miesiac === biezacy);
  const ostatnie = dane && ostatnieSpalanie(dane.tankowania);
  const pusto = dane && !dane.auta.length && !dane.miesiace.length;
  return (
    <KafelekObszaru
      tytul="Paliwo"
      opis={!isOffline && dane && !pusto ? miesiacRok(biezacy) : null}
      ikona="paliwo"
      wyciszony={pusto && !isOffline}
      link={isOffline ? null : { adres: PALIWO.sciezka, etykieta: pusto ? 'Dodaj auto' : 'Zobacz tankowania' }}
      wczytywanie={!dane && isLoading}
      brak={isOffline ? bezSieci('Te dane wymagają sieci.')
        : !dane && !isLoading && { tekst: 'Nie udało się wczytać danych o paliwie.', onPonow: refresh }}
    >
      {pusto ? <p className="text-sm text-gray-500">Nie ma jeszcze auta ani wydatków na paliwo.</p> : (
        <>
          {m?.koszt_wydatkow ? <Liczba podpis="z wydatków na paliwo">{formatCurrency(m.koszt_wydatkow)}</Liczba>
            : <p className="text-sm text-gray-600">W tym miesiącu nie ma jeszcze wydatków na paliwo.</p>}
          {ostatnie && <p className="text-sm text-gray-600">Ostatnie spalanie: {spalanie(ostatnie.spalanie_l_100km)} ({dataPl(ostatnie.data)})</p>}
        </>
      )}
      {kosztNiepelny(m) && <p className="text-xs text-gray-500">Części tankowań nie ma jeszcze w wydatkach.</p>}
      {blad && <Uwaga onPonow={refresh}>Nie udało się odświeżyć. Widać poprzednie dane.</Uwaga>}
    </KafelekObszaru>
  );
}
