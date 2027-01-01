import KafelekWydatkow from './KafelekWydatkow';
import KafelekGazu from './KafelekGazu';
import KafelekKolejki from './KafelekKolejki';
import KafelekOszczednosci from './KafelekOszczednosci';
import KafelekPaliwa from './KafelekPaliwa';
import KafelekPradu from './KafelekPradu';
import KafelekWody from './KafelekWody';

/**
 * Strona startowa (#285): jeden kafelek na obszar. Dane miesiąca, budżetów i kolejki
 * przychodzą z Aplikacja.jsx, bo są wspólne z Miesiącem i paskami.
 */
export default function Pulpit({ okres, isOffline, miesiac, budzety, kolejka }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <KafelekWydatkow className="md:col-span-2" okres={okres} isOffline={isOffline} miesiac={miesiac} budzety={budzety} kolejka={kolejka} />
      <KafelekPradu isOffline={isOffline} />
      <KafelekGazu isOffline={isOffline} />
      <KafelekWody isOffline={isOffline} />
      <KafelekPaliwa isOffline={isOffline} />
      <KafelekOszczednosci isOffline={isOffline} />
      <KafelekKolejki isOffline={isOffline} kolejka={kolejka} />
    </div>
  );
}
