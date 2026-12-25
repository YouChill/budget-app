import * as api from '../../services/energia';
import { usePobranie } from '../../hooks/usePobranie';
import { formatCurrency } from '../../utils/calculations';
import { okresyFaktur } from './obliczenia';
import { liczba, okresPl } from './format';
import { Karta, Stan, Tabela } from './wspolne';

const TYPY = { rozliczeniowa: 'Faktura', prognoza: 'Prognoza', korekta: 'Korekta', nota: 'Nota' };

export default function Taryfy() {
  const zapytanie = usePobranie('taryfy', async () => {
    const [faktury, taryfy] = await Promise.all([api.getFaktury(), api.getTaryfy()]);
    return { faktury, taryfy };
  });
  return (
    <Stan zapytanie={zapytanie}>
      {({ faktury, taryfy }) => (
        <>
          <Karta tytul="Faktury" opis="Koszt okresu to suma wszystkich jego dokumentów">
            <ul className="divide-y divide-gray-100">
              {okresyFaktur(faktury).map(o => (
                <li key={o.klucz}>
                  <details>
                    <summary className="flex items-center justify-between gap-3 min-h-12 cursor-pointer text-sm">
                      <span className="text-gray-800">{okresPl(o.od, o.do)}<span className="block text-xs text-gray-500">dokumenty: {o.dokumenty.length}</span></span>
                      <span className="font-semibold text-gray-800">{o.koszt == null ? 'brak kwoty' : formatCurrency(o.koszt)}</span>
                    </summary>
                    <ul className="pb-3 pl-3 space-y-1 text-sm text-gray-600">
                      {o.dokumenty.map(f => (
                        <li key={f.id} className="flex justify-between gap-3">
                          <span className="min-w-0 break-words">{TYPY[f.typ]} {f.numer}{f.uwagi && <span className="block text-xs text-gray-500">{f.uwagi}</span>}</span>
                          <span className="tabular-nums whitespace-nowrap">{f.kwota_brutto == null ? 'brak kwoty' : formatCurrency(f.kwota_brutto)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          </Karta>
          <Karta tytul="Taryfy" opis="Cena brutto za kWh">
            <Tabela naglowki={['Okres', 'Cena', 'Ponad limit']} wiersze={[...taryfy].reverse().map(t => ({
              id: t.id,
              komorki: [
                <span key="o">{okresPl(t.od, t.do)}<span className="block text-xs text-gray-500">{t.taryfa}</span></span>,
                `${liczba(t.cena_kwh_brutto, 2)} zł`,
                t.limit_kwh == null ? 'bez limitu' : <span key="l">{liczba(t.cena_ponad_limit_brutto, 2)} zł<span className="block text-xs text-gray-500">od {liczba(t.limit_kwh)} kWh</span></span>,
              ],
            }))} />
          </Karta>
        </>
      )}
    </Stan>
  );
}
