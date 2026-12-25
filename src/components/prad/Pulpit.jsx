import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import * as api from '../../services/energia';
import { usePobranie } from '../../hooks/usePobranie';
import { formatCurrency } from '../../utils/calculations';
import { formatOsKwot } from '../../utils/format';
import { POZYCJE } from '../../nawigacja/konfiguracja';
import Ikona from '../../nawigacja/ikony';
import { ileDni, irr, okresyFaktur, pelnyMiesiac } from './obliczenia';
import { KOLORY, dataPl, kwh, liczba, miesiacRok, okresPl, zl } from './format';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, SIATKA, Stan, Szczegoly, Tabela, Znacznik } from './wspolne';

const NIESWIEZE_DNI = 14;
const procent = (u) => (u == null ? '—' : `${liczba(u * 100, 1)}%`);

function Naglowek({ p, horyzont, wariantB }) {
  const stopa = procent(irr(p.przeplywy));
  const zwrot = p.data_zwrotu ? miesiacRok(p.data_zwrotu) : `po ${horyzont} r.`;
  const stan = `stan na koniec ${p.ostatni_rok_danych}`;
  const udzial = Math.min(100, Math.max(0, (100 * p.zaoszczedzone) / p.koszt_netto));
  if (wariantB) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Kafelek tytul="Zwrot inwestycji" wartosc={zwrot} opis={`prognoza, po ${liczba(p.okres_zwrotu_lat, 1)} roku`} />
        <Kafelek tytul="Zostało do zwrotu" wartosc={zl(p.pozostalo)} opis={stan} />
        <Kafelek tytul="IRR" wartosc={stopa} opis={`rocznie, z prognozą do ${horyzont}`} />
        <Kafelek tytul="Oszczędność roczna" wartosc={zl(p.oszczednosc_roczna)} opis="średnia z ostatnich lat" />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="rounded-3xl bg-gradient-to-br from-indigo-500 to-purple-600 p-5 sm:p-6 text-white shadow-lg">
        <p className="text-sm font-medium text-white/90">Inwestycja zwróci się (prognoza)</p>
        <p className="mt-1 text-3xl sm:text-5xl font-bold tracking-tight">{zwrot}</p>
        <div className="mt-5 h-2.5 rounded-full bg-white/25 overflow-hidden" role="img" aria-label={`Zwrócone ${liczba(udzial)}% kosztu`}>
          <div className="h-full rounded-full bg-white" style={{ width: `${udzial}%` }} />
        </div>
        <div className="mt-3 flex flex-wrap justify-between gap-x-6 gap-y-1 text-sm">
          <span>Zostało <strong className="text-lg">{zl(p.pozostalo)}</strong> z {zl(p.koszt_netto)}</span>
          <span className="text-white/90 self-end">{stan}</span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Kafelek tytul="Oszczędność roczna" wartosc={zl(p.oszczednosc_roczna)} opis="średnia z ostatnich lat" />
        <Kafelek tytul="IRR" wartosc={stopa} opis={`rocznie, z prognozą do ${horyzont}`} />
      </div>
    </div>
  );
}

const slupki = (dane) => dane.map(w => <Cell key={w.rok} fill={KOLORY.pobor} fillOpacity={w.czy_prognoza ? 0.35 : 1} />);

function Zwrot({ model, wariantB }) {
  const dymek = (
    <Tooltip content={<Dymek tytul={w => `${w.rok}${w.czy_prognoza ? ' (prognoza)' : ''}`} wiersze={w => [
      { nazwa: 'Oszczędność', wartosc: zl(w.oszczednosc), kolor: KOLORY.pobor },
      { nazwa: w.pozostalo > 0 ? 'Zostało do zwrotu' : 'Zysk po zwrocie', wartosc: zl(Math.abs(w.pozostalo)), kolor: KOLORY.oddanie },
    ]} />} />
  );
  const osie = [
    <CartesianGrid key="s" {...SIATKA} />,
    <XAxis key="x" dataKey="rok" {...OS} axisLine={{ stroke: '#e2e8f0' }} />,
    <YAxis key="y" {...OS} axisLine={false} tickFormatter={formatOsKwot} width={42} />,
    <ReferenceLine key="0" y={0} stroke="#94a3b8" />,
  ];
  const linia = <Line dataKey="pozostalo" stroke={KOLORY.oddanie} strokeWidth={2} dot={{ r: 3, fill: KOLORY.oddanie }} />;
  const prognoza = { nazwa: 'Prognoza', kolor: KOLORY.pobor, blady: true };
  const naLinii = { nazwa: 'Zostało do zwrotu (poniżej zera: zysk)', kolor: KOLORY.oddanie, linia: true };
  const ostatni = model.filter(w => !w.czy_prognoza).at(-1)?.rok;
  return (
    <Karta tytul="Zwrot rok po roku" opis={`Dane do ${ostatni} r., dalej prognoza`}>
      {wariantB ? (
        <>
          <Legenda pozycje={[{ nazwa: 'Oszczędność w roku', kolor: KOLORY.pobor }, prognoza, naLinii]} />
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart data={model} margin={MARGINES}>
              {osie}{dymek}
              <Bar dataKey="oszczednosc" maxBarSize={24} radius={[4, 4, 0, 0]}>{slupki(model)}</Bar>
              {linia}
            </ComposedChart>
          </ResponsiveContainer>
        </>
      ) : (
        <>
          <Legenda pozycje={[{ nazwa: 'Oszczędność w roku', kolor: KOLORY.pobor }, prognoza]} />
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={model} margin={MARGINES}>
              {osie}{dymek}
              <Bar dataKey="oszczednosc" maxBarSize={24} radius={[4, 4, 0, 0]}>{slupki(model)}</Bar>
            </BarChart>
          </ResponsiveContainer>
          <div className="mt-6"><Legenda pozycje={[naLinii]} /></div>
          <ResponsiveContainer width="100%" height={200}>
            <ComposedChart data={model} margin={MARGINES}>
              {osie}{dymek}
              <ReferenceLine x={ostatni} stroke="#64748b" strokeDasharray="6 4" label={{ value: 'prognoza →', position: 'insideTopLeft', fontSize: 11, fill: '#64748b' }} />
              {linia}
            </ComposedChart>
          </ResponsiveContainer>
        </>
      )}
      <Szczegoly>
        <Tabela naglowki={['Rok', 'Oszczędność', 'Razem', 'Zostało']} wiersze={model.map(w => ({
          id: w.rok,
          komorki: [<span key="r">{w.rok} {w.czy_prognoza && <Znacznik ton="info">prognoza</Znacznik>}</span>, zl(w.oszczednosc), zl(w.skumulowana), zl(w.pozostalo)],
        }))} />
      </Szczegoly>
    </Karta>
  );
}

