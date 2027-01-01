import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';
import { dzis as dzisiaj } from '../../services/energia';
import { formatCurrency } from '../../utils/calculations';
import { formatOsKwot } from '../../utils/format';
import Button from '../Button';
import { miesiacDaty, przesun } from '../oszczednosci/obliczenia';
import { PrzyciskEdycji } from '../prad/FormularzWpisu';
import { dataPl, liczba, miesiacKrotko, miesiacRok, naOsi } from '../prad/format';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, SIATKA, Stan, Szczegoly, Tabela, Wykres, Znacznik } from '../prad/wspolne';
import { Uwaga } from '../pulpit/KafelekObszaru';
import FormularzAuta from './FormularzAuta';
import FormularzTankowania from './FormularzTankowania';
import Laczenie from './Laczenie';
import OknoWydatku from './OknoWydatku';
import { doPolaczenia } from './laczenie';
import { PALIWA, aktywne, ciagMiesiecy, km, kosztKm, kosztNiepelny, ostatnieSpalanie, spalanie, srednieSpalanie, zlZaKm } from './obliczenia';
import { usePaliwo } from './usePaliwo';

const MIESIECY_NA_WYKRESIE = 24;
const OSTATNICH = 8;
const KOLOR = '#6366f1';
const KOLOR_SPALANIA = '#0d9488';

function Kafelki({ miesiace, tankowania, auta, biezacy }) {
  const m = miesiace.find(x => x.miesiac === biezacy);
  const poprzedni = miesiace.find(x => x.miesiac === przesun(biezacy, -1));
  const ostatnie = ostatnieSpalanie(tankowania);
  const rok = tankowania.filter(t => t.data >= przesun(biezacy, -11));
  const koszt = kosztKm(rok);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <Kafelek tytul="Koszt w tym miesiącu" wartosc={formatCurrency(m?.koszt_wydatkow ?? 0)}
        opis={poprzedni ? `${miesiacRok(poprzedni.miesiac)}: ${formatCurrency(poprzedni.koszt_wydatkow)}` : 'z wydatków na paliwo'} />
      <Kafelek tytul="Ostatnie spalanie" wartosc={spalanie(ostatnie?.spalanie_l_100km)}
        opis={ostatnie ? [dataPl(ostatnie.data), auta.length > 1 && auta.find(a => a.id === ostatnie.auto_id)?.nazwa].filter(Boolean).join(', ')
          : 'potrzebne dwa tankowania do pełna z przebiegiem'} />
      <Kafelek tytul="Koszt kilometra" wartosc={zlZaKm(koszt)}
        opis={koszt === null ? 'potrzebne tankowania połączone z wydatkami' : 'samo paliwo, ostatnie 12 miesięcy'} />
    </div>
  );
}

function Historia({ miesiace }) {
  const dane = miesiace.slice(-MIESIECY_NA_WYKRESIE);
  const slupki = (pole, kolor, osY) => (
    <BarChart data={dane} margin={MARGINES}>
      <CartesianGrid {...SIATKA} />
      <XAxis dataKey="miesiac" {...OS} axisLine={{ stroke: '#e2e8f0' }} tickFormatter={(m) => (m.slice(5, 7) === '01' ? m.slice(0, 4) : miesiacKrotko(m))} />
      {osY}
      <Tooltip cursor={{ fill: '#f1f5f9' }} content={<Dymek tytul={m => miesiacRok(m.miesiac)} wiersze={m => [
        { nazwa: 'Koszt', wartosc: formatCurrency(m.koszt_wydatkow), kolor: KOLOR },
        m.litry !== null && { nazwa: 'Litry', wartosc: liczba(m.litry, 2) },
        m.spalanie_l_100km !== null && { nazwa: 'Spalanie', wartosc: spalanie(m.spalanie_l_100km), kolor: KOLOR_SPALANIA },
        m.koszt_km !== null && { nazwa: 'Koszt kilometra', wartosc: zlZaKm(m.koszt_km) },
      ]} />} />
      <Bar dataKey={pole} fill={kolor} maxBarSize={28} radius={[4, 4, 0, 0]} />
    </BarChart>
  );
  return (
    <Karta tytul="Miesiące" opis={miesiace.length > dane.length ? `Ostatnie ${MIESIECY_NA_WYKRESIE} miesiące, wszystkie są w tabeli niżej` : null}>
      <Legenda pozycje={[{ nazwa: 'Koszt paliwa z wydatków', kolor: KOLOR }]} />
      <Wykres opis="Koszt paliwa w kolejnych miesiącach" wysokosc={220}>{slupki('koszt_wydatkow', KOLOR, <YAxis {...OS} axisLine={false} tickFormatter={formatOsKwot} width={46} />)}</Wykres>
      {dane.filter(m => m.spalanie_l_100km !== null).length > 1 && (
        <>
          <div className="mt-6"><Legenda pozycje={[{ nazwa: 'Średnie spalanie, l/100 km', kolor: KOLOR_SPALANIA }]} /></div>
          <Wykres opis="Średnie spalanie w kolejnych miesiącach" wysokosc={170}>{slupki('spalanie_l_100km', KOLOR_SPALANIA, <YAxis {...OS} axisLine={false} tickFormatter={naOsi} width={46} />)}</Wykres>
        </>
      )}
      <Szczegoly>
        <p className="text-xs text-gray-500">Koszt w zł, z wydatków. Spalanie liczymy od pełna do pełna i przypisujemy do miesiąca, w którym odcinek się kończy.</p>
        <Tabela naglowki={['Miesiąc', 'Koszt', 'Litry', 'l/100 km', 'zł/km']} wiersze={miesiace.toReversed().map(m => ({
          id: m.miesiac, komorki: [miesiacRok(m.miesiac), liczba(m.koszt_wydatkow, 2), liczba(m.litry, 1), liczba(m.spalanie_l_100km, 1), liczba(m.koszt_km, 2)],
        }))} />
      </Szczegoly>
    </Karta>
  );
}

