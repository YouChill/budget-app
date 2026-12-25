import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from 'recharts';
import * as api from '../../services/energia';
import { czasWarszawski, ekstrapolacja, uzupelnijDni } from './obliczenia';
import { KOLORY, dataPl, dzienKrotko, kwh, liczba, naOsi, naOsiTemperatury } from './format';
import { useDanePradu } from './useDanePradu';
import { Dymek, Karta, Legenda, MARGINES, OS, Przelacznik, PustyStan, SIATKA, Stan, Tabela, Wykres, Znacznik } from './wspolne';

const PROG_GRZEWCZY_C = 12;
const jestPompa = (d) => d.ogrzewanie_kwh != null || d.cwu_kwh != null;

function DzienPoDniu({ sezon, dni, zmiany }) {
  const wSezonie = dni.filter(d => d.sezon_od === sezon.sezon_od && jestPompa(d));
  if (!wSezonie.length) return <p className="text-sm text-gray-600">Brak danych pompy w tym sezonie.</p>;
  const koniec = wSezonie.at(-1).data;
  // Lato bez ogrzewania tylko ściska wykres, więc oś zaczyna się we wrześniu.
  const wrzesien = `${sezon.sezon_od.slice(0, 4)}-09-01`;
  const od = koniec >= wrzesien && wSezonie[0].data < wrzesien ? wrzesien : wSezonie[0].data;
  const naWykresie = zmiany
    .map(z => ({ ...z, dzien: czasWarszawski(z.od).slice(0, 10) }))
    .filter(z => z.dzien >= od && z.dzien <= koniec)
    .sort((a, b) => a.dzien.localeCompare(b.dzien));
  return (
    <>
      <Legenda pozycje={[{ nazwa: 'Ogrzewanie', kolor: KOLORY.ogrzewanie, linia: true }, { nazwa: 'CWU', kolor: KOLORY.cwu, linia: true }, naWykresie.length > 0 && { nazwa: 'Zmiana ustawień', kolor: '#64748b', linia: true }].filter(Boolean)} />
      <Wykres opis="Ogrzewanie i CWU dzień po dniu, kWh" wysokosc={240}>
        <LineChart data={uzupelnijDni(wSezonie, od, koniec)} margin={{ ...MARGINES, top: 20 }}>
          <CartesianGrid {...SIATKA} />
          <XAxis dataKey="data" tickFormatter={dzienKrotko} minTickGap={32} {...OS} axisLine={{ stroke: '#e2e8f0' }} />
          <YAxis {...OS} axisLine={false} width={34} tickFormatter={naOsi} />
          <Tooltip content={<Dymek tytul={d => dataPl(d.data)} wiersze={d => [
            { nazwa: 'Ogrzewanie', wartosc: kwh(d.ogrzewanie_kwh, 1), kolor: KOLORY.ogrzewanie },
            { nazwa: 'CWU', wartosc: kwh(d.cwu_kwh, 1), kolor: KOLORY.cwu },
            { nazwa: 'Temperatura', wartosc: d.temp_pompy_c == null ? '—' : `${liczba(d.temp_pompy_c, 1)}°C` },
          ]} />} />
          {naWykresie.map((z, i) => (
            <ReferenceLine key={z.id} x={z.dzien} stroke="#64748b" strokeWidth={1.5} strokeDasharray="6 4" label={{ value: i + 1, position: 'top', fontSize: 11, fill: '#334155' }} />
          ))}
          <Line dataKey="ogrzewanie_kwh" stroke={KOLORY.ogrzewanie} strokeWidth={2} dot={false} />
          <Line dataKey="cwu_kwh" stroke={KOLORY.cwu} strokeWidth={2} dot={false} />
        </LineChart>
      </Wykres>
      {naWykresie.length > 0 && (
        <ol aria-label="Zmiany ustawień na wykresie" className="mt-3 space-y-1 text-sm text-gray-600">
          {naWykresie.map((z, i) => <li key={z.id}><strong>{i + 1}.</strong> {dataPl(z.dzien)} {z.opis}</li>)}
        </ol>
      )}
    </>
  );
}

