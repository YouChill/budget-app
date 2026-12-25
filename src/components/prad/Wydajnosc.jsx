import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import * as api from '../../services/energia';
import { usePobranie } from '../../hooks/usePobranie';
import { KOLORY, kwh, liczba, naOsi, zeZnakiem } from './format';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, Przelacznik, SIATKA, Stan, Tabela } from './wspolne';

function PorownanieSezonow({ dane, pole, pelny, kolor, jednostka }) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={dane} margin={{ ...MARGINES, top: 20 }}>
        <CartesianGrid {...SIATKA} />
        <XAxis dataKey="sezon" {...OS} axisLine={{ stroke: '#e2e8f0' }} />
        <YAxis {...OS} axisLine={false} width={34} tickFormatter={naOsi} />
        <Tooltip content={<Dymek tytul={s => `${s.sezon}${s[pelny] ? '' : ' (trwa)'}`} wiersze={s => [{ nazwa: jednostka, wartosc: liczba(s[pole], 2), kolor }]} />} />
        <Bar dataKey={pole} maxBarSize={24} radius={[4, 4, 0, 0]}>
          {dane.map(s => <Cell key={s.sezon_od} fill={kolor} fillOpacity={s[pelny] ? 1 : 0.35} />)}
          <LabelList dataKey={pole} position="top" formatter={n => liczba(n, 2)} fontSize={11} fill="#334155" />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

const doPoprzedniego = (proc) => (proc == null ? 'brak poprzedniego sezonu' : `${zeZnakiem(proc, 1)}% do poprzedniego sezonu`);

function Pompa({ dane, s }) {
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Kafelek tytul={`Ogrzewanie, sezon ${s.sezon}`} wartosc={`${liczba(s.kwh_na_stopniodzien, 2)} kWh/stopniodzień`}
          opis={doPoprzedniego(s.kwh_na_stopniodzien_zmiana_proc)} dobrze={s.kwh_na_stopniodzien_zmiana_proc == null ? undefined : s.kwh_na_stopniodzien_zmiana_proc <= 0} />
        <Kafelek tytul={`CWU, sezon ${s.sezon}`} wartosc={`${liczba(s.cwu_kwh_dobe, 1)} kWh/dobę`}
          opis={doPoprzedniego(s.cwu_zmiana_proc)} dobrze={s.cwu_zmiana_proc == null ? undefined : s.cwu_zmiana_proc <= 0} />
      </div>
      <Karta tytul="Pompa: zużycie na stopniodzień" opis="Mniej znaczy lepiej. Stopniodzień: o ile stopni doba była chłodniejsza od 18°C">
        <Legenda pozycje={[{ nazwa: 'Pełny sezon', kolor: KOLORY.ogrzewanie }, { nazwa: 'Sezon trwa', kolor: KOLORY.ogrzewanie, blady: true }]} />
        <PorownanieSezonow dane={dane} pole="kwh_na_stopniodzien" pelny="wskaznik_pelny_sezon" kolor={KOLORY.ogrzewanie} jednostka="kWh na stopniodzień" />
        {s.pompa_dni_porown > 0 && <p className="mt-2 text-xs text-gray-500">Zmiana w % porównuje te same {s.pompa_dni_porown} dni roku w obu sezonach.</p>}
      </Karta>
      <Karta tytul="Ogrzewanie i CWU" opis="kWh w sezonie">
        <Legenda pozycje={[{ nazwa: 'Ogrzewanie', kolor: KOLORY.ogrzewanie }, { nazwa: 'CWU', kolor: KOLORY.cwu }]} />
        <ResponsiveContainer width="100%" height={dane.length * 40 + 30}>
          <BarChart data={[...dane].reverse()} layout="vertical" margin={MARGINES}>
            <XAxis type="number" {...OS} axisLine={false} tickFormatter={n => liczba(n)} />
            <YAxis type="category" dataKey="sezon" {...OS} axisLine={false} width={56} />
            <Tooltip content={<Dymek tytul={w => w.sezon} wiersze={w => [
              { nazwa: 'Ogrzewanie', wartosc: kwh(w.ogrzewanie_kwh), kolor: KOLORY.ogrzewanie },
              { nazwa: 'CWU', wartosc: `${kwh(w.cwu_kwh)} (${liczba(w.udzial_cwu_proc)}%)`, kolor: KOLORY.cwu },
            ]} />} />
            <Bar dataKey="ogrzewanie_kwh" stackId="p" fill={KOLORY.ogrzewanie} stroke="#fff" strokeWidth={1} maxBarSize={20} />
            <Bar dataKey="cwu_kwh" stackId="p" fill={KOLORY.cwu} stroke="#fff" strokeWidth={1} maxBarSize={20} radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer>
        <Tabela naglowki={['Sezon', 'Ogrzewanie', 'CWU', 'Udział CWU']} wiersze={[...dane].reverse().map(w => ({
          id: w.sezon_od, komorki: [w.sezon, liczba(w.ogrzewanie_kwh), liczba(w.cwu_kwh), `${liczba(w.udzial_cwu_proc)}%`],
        }))} />
      </Karta>
    </>
  );
}

function Fotowoltaika({ dane, s }) {
  const szacowane = dane.filter(w => w.dni_pv_szacowane > 0);
  return (
    <>
      <Kafelek tytul={`Oddanie do sieci na nasłonecznienie, sezon ${s.sezon}`} wartosc={liczba(s.oddanie_na_naslonecznienie, 2)} opis={doPoprzedniego(s.oddanie_na_naslonecznienie_zmiana_proc)} />
      <Karta tytul="Fotowoltaika: oddanie na nasłonecznienie" opis="Ile kWh trafiło do sieci na każdą kWh/m² słońca">
        <Legenda pozycje={[{ nazwa: 'Pełny sezon', kolor: KOLORY.pv }, { nazwa: 'Sezon trwa', kolor: KOLORY.pv, blady: true }]} />
        <PorownanieSezonow dane={dane} pole="oddanie_na_naslonecznienie" pelny="pv_pelny_sezon" kolor={KOLORY.pv} jednostka="kWh na kWh/m²" />
        <p className="mt-2 text-sm text-gray-600">
          Wynik przybliżony: nie obejmuje prądu zużytego od razu w domu. Spadek może oznaczać większe własne zużycie, a nie słabszą instalację.
        </p>
        {szacowane.length > 0 && <p className="mt-1 text-xs text-gray-500">Dni z szacunkami Taurona: {szacowane.map(w => `${w.sezon}: ${w.dni_pv_szacowane}`).join(', ')}.</p>}
      </Karta>
    </>
  );
}

export default function Wydajnosc({ wariantB }) {
  const zapytanie = usePobranie('wydajnosc', api.getWydajnosc);
  const [zakladka, setZakladka] = useState('pompa');
  const zakladki = wariantB.includes('wydajnosc');
  return (
    <Stan zapytanie={zapytanie}>
      {(dane) => (
        <>
          {zakladki && <Przelacznik etykieta="Urządzenie" opcje={[{ id: 'pompa', nazwa: 'Pompa ciepła' }, { id: 'pv', nazwa: 'Fotowoltaika' }]} wybrana={zakladka} onZmiana={setZakladka} />}
          {(!zakladki || zakladka === 'pompa') && <Pompa dane={dane} s={dane.at(-1)} />}
          {(!zakladki || zakladka === 'pv') && <Fotowoltaika dane={dane} s={dane.at(-1)} />}
        </>
      )}
    </Stan>
  );
}
