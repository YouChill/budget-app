import { Fragment, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Tooltip, XAxis, YAxis } from 'recharts';
import { formatCurrency } from '../../utils/calculations';
import { formatOsKwot } from '../../utils/format';
import { miesiacKrotko, miesiacRok, naOsi, zeZnakiem } from '../prad/format';
import { Dymek, Karta, Legenda, MARGINES, OS, Przelacznik, SIATKA, Szczegoly, Tabela, Wykres } from '../prad/wspolne';
import { przesun } from '../oszczednosci/obliczenia';
import { lata, opisStanu, opisStanuPrzed, porownanieKosztu, porownanieZuzycia, rokObokRoku } from './obliczenia';

const KOLOR_KOSZTU = '#0d9488';
const PRZED = '#cbd5e1';

const Wiersz = ({ nazwa, p, rok, format, dopiski }) => {
  if (!p) return null;
  const uwagi = dopiski.filter(Boolean).join(', ');
  return (
    <p className="text-sm text-gray-600">
      {nazwa}: <span className="font-semibold text-gray-800">{format(p.razem)}</span>{uwagi && ` (${uwagi})`}
      {p.przed !== null && `. ${p.wszystkie ? `W tych samych miesiącach ${rok - 1}: ${format(p.przed)}`
        : `W miesiącach znanych w obu latach: ${format(p.wspolne)}, a w ${rok - 1} ${format(p.przed)}`}${p.zmiana !== null ? ` (${zeZnakiem(p.zmiana)}%)` : ''}`}.
    </p>
  );
};

/** Wykres jednej wielkości: rok obok poprzedniego. `stan(w)` i `stanPrzed(w)` opisują miesiąc, któremu czegoś brakuje. */
function WykresRoku({ legenda, opis, wiersze, pole, kolor, rok, maPrzed, format, stan, stanPrzed, opisBladych, osY, wysokosc }) {
  const blade = wiersze.some(w => stan(w) || stanPrzed(w));
  return (
    <div>
      <Legenda pozycje={[{ nazwa: `${legenda} ${rok}`, kolor }, maPrzed && { nazwa: String(rok - 1), kolor: PRZED }, blade && { nazwa: opisBladych, kolor, blady: true }].filter(Boolean)} />
      <Wykres opis={`${opis} w miesiącach roku ${rok}`} wysokosc={wysokosc}>
        <BarChart data={wiersze} margin={MARGINES} barGap={1}>
          <CartesianGrid {...SIATKA} />
          <XAxis dataKey="miesiac" {...OS} axisLine={{ stroke: '#e2e8f0' }} tickFormatter={miesiacKrotko} />
          {osY}
          <Tooltip cursor={{ fill: '#f1f5f9' }} content={<Dymek tytul={w => miesiacRok(w.miesiac)} wiersze={w => [
            w[pole] !== null && { nazwa: rok, wartosc: [format(w[pole]), stan(w)].filter(Boolean).join(', '), kolor },
            w[`${pole}Przed`] !== null && { nazwa: String(rok - 1), wartosc: [format(w[`${pole}Przed`]), stanPrzed(w)].filter(Boolean).join(', '), kolor: PRZED },
          ]} />} />
          {maPrzed && <Bar dataKey={`${pole}Przed`} fill={PRZED} maxBarSize={18} radius={[3, 3, 0, 0]}>
            {wiersze.map(w => <Cell key={w.miesiac} fillOpacity={stanPrzed(w) ? 0.45 : 1} />)}
          </Bar>}
          <Bar dataKey={pole} fill={kolor} maxBarSize={18} radius={[3, 3, 0, 0]}>
            {wiersze.map(w => <Cell key={w.miesiac} fillOpacity={stan(w) ? 0.45 : 1} />)}
          </Bar>
        </BarChart>
      </Wykres>
    </div>
  );
}

/**
 * Wybrany rok obok poprzedniego: zużycie i koszt.
 *   serie   – [{ nazwa, legenda, opis, miesiace, pole, format, kolor }], miesiące z polaczMiesiace
 *   koszt   – { miesiace, opis, brak(miesiąc) }; `brak` mówi, czego nie ma w koszcie miesiąca, np. „bez ścieków”
 *   kolumny – [[nagłówek, (miesiąc) => treść]] tabeli pod wykresami; `dopisek(miesiąc)` stoi pod nazwą miesiąca
 */