function Tresc({ sezony, profil, dni, zmiany }) {
  const ostatnie = sezony.slice(-3).reverse(); // od najnowszego — kolor przypisany do sezonu
  const [wybrany, setWybrany] = useState(ostatnie[0].sezon_od);
  const legenda = ostatnie.map((s, i) => ({ nazwa: s.sezon, kolor: KOLORY.sezony[i] }));
  const przy = (s, pole, temp) => (
    <span>{liczba(s[pole], 1)}{s[pole] != null && ekstrapolacja(s, temp) && <span className="block"><Znacznik ton="uwaga">ekstrapolacja</Znacznik></span>}</span>
  );
  const grzewcze = dni.filter(d => d.temp_pompy_c != null && d.temp_pompy_c < PROG_GRZEWCZY_C && d.ogrzewanie_kwh != null);
  // Podziałka temperatury co 4°C, od najchłodniejszego dnia do progu 12°C.
  const najzimniej = Math.min(8, ...grzewcze.map(d => d.temp_pompy_c));
  const kroki = Math.ceil((12 - najzimniej) / 4);
  const podzialka = Array.from({ length: kroki + 1 }, (_, i) => 12 - 4 * (kroki - i));
  const godziny = Array.from({ length: 24 }, (_, godzina) => ({
    godzina, ...Object.fromEntries(profil.filter(p => p.godzina === godzina).map(p => [p.sezon_od, p.pobor_bil_sr_grzewcze_kwh])),
  }));
  return (
    <>
      <Karta tytul="Zużycie na ogrzewanie w sezonach" opis="kWh na dobę przy danej temperaturze na zewnątrz">
        <Tabela naglowki={['Sezon', 'przy 0°C', 'przy −5°C', 'CWU na dobę']} wiersze={[...sezony].reverse().map(s => ({
          id: s.sezon_od,
          komorki: [
            <span key="s">{s.sezon} {!s.pompa_pelny_sezon && <Znacznik ton="uwaga">niepełny</Znacznik>}</span>,
            przy(s, 'kwadratowa_kwh_przy_0c', 0), przy(s, 'kwadratowa_kwh_przy_minus_5c', -5), liczba(s.cwu_kwh_dobe, 1),
          ],
        }))} />
        {sezony.some(s => s.kwadratowa_kwh_przy_minus_5c != null && ekstrapolacja(s, -5)) && (
          <p className="mt-3 text-xs text-gray-500">Ekstrapolacja: w tym sezonie nie było tak zimnych dni, wartość wynika z krzywej poza zakresem danych.</p>
        )}
      </Karta>
      <Karta tytul="Ogrzewanie a temperatura" opis="Kropka to jeden dzień poniżej 12°C, temperatura z czujnika pompy">
        <Legenda pozycje={legenda} />
        <Wykres opis="Ogrzewanie w zależności od temperatury, punkt na dzień" wysokosc={280}>
          <ScatterChart margin={MARGINES}>
            <CartesianGrid {...SIATKA} />
            <XAxis type="number" dataKey="temp_pompy_c" domain={[podzialka[0], 12]} ticks={podzialka} tickFormatter={naOsiTemperatury} {...OS} axisLine={{ stroke: '#e2e8f0' }} />
            <YAxis type="number" dataKey="ogrzewanie_kwh" {...OS} axisLine={false} width={34} tickFormatter={naOsi} />
            <ZAxis range={[28, 28]} />
            <Tooltip content={<Dymek tytul={d => dataPl(d.data)} wiersze={d => [
              { nazwa: 'Ogrzewanie', wartosc: kwh(d.ogrzewanie_kwh, 1) }, { nazwa: 'Temperatura', wartosc: `${liczba(d.temp_pompy_c, 1)}°C` },
            ]} />} />
            {ostatnie.map((s, i) => (
              <Scatter key={s.sezon_od} name={s.sezon} data={grzewcze.filter(d => d.sezon_od === s.sezon_od)} fill={KOLORY.sezony[i]} fillOpacity={0.65} isAnimationActive={false} />
            )).reverse()}
          </ScatterChart>
        </Wykres>
      </Karta>
      <Karta tytul="Dzień po dniu">
        <div className="mb-4">
          <Przelacznik etykieta="Sezon" opcje={[...ostatnie].reverse().map(s => ({ id: s.sezon_od, nazwa: s.sezon }))} wybrana={wybrany} onZmiana={setWybrany} />
        </div>
        <DzienPoDniu sezon={sezony.find(s => s.sezon_od === wybrany)} dni={dni} zmiany={zmiany} />
      </Karta>
      {profil.length > 0 && <Karta tytul="Profil doby" opis="Średni pobór z sieci w godzinie, dni poniżej 12°C">
        <Legenda pozycje={legenda.map(l => ({ ...l, linia: true }))} />
        <Wykres opis="Średni pobór z sieci w godzinach doby, kWh" wysokosc={220}>
          <LineChart data={godziny} margin={MARGINES}>
            <CartesianGrid {...SIATKA} />
            <XAxis dataKey="godzina" interval={2} tickFormatter={g => `${g}:00`} {...OS} axisLine={{ stroke: '#e2e8f0' }} />
            <YAxis {...OS} axisLine={false} width={34} tickFormatter={naOsi} />
            <Tooltip content={<Dymek tytul={g => `${g.godzina}:00–${g.godzina + 1}:00`} wiersze={g => ostatnie.map((s, i) => ({ nazwa: s.sezon, wartosc: kwh(g[s.sezon_od], 2), kolor: KOLORY.sezony[i] }))} />} />
            {ostatnie.map((s, i) => <Line key={s.sezon_od} dataKey={s.sezon_od} stroke={KOLORY.sezony[i]} strokeWidth={2} dot={false} />)}
          </LineChart>
        </Wykres>
      </Karta>}
    </>
  );
}

const pobierz = async () => {
  const [sezony, profil, zmiany] = await Promise.all([api.getSezony(), api.getProfilDoby(), api.getZmiany()]);
  // Wykresy dzienne obejmują trzy ostatnie sezony.
  const dni = sezony.length ? await api.getDzienne(sezony.slice(-3)[0].sezon_od) : [];
  return { sezony, profil, zmiany, dni };
};

export default function Pompa() {
  const zapytanie = useDanePradu('pompa', pobierz);
  return <Stan zapytanie={zapytanie}>{(dane) => (dane.sezony.length ? <Tresc {...dane} /> : <PustyStan />)}</Stan>;
}
