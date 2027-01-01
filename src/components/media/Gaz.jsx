import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Tooltip, XAxis, YAxis } from 'recharts';
import { dzis as dzisiaj } from '../../services/energia';
import { formatCurrency } from '../../utils/calculations';
import { formatOsKwot } from '../../utils/format';
import Button from '../Button';
import { miesiacDaty, przesun } from '../oszczednosci/obliczenia';
import { PrzyciskEdycji } from '../prad/FormularzWpisu';
import { dataPl, liczba, miesiacKrotko, miesiacRok, naOsi, okresPl, zeZnakiem } from '../prad/format';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, Przelacznik, SIATKA, Stan, Szczegoly, Tabela, Wykres, Znacznik } from '../prad/wspolne';
import FormularzFaktury from './FormularzFaktury';
import FormularzOdczytu from './FormularzOdczytu';
import { jednostka, lata, m3, nazwaFaktury, ostatniPelny, polaczMiesiace, porownanieKosztu, porownanieZuzycia, rokObokRoku, zCena } from './obliczenia';
import { useMedia } from './useMedia';

const RODZAJE = ['gaz'];
const OSTATNICH = 6;
const KOLOR = '#6366f1';
const KOLOR_KOSZTU = '#0d9488';
const PRZED = '#cbd5e1';

const zlZaKwh = (n) => `${liczba(n, 3)} zł`;

function Kafelki({ miesiace, faktury, biezacy, j }) {
  const ostatni = ostatniPelny(miesiace, j.pole);
  const obecny = miesiace.get(biezacy);
  const poprzedni = miesiace.get(przesun(biezacy, -1));
  const [cena, wczesniejsza] = zCena(faktury, 'cena_kwh');
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <Kafelek tytul={ostatni ? `Zużycie, ${miesiacRok(ostatni.miesiac)}` : 'Zużycie'} wartosc={j.format(ostatni?.zuzycie)}
        opis={!ostatni ? 'potrzebna faktura albo dwa odczyty'
          : [ostatni.szacowany && 'szacowane', ostatni.rokTemu !== null ? `rok wcześniej ${j.format(ostatni.rokTemu)}` : 'ostatni miesiąc z kompletem danych'].filter(Boolean).join(', ')} />
      <Kafelek tytul="Koszt w tym miesiącu" wartosc={formatCurrency(obecny?.koszt ?? 0)}
        opis={obecny?.czekaja_na_bank ? 'z wydatków, czeka na potwierdzenie z banku'
          : poprzedni?.koszt != null ? `${miesiacRok(poprzedni.miesiac)}: ${formatCurrency(poprzedni.koszt)}` : 'z wydatków na gaz'} />
      <Kafelek tytul="Cena 1 kWh" wartosc={cena ? zlZaKwh(cena.cena_kwh) : '—'}
        opis={!cena ? 'potrzebne rozliczenie z kWh i kwotą' : `${okresPl(cena.okres_od, cena.okres_do)}${wczesniejsza ? `, wcześniej ${zlZaKwh(wczesniejsza.cena_kwh)}` : ''}`} />
    </div>
  );
}

const Wiersz = ({ nazwa, p, rok, format, dopisek }) => p && (
  <p className="text-sm text-gray-600">
    {nazwa}: <span className="font-semibold text-gray-800">{format(p.razem)}</span>{dopisek}
    {p.przed !== null && `. ${p.wszystkie ? `W tych samych miesiącach ${rok - 1}: ${format(p.przed)}`
      : `W miesiącach znanych w obu latach: ${format(p.wspolne)}, a w ${rok - 1} ${format(p.przed)}`}${p.zmiana !== null ? ` (${zeZnakiem(p.zmiana)}%)` : ''}`}.
  </p>
);