export default function KartaRoku({ serie, koszt, kolumny, dopisek = () => '', biezacy }) {
  const dostepne = [...new Set([koszt, ...serie].flatMap(s => lata(s.miesiace)))].sort();
  const obecny = biezacy.slice(0, 4);
  const [wybrany, setWybrany] = useState(null);
  const rok = dostepne.includes(wybrany) ? wybrany : dostepne.includes(obecny) ? obecny : dostepne.at(-1);
  const maPrzed = dostepne.includes(String(rok - 1));
  const lataSerii = serie.map(s => ({ ...s, wiersze: rokObokRoku(s.miesiace, rok, s.pole) }));
  const koszty = rokObokRoku(koszt.miesiace, rok, 'koszt');
  const brak = (w) => (w.koszt ? koszt.brak(koszt.miesiace.get(w.miesiac)) : '');
  const brakPrzed = (w) => (w.kosztPrzed ? koszt.brak(koszt.miesiace.get(przesun(w.miesiac, -12))) : '');
  const wSumie = koszty.filter(w => w.koszt !== null && w.miesiac < biezacy);
  const niepelny = (w) => Boolean(brak(w) || brakPrzed(w));
  const sumaKosztu = porownanieKosztu(koszty, biezacy, niepelny);
  return (
    <Karta tytul={`Rok ${rok}`}>
      <div className="space-y-4">
        {dostepne.length > 1 && <Przelacznik etykieta="Rok" opcje={dostepne.map(r => ({ id: r, nazwa: r }))} wybrana={rok} onZmiana={setWybrany} />}
        <div className="space-y-1">
          {lataSerii.map(s => {
            const p = porownanieZuzycia(s.wiersze);
            return <Wiersz key={s.nazwa} nazwa={s.nazwa} p={p} rok={rok} format={s.format} dopiski={[p?.miesiecy < 12 && `pełne miesiące: ${p.miesiecy}`, p?.szacowane && 'częściowo szacowane']} />;
          })}
          <Wiersz nazwa={rok === obecny ? 'Koszt do końca poprzedniego miesiąca' : 'Koszt'} p={sumaKosztu} rok={rok} format={formatCurrency}
            dopiski={[wSumie.some(brak) && 'niektóre miesiące są niepełne', wSumie.some(brakPrzed) && `w ${rok - 1} niektóre miesiące są niepełne`]} />
        </div>
        {lataSerii.filter(s => s.wiersze.some(w => w.zuzycie !== null || w.zuzyciePrzed !== null)).map(s => (
          <WykresRoku key={s.nazwa} legenda={s.legenda} opis={s.opis} wiersze={s.wiersze} pole="zuzycie" kolor={s.kolor} rok={rok} maPrzed={maPrzed} format={s.format}
            stan={opisStanu} stanPrzed={opisStanuPrzed} opisBladych="szacowane albo niepełne" wysokosc={220} osY={<YAxis {...OS} axisLine={false} tickFormatter={naOsi} width={46} />} />
        ))}
        {koszty.some(w => w.koszt !== null || w.kosztPrzed !== null) && (
          <WykresRoku legenda="Koszt z wydatków" opis={koszt.opis} wiersze={koszty} pole="koszt" kolor={KOLOR_KOSZTU} rok={rok} maPrzed={maPrzed} format={formatCurrency}
            stan={brak} stanPrzed={brakPrzed} opisBladych="niepełny koszt" wysokosc={200} osY={<YAxis {...OS} axisLine={false} tickFormatter={formatOsKwot} width={46} />} />
        )}
      </div>
      <Szczegoly>
        <p className="text-xs text-gray-500">Koszt w zł trafia do miesiąca zapłaty, a zużycie do miesiąca, w którym było.</p>
        <Tabela naglowki={['Miesiąc', ...kolumny.map(([naglowek]) => naglowek)]} wiersze={koszty.map(({ miesiac }) => ({
          id: miesiac, komorki: [<>{miesiacRok(miesiac)}{dopisek(miesiac) && <span className="block text-xs text-gray-500">{dopisek(miesiac)}</span>}</>, ...kolumny.map(([naglowek, tresc]) => <Fragment key={naglowek}>{tresc(miesiac)}</Fragment>)],
        }))} />
      </Szczegoly>
    </Karta>
  );
}
