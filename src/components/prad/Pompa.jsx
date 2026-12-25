import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from 'recharts';
import * as api from '../../services/energia';
import { usePobranie } from '../../hooks/usePobranie';
import { dodajDni, ekstrapolacja, uzupelnijDni } from './obliczenia';
import { KOLORY, dataPl, dzienKrotko, kwh, liczba, naOsi } from './format';
import { Dymek, Karta, Legenda, MARGINES, OS, Przelacznik, SIATKA, Stan, Tabela, Znacznik } from './wspolne';

const koniecSezonu = (od) => `${Number(od.slice(0, 4)) + 1}-06-30`;

function DzienPoDniu({ sezon, zmiany }) {
  const koniec = [koniecSezonu(sezon.sezon_od), api.dzis()].sort()[0];
  // Lato bez ogrzewania tylko spłaszcza wykres — oś zaczyna się we wrześniu.
  const od = dodajDni(sezon.sezon_od, 62);
  const zapytanie = usePobranie(`dni-${sezon.sezon_od}`, () => api.getDzienne(od, koniec));
  return (
    <Stan zapytanie={zapytanie}>
      {(dni) => {
        const wSezonie = zmiany.filter(z => z.od >= od && z.od <= koniec).sort((a, b) => a.od.localeCompare(b.od));
        return (
          <>
            <Legenda pozycje={[{ nazwa: 'Ogrzewanie', kolor: KOLORY.ogrzewanie, linia: true }, { nazwa: 'CWU', kolor: KOLORY.cwu, linia: true }, { nazwa: 'Zmiana ustawień', kolor: '#64748b', linia: true }]} />
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={uzupelnijDni(dni, od, koniec)} margin={{ ...MARGINES, top: 20 }}>
                <CartesianGrid {...SIATKA} />
                <XAxis dataKey="data" tickFormatter={dzienKrotko} minTickGap={32} {...OS} axisLine={{ stroke: '#e2e8f0' }} />
                <YAxis {...OS} axisLine={false} width={34} />
                <Tooltip content={<Dymek tytul={d => dataPl(d.data)} wiersze={d => [
                  { nazwa: 'Ogrzewanie', wartosc: kwh(d.ogrzewanie_kwh, 1), kolor: KOLORY.ogrzewanie },
                  { nazwa: 'CWU', wartosc: kwh(d.cwu_kwh, 1), kolor: KOLORY.cwu },
                  { nazwa: 'Temperatura', wartosc: `${liczba(d.temp_sr_c, 1)}°C` },
                ]} />} />
                {wSezonie.map((z, i) => (
                  <ReferenceLine key={z.zmiana_id} x={z.od} stroke="#64748b" strokeWidth={1.5} strokeDasharray="6 4" label={{ value: i + 1, position: 'top', fontSize: 11, fill: '#334155' }} />
                ))}
                <Line dataKey="ogrzewanie_kwh" stroke={KOLORY.ogrzewanie} strokeWidth={2} dot={false} />
                <Line dataKey="cwu_kwh" stroke={KOLORY.cwu} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
            <ol className="mt-3 space-y-1 text-sm text-gray-600">
              {wSezonie.map((z, i) => <li key={z.zmiana_id}><strong>{i + 1}.</strong> {dataPl(z.od)} {z.opis}</li>)}
            </ol>
          </>
        );
      }}
    </Stan>
  );
}