function Tankowanie({ t, auto, onEdytuj, onWydatek }) {
  const szczegoly = [
    t.przebieg_km && km(t.przebieg_km),
    t.kwota_paragonu && `${liczba(t.kwota_paragonu / t.litry, 2)} zł/l`,
    t.spalanie_l_100km != null && spalanie(t.spalanie_l_100km),
  ].filter(Boolean);
  return (
    <li className="py-3 flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="font-medium text-gray-800">{dataPl(t.data)}{auto && <span className="font-normal text-gray-500 break-words"> {auto}</span>}</p>
        {szczegoly.length > 0 && <p className="text-sm text-gray-600">{szczegoly.join(', ')}</p>}
        <div className="mt-1 flex flex-wrap gap-1.5">
          {!t.do_pelna && <Znacznik>nie do pełna</Znacznik>}
          {t.pominieto_poprzednie && <Znacznik ton="uwaga">brakuje poprzedniego</Znacznik>}
        </div>
        {t.uwagi && <p className="mt-1 text-sm text-gray-500 break-words">{t.uwagi}</p>}
      </div>
      <div className="shrink-0 text-right">
        <p className="font-semibold text-gray-800 tabular-nums">{liczba(t.litry, 2)} l</p>
        {t.kwota_paragonu && <p className="text-sm text-gray-600 tabular-nums">{formatCurrency(t.kwota_paragonu)}</p>}
        <div className="-mr-2">
          {t.transakcja_id && (
            <button onClick={onWydatek} aria-label={`Połączony wydatek: tankowanie z ${dataPl(t.data)}, ${liczba(t.litry, 2)} l`}
              className="min-h-11 px-2 text-sm font-medium text-indigo-700 hover:underline">Wydatek</button>
          )}
          <PrzyciskEdycji opis={`tankowanie z ${dataPl(t.data)}, ${liczba(t.litry, 2)} l`} onClick={onEdytuj} />
        </div>
      </div>
    </li>
  );
}

function Tankowania({ tankowania, auta, onEdytuj, onWydatek }) {
  const wiersz = (t) => <Tankowanie key={t.id} t={t} auto={auta.length > 1 && auta.find(a => a.id === t.auto_id)?.nazwa} 
    onEdytuj={() => onEdytuj(t)} onWydatek={() => onWydatek(t)} />;
  const starsze = tankowania.slice(OSTATNICH);
  return (
    <Karta tytul="Tankowania">
      {!tankowania.length && <p className="text-sm text-gray-600">Nie ma jeszcze wpisów. Koszty z wydatków widać także bez nich.</p>}
      <ul className="divide-y divide-gray-100">{tankowania.slice(0, OSTATNICH).map(wiersz)}</ul>
      {starsze.length > 0 && (
        <Szczegoly tytul={`Starsze (${starsze.length})`}><ul className="divide-y divide-gray-100">{starsze.map(wiersz)}</ul></Szczegoly>
      )}
    </Karta>
  );
}

