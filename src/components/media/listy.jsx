import { formatCurrency } from '../../utils/calculations';
import { PrzyciskEdycji } from '../prad/FormularzWpisu';
import { dataPl, liczba, okresPl } from '../prad/format';
import { Szczegoly, Znacznik } from '../prad/wspolne';
import { m3, nazwaFaktury, stanMiesiaca } from './obliczenia';

const OSTATNICH = 6;

/** Kilka pierwszych wpisów, reszta zwinięta. */
export const Lista = ({ wpisy, wiersz }) => (
  <>
    <ul className="divide-y divide-gray-100">{wpisy.slice(0, OSTATNICH).map(wiersz)}</ul>
    {wpisy.length > OSTATNICH && (
      <Szczegoly tytul={`Starsze (${wpisy.length - OSTATNICH})`}><ul className="divide-y divide-gray-100">{wpisy.slice(OSTATNICH).map(wiersz)}</ul></Szczegoly>
    )}
  </>
);

/** `rodzaj`: nazwa do pokazania, gdy na liście są różne; `cena`: gotowy tekst z ceną jednostki albo null. */
export function Faktura({ f, rodzaj, cena, onEdytuj }) {
  const nazwa = [rodzaj, nazwaFaktury(f)].filter(Boolean).join(', ');
  const szczegoly = [f.zuzycie_m3 != null && m3(f.zuzycie_m3), f.zuzycie_kwh != null && `${liczba(f.zuzycie_kwh)} kWh`, cena].filter(Boolean);
  return (
    <li className="py-3 flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="font-medium text-gray-800">{okresPl(f.okres_od, f.okres_do)}</p>
        <p className="text-sm text-gray-500 break-words">{nazwa}</p>
        {szczegoly.length > 0 && <p className="text-sm text-gray-600">{szczegoly.join(', ')}</p>}
        <div className="mt-1 flex flex-wrap gap-1.5">
          {f.czeka_na_bank && <Znacznik ton="info">czeka na bank, termin {dataPl(f.termin ?? f.wydatek_data)}</Znacznik>}
          {!f.transakcja_id && <Znacznik>bez wydatku</Znacznik>}
          {f.nachodzi_rozliczenie && <Znacznik ton="uwaga">okres nachodzi na inne rozliczenie</Znacznik>}
        </div>
        {f.uwagi && <p className="mt-1 text-sm text-gray-500 break-words">{f.uwagi}</p>}
      </div>
      <div className="shrink-0 text-right">
        {f.wydatek_kwota != null && <p className="font-semibold text-gray-800 tabular-nums">{formatCurrency(f.wydatek_kwota)}</p>}
        {f.udzial && <p className="text-xs text-gray-500 tabular-nums">{f.udzial} z {formatCurrency(f.kwota_pelna)}</p>}
        <div className="-mr-2"><PrzyciskEdycji opis={`${nazwa}, ${okresPl(f.okres_od, f.okres_do)}`} onClick={onEdytuj} /></div>
      </div>
    </li>
  );
}

export const Odczyt = ({ o, onEdytuj }) => (
  <li className="py-2 flex items-center justify-between gap-2">
    <div className="min-w-0">
      <p className="text-gray-800">{dataPl(o.data)}</p>
      {o.uwagi && <p className="text-sm text-gray-500 break-words">{o.uwagi}</p>}
    </div>
    <div className="shrink-0 flex items-center">
      <span className="font-medium text-gray-800 tabular-nums">{m3(o.stan_m3)}</span>
      <span className="-mr-2 ml-1"><PrzyciskEdycji opis={`odczyt z ${dataPl(o.data)}`} onClick={onEdytuj} /></span>
    </div>
  </li>
);

/** Liczba w tabeli z dopiskiem, gdy miesiąc jest szacowany albo niepełny. */
export const ZeStanem = ({ m, children }) => {
  const stan = stanMiesiaca(m);
  return <>{children}{stan && <span className="block text-xs text-gray-500">{stan}</span>}</>;
};