function Tresc({ sezony, profil, dni, zmiany }) {
  const ostatnie = sezony.slice(-3).reverse(); // od najnowszego — kolor przypisany do sezonu
  const [wybrany, setWybrany] = useState(ostatnie[0].sezon_od);
  const legenda = ostatnie.map((s, i) => ({ nazwa: s.sezon, kolor: KOLORY.sezony[i], linia: false }));
  const przy = (s, pole, temp) => (
    <span>{liczba(s[pole], 1)}{ekstrapolacja(s, temp) && <span className="block"><Znacznik ton="uwaga">ekstrapolacja</Znacznik></span>}</span>
  );
  // Podziałka temperatury co 4°C, od najchłodniejszego dnia do progu 12°C.
  const najzimniej = Math.min(8, ...dni.map(d => d.temp_sr_c ?? 8));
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
            <span key="s">{s.sezon} {!s.wskaznik_pelny_sezon && <Znacznik ton="uwaga">trwa</Znacznik>}</span>,
            przy(s, 'kwadratowa_kwh_przy_0c', 0), przy(s, 'kwadratowa_kwh_przy_minus_5c', -5), liczba(s.cwu_kwh_dobe, 1),
          ],
        }))} />
        {sezony.some(s => ekstrapolacja(s, -5)) && (
          <p className="mt-3 text-xs text-gray-500">Ekstrapolacja: w tym sezonie nie było tak zimnych dni, wartość wynika z krzywej poza zakresem danych.</p>
        )}
      </Karta>
      <Karta tytul="Ogrzewanie a temperatura" opis="Kropka to jeden dzień poniżej 12°C">
        <Legenda pozycje={legenda} />
        <ResponsiveContainer width="100%" height={280}>
          <ScatterChart margin={MARGINES}>
            <CartesianGrid {...SIATKA} />
            <XAxis type="number" dataKey="temp_sr_c" domain={[podzialka[0], 12]} ticks={podzialka} tickFormatter={n => `${liczba(n)}°`} {...OS} axisLine={{ stroke: '#e2e8f0' }} />
            <YAxis type="number" dataKey="ogrzewanie_kwh" {...OS} axisLine={false} width={34} />
            <ZAxis range={[28, 28]} />
            <Tooltip content={<Dymek tytul={d => dataPl(d.data)} wiersze={d => [
              { nazwa: 'Ogrzewanie', wartosc: kwh(d.ogrzewanie_kwh, 1) }, { nazwa: 'Temperatura', wartosc: `${liczba(d.temp_sr_c, 1)}°C` },
            ]} />} />
            {ostatnie.map((s, i) => (
              <Scatter key={s.sezon_od} name={s.sezon} data={dni.filter(d => d.sezon_od === s.sezon_od && d.temp_sr_c < 12)} fill={KOLORY.sezony[i]} fillOpacity={0.65} isAnimationActive={false} />
            )).reverse()}
          </ScatterChart>
        </ResponsiveContainer>
      </Karta>
      <Karta tytul="Dzień po dniu">
        <div className="mb-4">
          <Przelacznik etykieta="Sezon" opcje={[...ostatnie].reverse().map(s => ({ id: s.sezon_od, nazwa: s.sezon }))} wybrana={wybrany} onZmiana={setWybrany} />
        </div>
        <DzienPoDniu sezon={sezony.find(s => s.sezon_od === wybrany)} zmiany={zmiany} />
      </Karta>
      <Karta tytul="Profil doby" opis="Średni pobór z sieci w godzinie, dni poniżej 12°C">
        <Legenda pozycje={legenda.map(l => ({ ...l, linia: true }))} />
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={godziny} margin={MARGINES}>
            <CartesianGrid {...SIATKA} />
            <XAxis dataKey="godzina" interval={2} tickFormatter={g => `${g}:00`} {...OS} axisLine={{ stroke: '#e2e8f0' }} />
            <YAxis {...OS} axisLine={false} width={34} tickFormatter={naOsi} />
            <Tooltip content={<Dymek tytul={g => `${g.godzina}:00–${g.godzina + 1}:00`} wiersze={g => ostatnie.map((s, i) => ({ nazwa: s.sezon, wartosc: kwh(g[s.sezon_od], 2), kolor: KOLORY.sezony[i] }))} />} />
            {ostatnie.map((s, i) => <Line key={s.sezon_od} dataKey={s.sezon_od} stroke={KOLORY.sezony[i]} strokeWidth={2} dot={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </Karta>
    </>
  );
}

export default function Pompa() {
  const zapytanie = usePobranie('pompa', async () => {
    const [sezony, profil, zmiany] = await Promise.all([api.getSezony(), api.getProfilDoby(), api.getZmiany()]);
    const dni = await api.getDzienne(sezony.at(-3)?.sezon_od ?? sezony[0].sezon_od, api.dzis());
    return { sezony, profil, zmiany, dni };
  });
  return <Stan zapytanie={zapytanie}>{(dane) => <Tresc {...dane} />}</Stan>;
}
