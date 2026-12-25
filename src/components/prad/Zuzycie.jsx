import { useSearchParams } from 'react-router';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import * as api from '../../services/energia';
import { usePobranie } from '../../hooks/usePobranie';
import { formatCurrency } from '../../utils/calculations';
import { miesiaceBezFaktury, okresyFaktur, pelnyMiesiac } from './obliczenia';
import { KOLORY, kwh, liczba, miesiacKrotko, miesiacRok, okresPl, zeZnakiem, zl } from './format';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, Przelacznik, SIATKA, Stan, Tabela, Znacznik } from './wspolne';

const suma = (w, pole) => w.reduce((s, m) => s + (m[pole] ?? 0), 0);

function Uwagi({ m }) {
  return (
    <>
      {!pelnyMiesiac(m) && <Znacznik ton="uwaga">niepełny: {liczba(Math.floor(m.kompletnosc_bil_proc))}%</Znacznik>}{' '}
      {m.godziny_szacowane > 0 && <Znacznik>szacunek Taurona: {m.godziny_szacowane} h</Znacznik>}
    </>
  );
}

function Rachunki({ faktury, rok, model }) {
  const okresy = okresyFaktur(faktury);
  const wRoku = okresy.filter(o => o.od.slice(0, 4) <= rok && o.do.slice(0, 4) >= rok);
  const wiersze = [
    ...wRoku.map(o => ({ data: o.od, id: o.klucz, komorki: [
      <span key="o">{okresPl(o.od, o.do)}{o.dokumenty.length > 1 && <span className="block text-xs text-gray-500">{o.dokumenty.length} dokumenty razem z korektami i notami</span>}</span>,
      o.koszt == null ? 'brak kwoty' : formatCurrency(o.koszt),
    ] })),
    ...miesiaceBezFaktury(okresy, rok, api.dzis()).map(m => ({ data: m, id: m, komorki: [
      <span key="m">{miesiacRok(m)}</span>, <span key="b" className="text-gray-500">brak faktury</span>,
    ] })),
  ].sort((a, b) => b.data.localeCompare(a.data));
  const zModelu = model.find(w => String(w.rok) === rok);
  return (
    <Karta tytul="Koszt według faktur" opis="Kwota dotyczy całego okresu faktury">
      <Tabela naglowki={['Okres', 'Kwota']} wiersze={wiersze} />
      {zModelu && (
        <p className="mt-3 text-sm text-gray-600">
          Rachunek za cały {rok} według modelu zwrotu: <strong>{zl(zModelu.rachunek)}</strong>{' '}
          {zModelu.czy_prognoza && <Znacznik ton="info">prognoza</Znacznik>}
        </p>
      )}
    </Karta>
  );
}

export default function Zuzycie() {
  const [parametry, ustawParametry] = useSearchParams();
  const zapytanie = usePobranie('zuzycie', async () => {
    const [miesieczne, faktury, model] = await Promise.all([api.getMiesieczne(), api.getFaktury(), api.getModelZwrotu()]);
    return { miesieczne, faktury, model };
  });
  return (
    <Stan zapytanie={zapytanie}>
      {({ miesieczne, faktury, model }) => {
        const lata = [...new Set(miesieczne.map(m => m.miesiac.slice(0, 4)))];
        const rok = lata.includes(parametry.get('rok')) ? parametry.get('rok') : lata.at(-1);
        const wRoku = miesieczne.filter(m => m.miesiac.startsWith(rok));
        const wybierz = (id) => ustawParametry(p => { p.set('rok', id); return p; }, { replace: true });
        const przezroczystosc = wRoku.map(m => <Cell key={m.miesiac} fillOpacity={pelnyMiesiac(m) ? 1 : 0.35} />);
        return (
          <>
            <Przelacznik etykieta="Rok" opcje={lata.map(id => ({ id, nazwa: id }))} wybrana={rok} onZmiana={wybierz} />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <Kafelek tytul="Pobór z sieci" wartosc={kwh(suma(wRoku, 'pobor_bil_kwh'))} />
              <Kafelek tytul="Oddanie do sieci" wartosc={kwh(suma(wRoku, 'oddanie_bil_kwh'))} />
              <Kafelek className="col-span-2 sm:col-span-1" tytul="Saldo" wartosc={`${zeZnakiem(suma(wRoku, 'saldo_rozliczenia_kwh'))} kWh`} opis="pobór minus 80% oddania; na minusie: nadwyżka" />
            </div>
            <Karta tytul="Pobór i oddanie" opis="kWh w miesiącu">
              <Legenda pozycje={[{ nazwa: 'Pobór', kolor: KOLORY.pobor }, { nazwa: 'Oddanie', kolor: KOLORY.oddanie }, { nazwa: 'Niepełny miesiąc', kolor: '#64748b', blady: true }]} />
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={wRoku} margin={MARGINES} barGap={2}>
                  <CartesianGrid {...SIATKA} />
                  <XAxis dataKey="miesiac" tickFormatter={miesiacKrotko} interval={0} {...OS} tick={{ ...OS.tick, fontSize: 10 }} axisLine={{ stroke: '#e2e8f0' }} />
                  <YAxis {...OS} axisLine={false} width={42} tickFormatter={n => liczba(n)} />
                  <Tooltip content={<Dymek tytul={m => miesiacRok(m.miesiac)} wiersze={m => [
                    { nazwa: 'Pobór', wartosc: kwh(m.pobor_bil_kwh), kolor: KOLORY.pobor },
                    { nazwa: 'Oddanie', wartosc: kwh(m.oddanie_bil_kwh), kolor: KOLORY.oddanie },
                    !pelnyMiesiac(m) && { nazwa: 'Kompletność', wartosc: `${liczba(Math.floor(m.kompletnosc_bil_proc))}%` },
                  ]} />} />
                  <Bar dataKey="pobor_bil_kwh" fill={KOLORY.pobor} maxBarSize={20} radius={[4, 4, 0, 0]}>{przezroczystosc}</Bar>
                  <Bar dataKey="oddanie_bil_kwh" fill={KOLORY.oddanie} maxBarSize={20} radius={[4, 4, 0, 0]}>{przezroczystosc}</Bar>
                </BarChart>
              </ResponsiveContainer>
              <Tabela naglowki={['Miesiąc', 'Pobór', 'Oddanie', 'Saldo']} wiersze={[...wRoku].reverse().map(m => ({
                id: m.miesiac,
                komorki: [<span key="m"><span className="capitalize">{miesiacRok(m.miesiac).split(' ')[0]}</span> <Uwagi m={m} /></span>, liczba(m.pobor_bil_kwh), liczba(m.oddanie_bil_kwh), zeZnakiem(m.saldo_rozliczenia_kwh)],
              }))} />
            </Karta>
            <Rachunki faktury={faktury} rok={rok} model={model} />
          </>
        );
      }}
    </Stan>
  );
}