function Ostatnio({ miesieczne, faktury }) {
  const m = miesieczne.filter(pelnyMiesiac).at(-1);
  const okres = okresyFaktur(faktury)[0];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <Karta tytul="Ostatni pełny miesiąc" opis={m && miesiacRok(m.miesiac)}>
        {m && (
          <dl className="grid grid-cols-3 gap-2 text-sm">
            {[['Pobór', m.pobor_bil_kwh], ['Oddanie', m.oddanie_bil_kwh], ['Pompa', m.ogrzewanie_kwh + m.cwu_kwh]].map(([nazwa, ile]) => (
              <div key={nazwa}><dt className="text-gray-500">{nazwa}</dt><dd className="font-semibold text-gray-800">{kwh(ile)}</dd></div>
            ))}
          </dl>
        )}
      </Karta>
      <Karta tytul="Ostatni rachunek" opis={okres && okresPl(okres.od, okres.do)}>
        {okres && <p className="text-2xl font-bold text-gray-800">{okres.koszt == null ? 'brak kwoty' : formatCurrency(okres.koszt)}</p>}
      </Karta>
    </div>
  );
}

function StanDanych({ stan }) {
  const stare = stan.filter(z => ileDni(z.do, api.dzis()) > NIESWIEZE_DNI);
  return (
    <Karta tytul="Stan danych">
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600">
        {stan.map(z => <li key={z.zrodlo}>{z.zrodlo} do <span className="font-medium text-gray-800">{dataPl(z.do)}</span></li>)}
      </ul>
      {stare.length > 0 && (
        <p className="mt-3 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          Dane starsze niż {NIESWIEZE_DNI} dni: {stare.map(z => z.zrodlo).join(', ')}. Uruchom <code>energia sync</code> na Macu.
        </p>
      )}
    </Karta>
  );
}

// Wariant A przejść na telefonie: lista pozostałych widoków na dole pulpitu.
const Przejscia = () => (
  <nav aria-label="Widoki modułu Prąd" className="lg:hidden">
    <ul className="grid grid-cols-2 gap-3">
      {POZYCJE.filter(p => p.id.startsWith('prad-') && p.wPasku !== false && p.id !== 'prad-pulpit').map(p => (
        <li key={p.id}>
          <Link to={p.sciezka} className="flex items-center gap-2 min-h-14 rounded-2xl bg-white/80 border border-gray-100 shadow-sm px-3 text-sm font-medium text-gray-700">
            <span className="text-indigo-600"><Ikona nazwa={p.id} /></span>{p.etykieta}
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);

export default function Pulpit({ wariantB }) {
  const zapytanie = usePobranie('pulpit', async () => {
    const [model, podsumowanie, miesieczne, faktury, stan] = await Promise.all([
      api.getModelZwrotu(), api.getPodsumowanieZwrotu(), api.getMiesieczne(), api.getFaktury(), api.getStanDanych(),
    ]);
    return { model, podsumowanie, miesieczne, faktury, stan };
  });
  return (
    <Stan zapytanie={zapytanie}>
      {({ model, podsumowanie, miesieczne, faktury, stan }) => (
        <>
          <Naglowek p={podsumowanie} horyzont={model.at(-1).rok} wariantB={wariantB.includes('naglowek')} />
          {!wariantB.includes('przejscia') && <Przejscia />}
          <Ostatnio miesieczne={miesieczne} faktury={faktury} />
          <Zwrot model={model} wariantB={wariantB.includes('wykres')} />
          <StanDanych stan={stan} />
        </>
      )}
    </Stan>
  );
}