function Auta({ auta, tankowania, dzis, onEdytuj, onDodaj }) {
  return (
    <Karta tytul="Auta" akcja={<Button variant="secondary" onClick={onDodaj} className="shrink-0 min-h-11">Dodaj auto</Button>}>
      <ul className="divide-y divide-gray-100">
        {auta.map(a => {
          const jego = tankowania.filter(t => t.auto_id === a.id);
          return (
            <li key={a.id} className="py-3 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium text-gray-800 break-words">{a.nazwa}</p>
                <p className="text-sm text-gray-600">Średnie spalanie: {spalanie(srednieSpalanie(jego))}, koszt kilometra: {zlZaKm(kosztKm(jego))}</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <Znacznik>{PALIWA[a.paliwo]}</Znacznik>
                  {!aktywne([a], dzis).length && <Znacznik ton="uwaga">używane do: {dataPl(a.aktywne_do)}</Znacznik>}
                </div>
              </div>
              <PrzyciskEdycji opis={a.nazwa} onClick={() => onEdytuj(a)} />
            </li>
          );
        })}
      </ul>
    </Karta>
  );
}

/** Paliwo (#289): koszt z wydatków, spalanie i koszt kilometra z wpisanych tankowań. */
export default function Paliwo() {
  const zapytanie = usePaliwo();
  const [okno, setOkno] = useState(null); // { auto } | { tankowanie } (null w środku = nowy wpis) | { wydatekDla }
  const dzis = dzisiaj();
  const biezacy = miesiacDaty(dzis);
  const zamknij = () => setOkno(null);
  return (
    <div className="space-y-6">
      <Stan zapytanie={zapytanie} czego="danych o paliwie">
        {({ auta, tankowania, miesiace, osoby, wydatki }) => {
          const ciag = ciagMiesiecy(miesiace, biezacy);
          const doWyboru = aktywne(auta, dzis);
          // Ostatnio tankowane auto jest domyślne.
          const ostatnie = tankowania.filter(t => doWyboru.some(a => a.id === t.auto_id))
            .reduce((n, t) => (!n || t.data > n.data || (t.data === n.data && t.created_at > n.created_at) ? t : n), null)?.auto_id;
          const wybor = (t) => (t ? auta.filter(a => a.id === t.auto_id || doWyboru.includes(a))
            : [...doWyboru].sort((a, b) => (b.id === ostatnie) - (a.id === ostatnie)));
          const laczenie = doPolaczenia(tankowania, wydatki);
          const wspolne = { onZamknij: zamknij, onZmiana: zapytanie.refresh };
          return (
            <>
              {doWyboru.length ? (
                <div className="flex justify-end">
                  <Button onClick={() => setOkno({ tankowanie: null })} className="w-full sm:w-auto min-h-11">Dodaj tankowanie</Button>
                </div>
              ) : (
                <Karta tytul={auta.length ? 'Nie ma używanego auta' : 'Nie ma jeszcze auta'} opis="Dodaj auto, żeby wpisywać tankowania i widzieć spalanie."
                  akcja={<Button onClick={() => setOkno({ auto: null })} className="shrink-0 min-h-11">Dodaj auto</Button>} />
              )}
              {kosztNiepelny(ciag.find(m => m.miesiac === biezacy)) && (
                <Uwaga>Koszt tego miesiąca może być niepełny: części tankowań nie ma jeszcze w wydatkach.</Uwaga>
              )}
              {(ciag.length > 0 || tankowania.length > 0) && <Kafelki miesiace={ciag} tankowania={tankowania} auta={auta} biezacy={biezacy} />}
              {(laczenie.pary.length > 0 || laczenie.tankowania.length > 0 || laczenie.wydatki.length > 0) && (
                <Laczenie {...laczenie} onWybierz={(t) => setOkno({ wydatekDla: t })} onZmiana={zapytanie.refresh} />
              )}
              {auta.length > 0 && <Tankowania tankowania={tankowania} auta={auta} onEdytuj={(t) => setOkno({ tankowanie: t })} onWydatek={(t) => setOkno({ wydatekDla: t })} />}
              {ciag.length > 0 && <Historia miesiace={ciag} />}
              {auta.length > 0 && <Auta auta={auta} tankowania={tankowania} dzis={dzis} onEdytuj={(a) => setOkno({ auto: a })} onDodaj={() => setOkno({ auto: null })} />}
              {okno?.tankowanie !== undefined && (
                <FormularzTankowania {...wspolne} wpis={okno.tankowanie} auta={wybor(okno.tankowanie)} tankowania={tankowania} osoby={osoby} dzis={dzis} />
              )}
              {okno?.wydatekDla && (
                <OknoWydatku {...wspolne} tankowanie={okno.wydatekDla} polaczone={new Set(tankowania.map(t => t.transakcja_id).filter(Boolean))} />
              )}
              {okno?.auto !== undefined && (
                <FormularzAuta {...wspolne} auto={okno.auto} maTankowania={tankowania.some(t => t.auto_id === okno.auto?.id)}
                  kolejnosc={Math.max(0, ...auta.map(a => a.kolejnosc)) + 1} />
              )}
            </>
          );
        }}
      </Stan>
    </div>
  );
}
