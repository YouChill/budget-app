import { dzis } from '../../services/energia';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import { formatCurrency } from '../../utils/calculations';
import { miesiacDaty } from '../oszczednosci/obliczenia';
import { brakRachunku, m3, ostatniPelny, polaczMiesiace, razem } from '../media/obliczenia';
import { useMedia } from '../media/useMedia';
import { miesiacRok, zeZnakiem } from '../prad/format';
import { bezSieci } from './bezSieci';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const WODA = POZYCJE.find(p => p.id === 'woda');
const RODZAJE = ['woda', 'scieki'];

/** Zużycie wody w ostatnim miesiącu z kompletem danych, ścieki z tego miesiąca i ostatni koszt obu. */
export default function KafelekWody({ isOffline }) {
  const { dane, isLoading, blad, refresh } = useMedia(RODZAJE, { enabled: !isOffline });
  const biezacy = miesiacDaty(dzis());
  const [woda, scieki] = RODZAJE.map(r => polaczMiesiace((dane?.zuzycie ?? []).filter(z => z.rodzaj === r), (dane?.koszty ?? []).filter(k => k.rodzaj === r), biezacy));
  const m = ostatniPelny(woda, 'zuzycie_m3');
  const s = m && scieki.get(m.miesiac);
  const koszt = [...razem({ woda, scieki }).values()].findLast(k => k.koszt > 0 && k.miesiac <= biezacy);
  const pusto = dane && !dane.zuzycie.length && !dane.koszty.length && !dane.odczyty.length && !dane.faktury.length;
  return (
    <KafelekObszaru
      tytul="Woda i ścieki"
      opis={!isOffline && m ? miesiacRok(m.miesiac) : null}
      ikona="woda"
      wyciszony={pusto && !isOffline}
      link={isOffline ? null : { adres: WODA.sciezka, etykieta: pusto ? 'Dodaj fakturę lub odczyt' : 'Zobacz zużycie i faktury' }}
      wczytywanie={!dane && isLoading}
      brak={isOffline ? bezSieci('Te dane wymagają sieci.')
        : !dane && !isLoading && { tekst: 'Nie udało się wczytać danych o wodzie i ściekach.', onPonow: refresh }}
    >
      {pusto ? <p className="text-sm text-gray-500">Nie ma jeszcze danych o wodzie i ściekach.</p> : (
        <>
          {m ? <Liczba podpis={`zużycie wody${m.szacowany ? ', szacowane' : ''}${m.rokTemu > 0 ? `, rok temu ${m3(m.rokTemu)} (${zeZnakiem((m.zuzycie / m.rokTemu - 1) * 100)}%)` : ''}`}>{m3(m.zuzycie)}</Liczba>
            : <p className="text-sm text-gray-600">Nie ma jeszcze miesiąca z pełnym zużyciem wody.</p>}
          {m && <p className="text-sm text-gray-600">Ścieki: {s?.pelny ? `${m3(s.zuzycie_m3)}${s.szacowany ? ', szacowane' : ''}` : 'brak pełnych danych za ten miesiąc'}</p>}
          {koszt && <p className="text-sm text-gray-600">Ostatni koszt: {formatCurrency(koszt.koszt)} ({[miesiacRok(koszt.miesiac), brakRachunku(koszt)].filter(Boolean).join(', ')})</p>}
        </>
      )}
      {blad && <Uwaga onPonow={refresh}>Nie udało się odświeżyć. Widać poprzednie dane.</Uwaga>}
    </KafelekObszaru>
  );
}
