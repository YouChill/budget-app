import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts';
import * as api from '../../services/energia';
import { useOffline } from '../../hooks/useOffline';
import { formatOsKwot } from '../../utils/format';
import { NAWIGACJA } from '../../nawigacja/konfiguracja';
import Ikona from '../../nawigacja/ikony';
import { ciagMiesiecy, ileDni, irr, oddanieMiesiaca, okresyFaktur, pelnyMiesiac, poborMiesiaca, stanZwrotu, sumaZnanych } from './obliczenia';
import { KOLORY, dataPl, kwh, kwota, liczba, miesiacRok, okresPl, zl } from './format';
import { useDanePradu } from './useDanePradu';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, PustyStan, SIATKA, Stan, Szczegoly, Tabela, Wykres, Znacznik } from './wspolne';

const NIESWIEZE_DNI = 14;

function KafelekZwrotu({ p, stan, horyzont }) {
  const tytul = 'Zwrot inwestycji';
  if (stan.stan === 'brak') return <Kafelek tytul={tytul} wartosc="—" opis="brakuje ceny, parametru albo pełnego roku danych" />;
  if (stan.stan === 'poza') return <Kafelek tytul={tytul} wartosc={`po ${horyzont} roku`} opis="prognoza" />;
  const data = miesiacRok(p.data_zwrotu);
  return (
    <Kafelek tytul={tytul} wartosc={stan.stan === 'zwrocona' ? `Zwróciła się: ${data}` : data}
      opis={`${stan.prognoza ? 'prognoza, ' : ''}po ${liczba(p.okres_zwrotu_lat, 1)} roku`} />
  );
}

function KafelekSalda({ p, stan }) {
  if (stan.stan === 'zwrocona') {
    const { kwota: zysk, rok, prognoza } = stan.zysk;
    return <Kafelek tytul="Zysk po zwrocie" wartosc={zl(zysk)} opis={`na koniec ${rok}${prognoza ? ', prognoza' : ''}`} />;
  }
  const szacowane = p.lat_prognozy_w_historii;
  return (
    <Kafelek tytul="Zostało do zwrotu" wartosc={zl(p.pozostalo)}
      opis={p.ostatni_rok_danych
        ? `stan na koniec ${p.ostatni_rok_danych}${szacowane > 0 ? `, lata oszacowane: ${szacowane}` : ''}`
        : 'nie ma jeszcze pełnego roku danych'} />
  );
}

function Naglowek({ p, model }) {
  const horyzont = model.at(-1).rok;
  const stan = stanZwrotu(p, model, api.dzis());
  const stopa = irr(p.przeplywy);
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KafelekZwrotu p={p} stan={stan} horyzont={horyzont} />
      <KafelekSalda p={p} stan={stan} />
      <Kafelek tytul="IRR" wartosc={stopa === null ? '—' : `${liczba(stopa * 100, 1)}%`} opis={`rocznie, z prognozą do ${horyzont}`} />
      <Kafelek tytul="Oszczędność roczna" wartosc={zl(p.oszczednosc_roczna)} opis="średnia z ostatnich pełnych lat" />
    </div>
  );
}

const zostalo = (ile) => (ile < 0 ? `zysk ${liczba(-ile)}` : liczba(ile));

