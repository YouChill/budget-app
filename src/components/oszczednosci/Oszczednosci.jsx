import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts';
import { dzis } from '../../services/energia';
import { formatCurrency } from '../../utils/calculations';
import { formatOsKwot } from '../../utils/format';
import Button from '../Button';
import { PrzyciskEdycji } from '../prad/FormularzWpisu';
import { liczba, miesiacKrotko, miesiacRok } from '../prad/format';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, SIATKA, Stan, Szczegoly, Tabela, Wykres, Znacznik } from '../prad/wspolne';
import { Uwaga } from '../pulpit/KafelekObszaru';
import FormularzKonta from './FormularzKonta';
import FormularzSald from './FormularzSald';
import { OPAKOWANIA, RODZAJE, bezSaldaZa, kontaWMiesiacu, miesiacDaty, ostatniMiesiac, przesun, sumaSald, wedlugRodzaju } from './obliczenia';
import { opisZmianyKont, zmiana } from './format';
import { useOszczednosci } from './useOszczednosci';

const MIESIECY_NA_WYKRESIE = 24;
const KOLOR = '#6366f1';
const KOLOR_ZMIANY = '#0d9488';

function Kafelki({ m, wStanie }) {
  const emerytalne = wStanie.filter(k => k.opakowanie);
  const suma = sumaSald(emerytalne);
  const kont = opisZmianyKont(m);
  return (
    <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${emerytalne.length ? 'lg:grid-cols-3' : ''}`}>
      <Kafelek tytul="Stan łączny" wartosc={formatCurrency(m.stan)} opis={`koniec miesiąca: ${miesiacRok(m.miesiac)}`} />
      <Kafelek tytul="Przyrost w miesiącu" wartosc={m.przyrost === null ? '—' : zmiana(m.przyrost)}
        opis={m.przyrost === null ? 'to pierwszy miesiąc z saldami'
          : [!m.przyrost_pewny && 'niepewny, brakuje części sald', kont ? `osobno ${kont}` : 'wpłaty, odsetki i zmiana wyceny razem'].filter(Boolean).join('; ')} />
      {emerytalne.length > 0 && (
        <Kafelek tytul="W tym emerytalne" wartosc={formatCurrency(suma)} opis={`pozostałe: ${formatCurrency(m.stan - suma)}`} className="sm:col-span-2 lg:col-span-1" />
      )}
    </div>
  );
}

function Historia({ miesiace }) {
  const dane = miesiace.slice(-MIESIECY_NA_WYKRESIE);
  const niepelne = dane.some(m => !m.komplet);
  const osie = [
    <CartesianGrid key="s" {...SIATKA} />,
    <XAxis key="x" dataKey="miesiac" {...OS} axisLine={{ stroke: '#e2e8f0' }} tickFormatter={(m) => (m.slice(5, 7) === '01' ? m.slice(0, 4) : miesiacKrotko(m))} />,
    <YAxis key="y" {...OS} axisLine={false} tickFormatter={formatOsKwot} width={46} />,
    <ReferenceLine key="0" y={0} stroke="#94a3b8" />,
    <Tooltip key="t" cursor={{ fill: '#f1f5f9' }} content={<Dymek tytul={m => `${miesiacRok(m.miesiac)}${m.komplet ? '' : ' (brakuje części sald)'}`} wiersze={m => [
      { nazwa: 'Stan', wartosc: formatCurrency(m.stan), kolor: KOLOR },
      m.przyrost !== null && { nazwa: 'Przyrost', wartosc: zmiana(m.przyrost), kolor: KOLOR_ZMIANY },
      m.dodane > 0 && { nazwa: 'Konta dodane', wartosc: zmiana(m.dodane) },
      m.zamkniete > 0 && { nazwa: 'Konta zamknięte', wartosc: zmiana(-m.zamkniete) },
    ]} />} />,
  ];
  const slupki = (pole, kolor, niepewne) => (
    <BarChart data={dane} margin={MARGINES}>
      {osie}
      <Bar dataKey={pole} maxBarSize={28} radius={[4, 4, 0, 0]}>
        {dane.map(m => <Cell key={m.miesiac} fill={kolor} fillOpacity={niepewne(m) ? 0.35 : 1} />)}
      </Bar>
    </BarChart>
  );
  return (
    <Karta tytul="Historia" opis={miesiace.length > dane.length ? `Ostatnie ${MIESIECY_NA_WYKRESIE} miesiące, wszystkie są w tabeli niżej` : null}>
      <Legenda pozycje={[{ nazwa: 'Stan łączny', kolor: KOLOR }, ...(niepelne ? [{ nazwa: 'Brakuje części sald', kolor: KOLOR, blady: true }] : [])]} />
      <Wykres opis="Stan łączny na koniec kolejnych miesięcy" wysokosc={220}>{slupki('stan', KOLOR, m => !m.komplet)}</Wykres>
      {dane.some(m => m.przyrost !== null) && (
        <>
          <div className="mt-6"><Legenda pozycje={[
            { nazwa: 'Przyrost, bez kont dodanych i zamkniętych', kolor: KOLOR_ZMIANY },
            ...(dane.some(m => m.przyrost !== null && !m.przyrost_pewny) ? [{ nazwa: 'Niepewny', kolor: KOLOR_ZMIANY, blady: true }] : []),
          ]} /></div>
          <Wykres opis="Przyrost w kolejnych miesiącach" wysokosc={170}>{slupki('przyrost', KOLOR_ZMIANY, m => !m.przyrost_pewny)}</Wykres>
        </>
      )}
      <Szczegoly>
        <p className="text-xs text-gray-500">Kwoty w zł. Przyrost to wpłaty, wypłaty, odsetki i zmiana wyceny razem. „Konta” to salda dodanych minus zamkniętych.</p>
        <Tabela naglowki={['Miesiąc', 'Stan', 'Przyrost', 'Konta']} wiersze={miesiace.toReversed().map(m => ({
          id: m.miesiac,
          komorki: [
            <span key="m">{miesiacRok(m.miesiac)} {!m.komplet && <Znacznik ton="uwaga">niepełne</Znacznik>}</span>,
            liczba(m.stan, 2), m.przyrost === null ? '—' : `${m.przyrost > 0 ? '+' : ''}${liczba(m.przyrost, 2)}`,
            m.dodane || m.zamkniete ? liczba(m.dodane - m.zamkniete, 2) : '—',
          ],
        }))} />
      </Szczegoly>
    </Karta>
  );
}

function Konto({ k, miesiac, suma, onEdytuj }) {
  const udzial = k.saldo && suma > 0 ? (k.saldo.saldo / suma) * 100 : null;
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-gray-800 break-words">{k.nazwa}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <Znacznik>{RODZAJE[k.rodzaj]}</Znacznik>
            {k.opakowanie && <Znacznik ton="info">{OPAKOWANIA[k.opakowanie]}</Znacznik>}
            {k.zamkniete_od && <Znacznik ton="uwaga">zamknięte od: {miesiacRok(k.zamkniete_od)}</Znacznik>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-semibold text-gray-800 tabular-nums">{k.saldo ? formatCurrency(k.saldo.saldo) : 'brak salda'}</p>
          {k.saldo && k.saldo.miesiac !== miesiac && <p className="text-xs text-amber-800">{miesiacRok(k.saldo.miesiac)}</p>}
          <div className="-mr-2"><PrzyciskEdycji opis={k.nazwa} onClick={onEdytuj} /></div>
        </div>
      </div>
      {udzial !== null && (
        <div className="flex items-center gap-2">
          <div className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden"><div className="h-2 rounded-full" style={{ width: `${udzial}%`, backgroundColor: KOLOR }} /></div>
          <span className="w-10 text-right text-xs text-gray-500 tabular-nums">{liczba(udzial)}%</span>
        </div>
      )}
    </li>
  );
}

function Konta({ konta, wStanie, miesiac, onEdytuj, onDodaj }) {
  const suma = sumaSald(wStanie);
  const rodzaje = wedlugRodzaju(wStanie);
  const poza = konta.filter(k => !wStanie.some(w => w.id === k.id)).map(k => ({ ...k, saldo: null }));
  const otwarte = poza.filter(k => !k.zamkniete_od);
  const zamkniete = poza.filter(k => k.zamkniete_od);
  const wiersz = (k) => <Konto key={k.id} k={k} miesiac={miesiac} suma={suma} onEdytuj={() => onEdytuj(k)} />;
  return (
    <Karta tytul="Konta" akcja={<Button variant="secondary" onClick={onDodaj} className="shrink-0 min-h-11">Dodaj konto</Button>}>
      <ul className="divide-y divide-gray-100">{[...wStanie, ...otwarte].map(wiersz)}</ul>
      {rodzaje.length > 1 && (
        <Szczegoly tytul="Podział według rodzaju">
          <Tabela naglowki={['Rodzaj', 'Kwota', 'Udział']} wiersze={rodzaje.map(r => ({
            id: r.rodzaj, komorki: [RODZAJE[r.rodzaj], formatCurrency(r.suma), suma > 0 ? `${liczba((r.suma / suma) * 100)}%` : '—'],
          }))} />
        </Szczegoly>
      )}
      {zamkniete.length > 0 && (
        <Szczegoly tytul={`Zamknięte konta (${zamkniete.length})`}>
          <ul className="divide-y divide-gray-100">
            {zamkniete.map(k => (
              <li key={k.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 text-sm text-gray-700 break-words">{k.nazwa} <span className="text-gray-500">(od: {miesiacRok(k.zamkniete_od)})</span></span>
                <PrzyciskEdycji opis={k.nazwa} onClick={() => onEdytuj(k)} />
              </li>
            ))}
          </ul>
        </Szczegoly>
      )}
    </Karta>
  );
}

/** Oszczędności (#292): stan kont wpisywany raz w miesiącu. Nie wchodzi do sum Miesiąca i Roku. */
export default function Oszczednosci() {
  const zapytanie = useOszczednosci();
  const [okno, setOkno] = useState(null); // 'salda' | {} = nowe konto | konto
  const biezacy = miesiacDaty(dzis());
  const poprzedni = przesun(biezacy, -1);
  const zamknij = () => setOkno(null);
  return (
    <div className="space-y-6">
      <Stan zapytanie={zapytanie} czego="oszczędności">
        {({ konta, salda, miesiace }) => {
          const m = ostatniMiesiac(miesiace);
          const wStanie = m ? kontaWMiesiacu(konta, salda, m.miesiac) : [];
          const brakuje = bezSaldaZa(konta, salda, poprzedni);
          const wspolne = { salda, biezacy, onZamknij: zamknij, onZmiana: zapytanie.refresh };
          return (
            <>
              {!konta.length ? (
                <Karta tytul="Nie ma jeszcze kont" opis="Dodaj konto, lokatę albo inne oszczędności i raz w miesiącu wpisz ich saldo."
                  akcja={<Button onClick={() => setOkno({})} className="shrink-0 min-h-11">Dodaj konto</Button>} />
              ) : (
                <>
                  <div className="flex justify-end">
                    <Button onClick={() => setOkno('salda')} className="w-full sm:w-auto min-h-11">Wpisz salda za miesiąc</Button>
                  </div>
                  {brakuje.length > 0 && (
                    <Uwaga>Brakuje sald za {miesiacRok(poprzedni)}: {brakuje.map(k => k.nazwa).join(', ')}.</Uwaga>
                  )}
                  {m && <Kafelki m={m} wStanie={wStanie} />}
                  <Konta konta={konta} wStanie={wStanie} miesiac={m?.miesiac} onEdytuj={setOkno} onDodaj={() => setOkno({})} />
                  {m && <Historia miesiace={miesiace.filter(x => x.miesiac <= m.miesiac)} />}
                </>
              )}
              {okno === 'salda' && (
                <FormularzSald {...wspolne} konta={konta} miesiacStartowy={brakuje.length ? poprzedni : biezacy} />
              )}
              {okno && okno !== 'salda' && (
                <FormularzKonta {...wspolne} konto={okno.id ? okno : null} miesiacStartowy={poprzedni}
                  kolejnosc={Math.max(0, ...konta.map(k => k.kolejnosc)) + 1} />
              )}
            </>
          );
        }}
      </Stan>
    </div>
  );
}