function Rok({ miesiace, biezacy, j }) {
  const dostepne = lata(miesiace);
  const obecny = biezacy.slice(0, 4);
  const [wybrany, setWybrany] = useState(null);
  const rok = dostepne.includes(wybrany) ? wybrany : dostepne.includes(obecny) ? obecny : dostepne.at(-1);
  const wiersze = rokObokRoku(miesiace, rok, j.pole);
  const maPrzed = dostepne.includes(String(rok - 1));
  const zuzycie = porownanieZuzycia(wiersze);
  const koszt = porownanieKosztu(wiersze, biezacy);
  const niepewny = (w) => w.zuzycie !== null && (w.szacowany || !w.pelny);
  const opisStanu = (w) => (w.zuzycie === null ? '' : !w.pelny ? 'niepełny' : w.szacowany ? 'szacowany' : '');
  const wykres = (pole, kolor, osY, format) => (
    <BarChart data={wiersze} margin={MARGINES} barGap={1}>
      <CartesianGrid {...SIATKA} />
      <XAxis dataKey="miesiac" {...OS} axisLine={{ stroke: '#e2e8f0' }} tickFormatter={miesiacKrotko} />
      {osY}
      <Tooltip cursor={{ fill: '#f1f5f9' }} content={<Dymek tytul={w => miesiacRok(w.miesiac)} wiersze={w => [
        w[pole] !== null && { nazwa: rok, wartosc: `${format(w[pole])}${pole === 'zuzycie' && opisStanu(w) ? `, ${opisStanu(w)}` : ''}`, kolor },
        w[`${pole}Przed`] !== null && { nazwa: String(rok - 1), wartosc: format(w[`${pole}Przed`]), kolor: PRZED },
      ]} />} />
      {maPrzed && <Bar dataKey={`${pole}Przed`} fill={PRZED} maxBarSize={18} radius={[3, 3, 0, 0]} />}
      <Bar dataKey={pole} fill={kolor} maxBarSize={18} radius={[3, 3, 0, 0]}>
        {wiersze.map(w => <Cell key={w.miesiac} fillOpacity={pole === 'zuzycie' && niepewny(w) ? 0.45 : 1} />)}
      </Bar>
    </BarChart>
  );
  const legenda = (nazwa, kolor, blady) => (
    <Legenda pozycje={[{ nazwa: `${nazwa} ${rok}`, kolor }, maPrzed && { nazwa: String(rok - 1), kolor: PRZED }, blady && { nazwa: 'szacowane albo niepełne', kolor, blady: true }].filter(Boolean)} />
  );
  return (
    <Karta tytul={`Rok ${rok}`}>
      <div className="space-y-4">
        {dostepne.length > 1 && <Przelacznik etykieta="Rok" opcje={dostepne.map(r => ({ id: r, nazwa: r }))} wybrana={rok} onZmiana={setWybrany} />}
        <div className="space-y-1">
          <Wiersz nazwa="Zużycie" p={zuzycie} rok={rok} format={j.format} dopisek={zuzycie && (zuzycie.miesiecy < 12 || zuzycie.szacowane)
            && ` (${[zuzycie.miesiecy < 12 && `pełne miesiące: ${zuzycie.miesiecy}`, zuzycie.szacowane && 'częściowo szacowane'].filter(Boolean).join(', ')})`} />
          <Wiersz nazwa={rok === obecny ? 'Koszt do końca poprzedniego miesiąca' : 'Koszt'} p={koszt} rok={rok} format={formatCurrency} />
        </div>
        {wiersze.some(w => w.zuzycie !== null || w.zuzyciePrzed !== null) && (
          <div>
            {legenda(`Zużycie, ${j.nazwa},`, KOLOR, wiersze.some(niepewny))}
            <Wykres opis={`Zużycie gazu w miesiącach roku ${rok}`} wysokosc={220}>{wykres('zuzycie', KOLOR, <YAxis {...OS} axisLine={false} tickFormatter={naOsi} width={46} />, j.format)}</Wykres>
          </div>
        )}
        {wiersze.some(w => w.koszt !== null || w.kosztPrzed !== null) && (
          <div>
            {legenda('Koszt z wydatków', KOLOR_KOSZTU)}
            <Wykres opis={`Koszt gazu w miesiącach roku ${rok}`} wysokosc={200}>{wykres('koszt', KOLOR_KOSZTU, <YAxis {...OS} axisLine={false} tickFormatter={formatOsKwot} width={46} />, formatCurrency)}</Wykres>
          </div>
        )}
      </div>
      <Szczegoly>
        <p className="text-xs text-gray-500">Koszt w zł trafia do miesiąca zapłaty, a zużycie do miesiąca, w którym było.</p>
        <Tabela naglowki={['Miesiąc', 'm³', ...(j.nazwa === 'kWh' ? ['kWh'] : []), 'Koszt']} wiersze={wiersze.map(w => {
          const m = miesiace.get(w.miesiac);
          return {
            id: w.miesiac, komorki: [
              <>{miesiacRok(w.miesiac)}{opisStanu(w) && <span className="block text-xs text-gray-500">{opisStanu(w)}</span>}</>,
              liczba(m?.zuzycie_m3, 1), ...(j.nazwa === 'kWh' ? [liczba(m?.zuzycie_kwh)] : []), liczba(w.koszt, 2),
            ],
          };
        })} />
      </Szczegoly>
    </Karta>
  );
}