function Zwrot({ model }) {
  const ostatni = model.filter(w => !w.czy_prognoza).at(-1)?.rok;
  const osie = [
    <CartesianGrid key="s" {...SIATKA} />,
    <XAxis key="x" dataKey="rok" {...OS} axisLine={{ stroke: '#e2e8f0' }} />,
    <YAxis key="y" {...OS} axisLine={false} tickFormatter={formatOsKwot} width={42} />,
    <ReferenceLine key="0" y={0} stroke="#94a3b8" />,
    <Tooltip key="t" content={<Dymek tytul={w => `${w.rok}${w.czy_prognoza ? ' (prognoza)' : ''}`} wiersze={w => [
      { nazwa: 'Oszczędność', wartosc: zl(w.oszczednosc), kolor: KOLORY.pobor },
      { nazwa: w.pozostalo < 0 ? 'Zysk po zwrocie' : 'Zostało do zwrotu', wartosc: zl(w.pozostalo == null ? null : Math.abs(w.pozostalo)), kolor: KOLORY.oddanie },
    ]} />} />,
  ];
  return (
    <Karta tytul="Zwrot rok po roku" opis={ostatni ? `Pełne dane do ${ostatni} r. Jasne słupki to prognoza` : 'Nie ma jeszcze pełnego roku danych, wszystkie lata to prognoza'}>
      <Legenda pozycje={[{ nazwa: 'Oszczędność w roku', kolor: KOLORY.pobor }, { nazwa: 'Prognoza', kolor: KOLORY.pobor, blady: true }]} />
      <Wykres opis="Oszczędność w kolejnych latach, dane i prognoza" wysokosc={200}>
        <BarChart data={model} margin={MARGINES}>
          {osie}
          <Bar dataKey="oszczednosc" maxBarSize={24} radius={[4, 4, 0, 0]}>
            {model.map(w => <Cell key={w.rok} fill={KOLORY.pobor} fillOpacity={w.czy_prognoza ? 0.35 : 1} />)}
          </Bar>
        </BarChart>
      </Wykres>
      <div className="mt-6"><Legenda pozycje={[{ nazwa: 'Zostało do zwrotu (poniżej zera: zysk)', kolor: KOLORY.oddanie, linia: true }]} /></div>
      <Wykres opis="Kwota do zwrotu na koniec kolejnych lat" wysokosc={200}>
        <LineChart data={model} margin={MARGINES}>
          {osie}
          {ostatni && <ReferenceLine x={ostatni} stroke="#64748b" strokeDasharray="6 4" label={{ value: 'prognoza →', position: 'insideTopLeft', fontSize: 11, fill: '#64748b' }} />}
          <Line dataKey="pozostalo" stroke={KOLORY.oddanie} strokeWidth={2} dot={{ r: 3, fill: KOLORY.oddanie }} />
        </LineChart>
      </Wykres>
      <Szczegoly>
        <p className="text-xs text-gray-500">Kwoty w zł, „Razem” i „Zostało” na koniec roku.</p>
        <Tabela naglowki={['Rok', 'Oszczędność', 'Razem', 'Zostało']} wiersze={model.map(w => ({
          id: w.rok,
          komorki: [<span key="r">{w.rok} {w.czy_prognoza && <Znacznik ton="info">prognoza</Znacznik>}</span>, liczba(w.oszczednosc), liczba(w.skumulowana), zostalo(w.pozostalo)],
        }))} />
      </Szczegoly>
    </Karta>
  );
}

function OstatniMiesiac({ m }) {
  const pompa = sumaZnanych([m.ogrzewanie_kwh, m.cwu_kwh]);
  const dniPompy = Math.min(m.dni_ogrzewanie ?? 0, m.dni_cwu ?? 0);
  return (
    <Karta tytul="Ostatni pełny miesiąc" opis={miesiacRok(m.miesiac)}>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        {[['Pobór', poborMiesiaca(m)], ['Oddanie', oddanieMiesiaca(m)], ['Pompa', pompa]].map(([nazwa, ile]) => (
          <div key={nazwa}><dt className="text-gray-500">{nazwa}</dt><dd className="font-semibold text-gray-800">{kwh(ile)}</dd></div>
        ))}
      </dl>
      {pompa !== null && dniPompy < m.dni_miesiaca && (
        <p className="mt-2 text-xs text-gray-500">Pompa: dane z {dniPompy} z {m.dni_miesiaca} dni.</p>
      )}
    </Karta>
  );
}

