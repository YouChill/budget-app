import { brakPolaczenia, niePobrano } from '../../lib/bladPobrania';
import { brakTylkoTokenu, sprawdzOdswiezanie } from '../../lib/odswiezanieTokenu';
import { POZYCJE, adresPozycji } from '../../nawigacja/konfiguracja';
import { wykorzystanieBudzetow } from '../../utils/budzety';
import { calculateExpenses, calculateIncome, formatCurrency, getMonthName } from '../../utils/calculations';
import { odmiana } from '../../utils/format';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const MIESIAC = POZYCJE.find(p => p.id === 'miesiac');

function Budzet({ wydano, limit, przekroczone }) {
  const procent = Math.round((wydano / limit) * 100);
  const kolor = procent >= 100 ? 'bg-rose-500' : procent >= 80 ? 'bg-amber-400' : 'bg-emerald-400';
  return (
    <div className="text-sm text-gray-600">
      <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
        <div className={`h-2 ${kolor}`} style={{ width: `${Math.min(procent, 100)}%` }} />
      </div>
      <p className="mt-1">Budżet: {procent}% ({formatCurrency(wydano)} z {formatCurrency(limit)} w kategoriach z limitem)</p>
      {przekroczone.length > 0 && <p className="mt-1 font-medium text-rose-700">Limit wyczerpany: {przekroczone.join(', ')}</p>}
    </div>
  );
}

/** Bieżący miesiąc z tych samych danych i wzorów co widok Miesiąc. */
export default function KafelekWydatkow({ okres, isOffline, miesiac, budzety, kolejka, className }) {
  const { transakcje, isLoading, wczytany, niepobrany, powod } = miesiac;
  // Bez sieci ponawianie nic nie da; gdy nie odpowiada samo logowanie, ma sens.
  const onPonow = isOffline && !brakTylkoTokenu() ? null : () => {
    sprawdzOdswiezanie();
    if (!wczytany || niepobrany) miesiac.refresh();
    if (budzety.blad) budzety.refresh();
    if (kolejka.blad) kolejka.refresh();
  };
  const dlaczego = isOffline ? brakPolaczenia() : powod;
  // Bez sieci liczy się to, czego nie wczytano wcześniej: brak limitu i zastrzeżenia
  // wyglądałby jak miesiąc bez limitów i z kompletną sumą.
  const brakLimitow = isOffline ? !budzety.wczytane : budzety.blad;
  const brakLicznika = isOffline ? kolejka.wMiesiacu === null : kolejka.blad;
  const brakuje = [brakLimitow && 'limitów budżetów', brakLicznika && 'liczby operacji do rozliczenia'].filter(Boolean);
  const czegoBrakuje = brakuje.length > 0 && `${niePobrano(brakuje)}${brakLicznika ? ' Sumy mogą być niepełne.' : ''}`;
  const sprawdza = !isOffline && ((!budzety.wczytane && budzety.isLoading) || (kolejka.wMiesiacu === null && kolejka.isLoading));
  const czeka = kolejka.wMiesiacu ?? 0;
  const budzet = wykorzystanieBudzetow(transakcje, budzety.budgets, okres);

  return (
    <KafelekObszaru
      tytul="Wydatki"
      opis={getMonthName(okres.month, okres.year)}
      ikona="miesiac"
      className={className}
      link={{ adres: adresPozycji(MIESIAC, { miesiac: okres }), etykieta: 'Zobacz miesiąc' }}
      wczytywanie={isLoading}
      brak={!isLoading && !wczytany && { tekst: `Nie udało się wczytać tego miesiąca.${dlaczego ? ` ${dlaczego}` : ''}`, onPonow }}
    >
      {transakcje.length === 0 ? (
        <p className="text-sm text-gray-600">W tym miesiącu nie ma jeszcze żadnych transakcji.</p>
      ) : (
        <>
          <Liczba podpis={`Przychody: ${formatCurrency(calculateIncome(transakcje))}`}>{formatCurrency(calculateExpenses(transakcje))}</Liczba>
          {budzet && <Budzet {...budzet} />}
        </>
      )}
      {czeka > 0 && (
        <Uwaga>
          {czeka} {odmiana(czeka, 'operacja', 'operacje', 'operacji')} z tego miesiąca {odmiana(czeka, 'czeka', 'czekają', 'czeka')} na rozliczenie — sumy są niepełne.
        </Uwaga>
      )}
      {isOffline || niepobrany ? (
        <Uwaga onPonow={onPonow}>Dane mogą być nieaktualne.{dlaczego && ` ${dlaczego}`}{czegoBrakuje && ` ${czegoBrakuje}`}</Uwaga>
      ) : czegoBrakuje ? (
        <Uwaga onPonow={onPonow}>{czegoBrakuje}</Uwaga>
      ) : sprawdza && (
        <p className="text-xs text-gray-500">Sprawdzam limity i operacje do rozliczenia…</p>
      )}
    </KafelekObszaru>
  );
}
