import * as api from '../../services/energia';
import { brakPolaczenia } from '../../lib/bladPobrania';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import { nieswieze, ostatniPelnyMiesiac } from '../prad/obliczenia';
import { dataPl, kwh, miesiacRok, zeZnakiem } from '../prad/format';
import { useDanePradu } from '../prad/useDanePradu';
import KafelekObszaru, { Liczba, Uwaga } from './KafelekObszaru';

const PRAD = POZYCJE.find(p => p.id === 'prad-podsumowanie');
const TABELE = ['energia'];
const ZRODLA = { eLicznik: 'licznik', Aquarea: 'pompa' };

const pobierz = async () => {
  const [miesieczne, stan] = await Promise.all([api.getMiesieczne(), api.getStanDanych()]);
  return { m: ostatniPelnyMiesiac(miesieczne), zrodla: stan.filter(z => ZRODLA[z.zrodlo]) };
};

function Porownanie({ pobor, rokTemu }) {
  if (pobor === null || !(rokTemu > 0)) return 'pobór z sieci';
  return `pobór z sieci, rok temu ${kwh(rokTemu)} (${zeZnakiem((pobor / rokTemu - 1) * 100)}%)`;
}

const Miesiac = ({ m }) => (
  <>
    <Liczba podpis={<Porownanie {...m} />}>{kwh(m.pobor)}</Liczba>
    <dl className="grid grid-cols-2 gap-2 text-sm">
      {[['Oddanie', m.oddanie], ['Pompa ciepła', m.pompa]].map(([nazwa, ile]) => (
        <div key={nazwa}><dt className="text-gray-500">{nazwa}</dt><dd className="font-semibold text-gray-800">{kwh(ile)}</dd></div>
      ))}
    </dl>
    {m.pompaNiepelna && <p className="text-xs text-gray-500">Pompa: dane z {m.dniPompy} z {m.dniMiesiaca} dni.</p>}
  </>
);

/** Ostatni miesiąc z kompletem odczytów; te same dane i reguły co moduł Prąd. */
export default function KafelekPradu({ isOffline }) {
  const { dane, isLoading, blad, refresh } = useDanePradu('kafelek', pobierz, { enabled: !isOffline, tabele: TABELE });
  const m = dane?.m;
  const zrodla = dane?.zrodla ?? [];
  const doKiedy = zrodla.map(z => `${ZRODLA[z.zrodlo]} ${z.do ? `do ${dataPl(z.do)}` : '— brak'}`).join(', ');
  const pusto = !m && zrodla.every(z => !z.do);
  return (
    <KafelekObszaru
      tytul="Prąd"
      opis={!isOffline && m ? miesiacRok(m.miesiac) : null}
      ikona="prad-podsumowanie"
      link={isOffline ? null : { adres: PRAD.sciezka, etykieta: 'Zobacz podsumowanie' }}
      wczytywanie={!dane && isLoading}
      brak={isOffline ? { tekst: `Te dane wymagają sieci. ${brakPolaczenia()}` }
        : !dane && !isLoading && { tekst: 'Nie udało się wczytać danych o prądzie.', onPonow: refresh }}
    >
      {m ? <Miesiac m={m} /> : (
        <p className="text-sm text-gray-600">{pusto ? 'Nie ma jeszcze danych o prądzie.' : 'Nie ma jeszcze miesiąca z kompletem odczytów.'}</p>
      )}
      {!pusto && (zrodla.some(z => nieswieze(z, api.dzis()))
        ? <Uwaga>Dane nie są świeże: {doKiedy}.</Uwaga>
        : <p className="text-xs text-gray-500">Dane: {doKiedy}.</p>)}
      {blad && <Uwaga onPonow={refresh}>Nie udało się odświeżyć. Widać poprzednie dane.</Uwaga>}
    </KafelekObszaru>
  );
}
