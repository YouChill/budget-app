import { useSearchParams } from 'react-router';
import { Bar, BarChart, CartesianGrid, Cell, Tooltip, XAxis, YAxis } from 'recharts';
import * as api from '../../services/energia';
import { ciagMiesiecy, jestOdczyt, miesiaceBezFaktury, oddanieMiesiaca, okresyFaktur, pelnyMiesiac, poborMiesiaca, poczatekFaktur, rachunkiBezOkresu, sumaZnanych } from './obliczenia';
import { KOLORY, dataPl, kwh, kwota, liczba, miesiacKrotko, miesiacRok, naOsi, okresPl, zeZnakiem, zl } from './format';
import { useDanePradu } from './useDanePradu';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, Przelacznik, PustyStan, SIATKA, Stan, Tabela, Wykres, Znacznik } from './wspolne';

const Uwagi = ({ m }) => (
  <>
    {!jestOdczyt(m) ? <Znacznik>brak danych</Znacznik>
      : !pelnyMiesiac(m) && <Znacznik ton="uwaga">niepełny: {liczba(Math.floor(m.kompletnosc_bil_proc))}%</Znacznik>}{' '}
    {m.godziny_szacowane > 0 && <Znacznik>szacunek Taurona: {m.godziny_szacowane} h</Znacznik>}
  </>
);

function Rachunki({ faktury, rok, model }) {
  const okresy = okresyFaktur(faktury);
  const wRoku = okresy.filter(o => o.od.slice(0, 4) <= rok && o.do.slice(0, 4) >= rok);
  const wiersze = [
    ...wRoku.map(o => ({ data: o.od, id: o.klucz, komorki: [
      <span key="o">{okresPl(o.od, o.do)}{o.dokumenty.length > 1 && <span className="block text-xs text-gray-500">razem dokumentów: {o.dokumenty.length}</span>}</span>,
      kwota(o.koszt),
    ] })),
    ...miesiaceBezFaktury(okresy, rok, api.dzis()).map(m => ({ data: m, id: m, komorki: [
      miesiacRok(m), <span key="b" className="text-gray-500">brak faktury</span>,
    ] })),
  ].sort((a, b) => b.data.localeCompare(a.data));
  const bezOkresu = rachunkiBezOkresu(faktury).length;
  const poczatek = poczatekFaktur(okresy);
  const zModelu = model.find(w => String(w.rok) === rok);
  return (
    <Karta tytul="Koszt według faktur" opis="Kwota dotyczy całego okresu faktury, razem z korektami i notami">
      {wiersze.length > 0 && <Tabela naglowki={['Okres', 'Kwota']} wiersze={wiersze} />}
      {!poczatek ? <p className="text-sm text-gray-600">Nie ma jeszcze faktur.</p>
        : poczatek > `${rok}-01-31` ? <p className="mt-2 text-sm text-gray-600">Faktury od {dataPl(poczatek)}.</p>
          : wiersze.length === 0 && <p className="text-sm text-gray-600">Żaden miesiąc tego roku jeszcze się nie skończył.</p>}
      {bezOkresu > 0 && <p className="mt-2 text-xs text-gray-500">Dokumenty bez okresu, pominięte: {bezOkresu}.</p>}
      {zModelu?.rachunek != null && (
        <p className="mt-3 text-sm text-gray-600">
          Sama energia według modelu zwrotu, bez opłat stałych, cały {rok}: <strong>{zl(zModelu.rachunek)}</strong>{' '}
          {zModelu.czy_prognoza && <Znacznik ton="info">prognoza</Znacznik>}
        </p>
      )}
    </Karta>
  );
}