function Ostatnio({ miesieczne, faktury }) {
  const m = ciagMiesiecy(miesieczne).filter(pelnyMiesiac).at(-1);
  const okres = okresyFaktur(faktury)[0];
  if (!m && !okres) return null;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {m && <OstatniMiesiac m={m} />}
      {okres && (
        <Karta tytul="Ostatni rachunek" opis={okresPl(okres.od, okres.do)}>
          <p className="text-2xl font-bold text-gray-800">{kwota(okres.koszt)}</p>
        </Karta>
      )}
    </div>
  );
}

function StanDanych({ stan }) {
  const stare = stan.filter(z => !z.do || ileDni(z.do, api.dzis()) > NIESWIEZE_DNI);
  return (
    <Karta tytul="Stan danych">
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600">
        {stan.map(z => (
          <li key={z.zrodlo}>{z.zrodlo}{z.do ? ' do ' : ': '}<span className="font-medium text-gray-800">{z.do ? dataPl(z.do) : 'brak danych'}</span></li>
        ))}
      </ul>
      {stare.length > 0 && (
        <p className="mt-3 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          Brak danych z ostatnich {NIESWIEZE_DNI} dni: {stare.map(z => z.zrodlo).join(', ')}. Uruchom <code>energia sync</code> na Macu.
        </p>
      )}
    </Karta>
  );
}

// Telefon: widoki modułu, których nie ma w dolnym pasku.
const WEJSCIA = NAWIGACJA.moduly.find(m => m.id === 'prad').pozycje.filter(p => !NAWIGACJA.dolny.some(d => d.id === p.id));
const WEJSCIE = 'flex items-center gap-2 min-h-14 rounded-2xl bg-white/80 border border-gray-100 shadow-sm px-3 text-sm font-medium';

function Przejscia() {
  const { isOffline } = useOffline();
  return (
    <nav aria-label="Pozostałe widoki modułu Prąd" className="lg:hidden">
      <ul className="grid grid-cols-2 gap-3">
        {WEJSCIA.map(p => (
          <li key={p.id} className="only:col-span-2">
            {isOffline && p.offline === false ? (
              <a role="link" aria-disabled="true" aria-label={`${p.etykieta} — niedostępne offline`} title="Niedostępne offline" className={`${WEJSCIE} text-gray-300`}>
                <Ikona nazwa={p.id} />{p.etykieta}
              </a>
            ) : (
              <Link to={p.sciezka} className={`${WEJSCIE} text-gray-700`}>
                <span className="text-indigo-600"><Ikona nazwa={p.id} /></span>{p.etykieta}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

const BrakModelu = () => (
  <Karta tytul="Zwrot inwestycji">
    <p className="text-sm text-gray-600">
      Nie da się go policzyć bez kosztu inwestycji i daty uruchomienia. Wpisz je w pliku <code>parametry.toml</code> i zaimportuj na Macu.
    </p>
  </Karta>
);

const pobierz = async () => {
  const [model, podsumowanie, miesieczne, faktury, stan] = await Promise.all([
    api.getModelZwrotu(), api.getPodsumowanieZwrotu(), api.getMiesieczne(), api.getFaktury(), api.getStanDanych(),
  ]);
  return { model, podsumowanie, miesieczne, faktury, stan };
};

export default function Pulpit() {
  const zapytanie = useDanePradu('pulpit', pobierz);
  return (
    <Stan zapytanie={zapytanie}>
      {({ model, podsumowanie, miesieczne, faktury, stan }) => {
        const jestModel = podsumowanie !== null && model.length > 0;
        if (!jestModel && !faktury.length && stan.every(z => !z.do) && !ciagMiesiecy(miesieczne).length) return <PustyStan />;
        return (
          <>
            {jestModel ? <Naglowek p={podsumowanie} model={model} /> : <BrakModelu />}
            <Przejscia />
            <Ostatnio miesieczne={miesieczne} faktury={faktury} />
            {jestModel && <Zwrot model={model} />}
            <StanDanych stan={stan} />
          </>
        );
      }}
    </Stan>
  );
}
