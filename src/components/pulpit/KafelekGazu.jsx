import { dzis } from '../../services/energia';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import { formatCurrency } from '../../utils/calculations';
import { miesiacDaty } from '../oszczednosci/obliczenia';
import { jednostka, ostatniKoszt, ostatniPelny, polaczMiesiace } from '../media/obliczenia';
import { useMedia } from '../media/useMedia';
import { miesiacRok, zeZnakiem } from '../prad/format';
import { bezSieci } from './bezSieci';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const GAZ = POZYCJE.find(p => p.id === 'gaz');
const RODZAJE = ['gaz'];

/** Zużycie gazu w ostatnim miesiącu z kompletem danych i ostatni koszt z wydatków. */
export default function KafelekGazu({ isOffline }) {
  const { dane, isLoading, blad, refresh } = useMedia(RODZAJE, { enabled: !isOffline });
  const biezacy = miesiacDaty(dzis());
  const j = dane && jednostka(dane.zuzycie);
  const m = dane && ostatniPelny(polaczMiesiace(dane.zuzycie, dane.koszty, biezacy), j.pole);
  const koszt = dane && ostatniKoszt(dane.koszty, biezacy);
  const pusto = dane && !dane.zuzycie.length && !dane.koszty.length && !dane.odczyty.length && !dane.faktury.length;
  return (
    <KafelekObszaru
      tytul="Gaz"
      opis={!isOffline && m ? miesiacRok(m.miesiac) : null}
      ikona="gaz"
      wyciszony={pusto && !isOffline}
      link={isOffline ? null : { adres: GAZ.sciezka, etykieta: pusto ? 'Dodaj fakturę lub odczyt' : 'Zobacz zużycie i faktury' }}
      wczytywanie={!dane && isLoading}
      brak={isOffline ? bezSieci('Te dane wymagają sieci.')
        : !dane && !isLoading && { tekst: 'Nie udało się wczytać danych o gazie.', onPonow: refresh }}
    >
      {pusto ? <p className="text-sm text-gray-500">Nie ma jeszcze danych o gazie.</p> : (
        <>
          {m ? <Liczba podpis={`zużycie${m.szacowany ? ' szacowane' : ''}${m.rokTemu > 0 ? `, rok temu ${j.format(m.rokTemu)} (${zeZnakiem((m.zuzycie / m.rokTemu - 1) * 100)}%)` : ''}`}>{j.format(m.zuzycie)}</Liczba>
            : <p className="text-sm text-gray-600">Nie ma jeszcze miesiąca z pełnym zużyciem.</p>}
          {koszt && <p className="text-sm text-gray-600">Ostatni koszt: {formatCurrency(koszt.koszt)} ({miesiacRok(koszt.miesiac)})</p>}
        </>
      )}
      {blad && <Uwaga onPonow={refresh}>Nie udało się odświeżyć. Widać poprzednie dane.</Uwaga>}
    </KafelekObszaru>
  );
}