function Miesiace({ wRoku }) {
  const dane = wRoku.map(m => ({ ...m, pobor: poborMiesiaca(m), oddanie: oddanieMiesiaca(m) }));
  const przezroczystosc = dane.map(m => <Cell key={m.miesiac} fillOpacity={pelnyMiesiac(m) ? 1 : 0.35} />);
  return (
    <Karta tytul="Pobór i oddanie" opis="kWh w miesiącu">
      <Legenda pozycje={[{ nazwa: 'Pobór', kolor: KOLORY.pobor }, { nazwa: 'Oddanie', kolor: KOLORY.oddanie }, { nazwa: 'Niepełny miesiąc', kolor: '#64748b', blady: true }]} />
      <Wykres opis="Pobór i oddanie w kolejnych miesiącach, kWh" wysokosc={240}>
        <BarChart data={dane} margin={MARGINES} barGap={2}>
          <CartesianGrid {...SIATKA} />
          <XAxis dataKey="miesiac" tickFormatter={miesiacKrotko} interval={0} {...OS} tick={{ ...OS.tick, fontSize: 10 }} axisLine={{ stroke: '#e2e8f0' }} />
          <YAxis {...OS} axisLine={false} width={42} tickFormatter={naOsi} />
          <Tooltip content={<Dymek tytul={m => miesiacRok(m.miesiac)} wiersze={m => [
            { nazwa: 'Pobór', wartosc: kwh(m.pobor), kolor: KOLORY.pobor },
            { nazwa: 'Oddanie', wartosc: kwh(m.oddanie), kolor: KOLORY.oddanie },
            jestOdczyt(m) && !pelnyMiesiac(m) && { nazwa: 'Kompletność', wartosc: `${liczba(Math.floor(m.kompletnosc_bil_proc))}%` },
          ]} />} />
          <Bar dataKey="pobor" fill={KOLORY.pobor} maxBarSize={20} radius={[4, 4, 0, 0]}>{przezroczystosc}</Bar>
          <Bar dataKey="oddanie" fill={KOLORY.oddanie} maxBarSize={20} radius={[4, 4, 0, 0]}>{przezroczystosc}</Bar>
        </BarChart>
      </Wykres>
      <Tabela naglowki={['Miesiąc', 'Pobór', 'Oddanie', 'Saldo']} wiersze={[...dane].reverse().map(m => ({
        id: m.miesiac,
        komorki: [<span key="m"><span className="capitalize">{miesiacRok(m.miesiac).split(' ')[0]}</span> <Uwagi m={m} /></span>, liczba(m.pobor), liczba(m.oddanie), zeZnakiem(m.saldo_rozliczenia_kwh)],
      }))} />
    </Karta>
  );
}

const pobierz = async () => {
  const [miesieczne, faktury, model] = await Promise.all([api.getMiesieczne(), api.getFaktury(), api.getModelZwrotu()]);
  return { miesieczne: ciagMiesiecy(miesieczne), faktury, model };
};

export default function Zuzycie() {
  const [parametry, ustawParametry] = useSearchParams();
  const zapytanie = useDanePradu('zuzycie', pobierz);
  return (
    <Stan zapytanie={zapytanie}>
      {({ miesieczne, faktury, model }) => {
        const zFaktur = okresyFaktur(faktury).flatMap(o => [o.od, o.do]);
        const lata = [...new Set([...miesieczne.map(m => m.miesiac), ...zFaktur].map(d => d.slice(0, 4)))].sort();
        if (!lata.length) return <PustyStan />;
        const rok = lata.includes(parametry.get('rok')) ? parametry.get('rok') : lata.at(-1);
        const wRoku = miesieczne.filter(m => m.miesiac.startsWith(rok));
        const niepelne = wRoku.filter(m => !pelnyMiesiac(m)).length;
        const uwaga = niepelne ? `miesiące niepełne lub bez danych: ${niepelne}` : undefined;
        const wybierz = (id) => ustawParametry(p => { p.set('rok', id); return p; }, { replace: true });
        return (
          <>
            <Przelacznik etykieta="Rok" opcje={lata.map(id => ({ id, nazwa: id }))} wybrana={rok} onZmiana={wybierz} />
            {wRoku.length > 0 && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <Kafelek tytul="Pobór z sieci" wartosc={kwh(sumaZnanych(wRoku.map(poborMiesiaca)))} opis={uwaga} />
                  <Kafelek tytul="Oddanie do sieci" wartosc={kwh(sumaZnanych(wRoku.map(oddanieMiesiaca)))} opis={uwaga} />
                  <Kafelek className="col-span-2 sm:col-span-1" tytul="Saldo do rozliczenia" wartosc={saldoTekst(wRoku)} opis="pobór minus oddanie, które można odebrać; na minusie: nadwyżka" />
                </div>
                <Miesiace wRoku={wRoku} />
              </>
            )}
            <Rachunki faktury={faktury} rok={rok} model={model} />
          </>
        );
      }}
    </Stan>
  );
}

function saldoTekst(wRoku) {
  const saldo = sumaZnanych(wRoku.map(m => m.saldo_rozliczenia_kwh));
  return saldo === null ? '—' : `${zeZnakiem(saldo)} kWh`;
}