/** Kilka pierwszych wpisów, reszta zwinięta. */
const Lista = ({ wpisy, wiersz }) => (
  <>
    <ul className="divide-y divide-gray-100">{wpisy.slice(0, OSTATNICH).map(wiersz)}</ul>
    {wpisy.length > OSTATNICH && (
      <Szczegoly tytul={`Starsze (${wpisy.length - OSTATNICH})`}><ul className="divide-y divide-gray-100">{wpisy.slice(OSTATNICH).map(wiersz)}</ul></Szczegoly>
    )}
  </>
);

function Faktura({ f, onEdytuj }) {
  const szczegoly = [f.zuzycie_m3 != null && m3(f.zuzycie_m3), f.zuzycie_kwh != null && `${liczba(f.zuzycie_kwh)} kWh`, f.cena_kwh != null && `${zlZaKwh(f.cena_kwh)}/kWh`].filter(Boolean);
  return (
    <li className="py-3 flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="font-medium text-gray-800">{okresPl(f.okres_od, f.okres_do)}</p>
        <p className="text-sm text-gray-500 break-words">{nazwaFaktury(f)}</p>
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
        <div className="-mr-2"><PrzyciskEdycji opis={`${nazwaFaktury(f)}, ${okresPl(f.okres_od, f.okres_do)}`} onClick={onEdytuj} /></div>
      </div>
    </li>
  );
}

const Odczyt = ({ o, onEdytuj }) => (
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

/** Gaz (#287): zużycie z faktur i odczytów, koszt z wydatków, cena z rozliczeń. */
export default function Gaz() {
  const zapytanie = useMedia(RODZAJE);
  const [okno, setOkno] = useState(null); // { faktura } | { odczyt }, null w środku = nowy wpis
  const dzis = dzisiaj();
  const biezacy = miesiacDaty(dzis);
  const wspolne = { onZamknij: () => setOkno(null), onZmiana: zapytanie.refresh };
  return (
    <div className="space-y-6">
      <Stan zapytanie={zapytanie} czego="danych o gazie">
        {({ faktury, odczyty, zuzycie, koszty, osoby, sprzedawcy }) => {
          const miesiace = polaczMiesiace(zuzycie, koszty, biezacy);
          const j = jednostka(zuzycie);
          return (
            <>
              <div className="flex gap-2 sm:justify-end">
                <Button variant="secondary" onClick={() => setOkno({ odczyt: null })} className="flex-1 sm:flex-none min-h-11">Dodaj odczyt</Button>
                <Button onClick={() => setOkno({ faktura: null })} className="flex-1 sm:flex-none min-h-11">Dodaj fakturę</Button>
              </div>
              {miesiace.size > 0 ? (
                <>
                  <Kafelki miesiace={miesiace} faktury={faktury} biezacy={biezacy} j={j} />
                  <Rok miesiace={miesiace} biezacy={biezacy} j={j} />
                </>
              ) : (
                <Karta tytul="Nie ma jeszcze zużycia ani kosztów" opis="Zużycie policzymy z faktury albo z dwóch odczytów licznika. Koszty pokażą się z wydatków Mieszkanie, Gaz." />
              )}
              <Karta tytul="Faktury">
                {faktury.length ? <Lista wpisy={faktury} wiersz={f => <Faktura key={f.id} f={f} onEdytuj={() => setOkno({ faktura: f })} />} />
                  : <p className="text-sm text-gray-600">Nie ma jeszcze faktur. Koszty z wydatków widać także bez nich.</p>}
              </Karta>
              <Karta tytul="Odczyty licznika">
                {odczyty.length ? <Lista wpisy={odczyty} wiersz={o => <Odczyt key={o.id} o={o} onEdytuj={() => setOkno({ odczyt: o })} />} />
                  : <p className="text-sm text-gray-600">Nie ma jeszcze odczytów.</p>}
              </Karta>
              {okno?.faktura !== undefined && (
                <FormularzFaktury {...wspolne} rodzaj="gaz" zKwh wpis={okno.faktura} faktury={faktury} osoby={osoby}
                  sprzedawcy={[...new Set([...faktury.map(f => f.kontrahent).filter(Boolean), ...sprzedawcy])]} />
              )}
              {okno?.odczyt !== undefined && <FormularzOdczytu {...wspolne} licznik="gaz" wpis={okno.odczyt} odczyty={odczyty} dzis={dzis} />}
            </>
          );
        }}
      </Stan>
    </div>
  );
}
