import { Bar, BarChart, CartesianGrid, Cell, LabelList, Tooltip, XAxis, YAxis } from 'recharts';
import * as api from '../../services/energia';
import { KOLORY, kwh, liczba, naOsi, zeZnakiem } from './format';
import { oddanieMiesiaca, oddaniePv, poczatekPv, produkcjaPv } from './obliczenia';
import { useDanePradu } from './useDanePradu';
import { Dymek, Kafelek, Karta, Legenda, MARGINES, OS, PustyStan, SIATKA, Stan, Tabela, Wykres } from './wspolne';

/** Słupek na sezon; niepełne sezony są jaśniejsze. */
function PorownanieSezonow({ opis, dane, pole, pelny, kolor, jednostka }) {
  return (
    <>
      <Legenda pozycje={[{ nazwa: 'Pełny sezon', kolor }, { nazwa: 'Niepełny sezon', kolor, blady: true }]} />
      <Wykres opis={`${opis}, sezon do sezonu`} wysokosc={200}>
        <BarChart data={dane} margin={{ ...MARGINES, top: 20 }}>
          <CartesianGrid {...SIATKA} />
          <XAxis dataKey="sezon" {...OS} axisLine={{ stroke: '#e2e8f0' }} />
          <YAxis {...OS} axisLine={false} width={34} tickFormatter={naOsi} />
          <Tooltip content={<Dymek tytul={s => `${s.sezon}${pelny(s) ? '' : ' (niepełny)'}`} wiersze={s => [{ nazwa: jednostka, wartosc: liczba(s[pole], 2), kolor }]} />} />
          <Bar dataKey={pole} maxBarSize={24} radius={[4, 4, 0, 0]}>
            {dane.map(s => <Cell key={s.sezon_od} fill={kolor} fillOpacity={pelny(s) ? 1 : 0.35} />)}
            <LabelList dataKey={pole} position="top" formatter={n => (n == null ? '' : liczba(n, 2))} fontSize={11} fill="#334155" />
          </Bar>
        </BarChart>
      </Wykres>
    </>
  );
}

const doPoprzedniego = (proc, dni) =>
  (proc == null ? 'za mało danych do porównania z poprzednim sezonem' : `${zeZnakiem(proc, 1)}% do poprzedniego sezonu (te same ${dni} dni roku)`);
const mniejLepiej = (proc) => (proc == null ? null : proc <= 0);

const PELNA_POMPA_PROC = 95; // jak pompa_pelny_sezon w v_sezony

function Pompa({ dane }) {
  const s = dane.at(-1);
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Kafelek tytul={`Ogrzewanie, sezon ${s.sezon}`}
          wartosc={s.kwh_na_stopniodzien == null ? '—' : `${liczba(s.kwh_na_stopniodzien, 2)} kWh/stopniodzień`}
          opis={s.kwh_na_stopniodzien == null ? 'za mało chłodnych dni z danymi' : doPoprzedniego(s.kwh_na_stopniodzien_zmiana_proc, s.pompa_dni_porown)}
          dobrze={mniejLepiej(s.kwh_na_stopniodzien_zmiana_proc)} />
        <Kafelek tytul={`CWU, sezon ${s.sezon}`} wartosc={s.cwu_kwh_dobe == null ? '—' : `${liczba(s.cwu_kwh_dobe, 1)} kWh/dobę`}
          opis={doPoprzedniego(s.cwu_zmiana_proc, s.cwu_dni_porown)} dobrze={mniejLepiej(s.cwu_zmiana_proc)} />
      </div>
      <Karta tytul="Pompa: zużycie na stopniodzień" opis="Mniej znaczy lepiej. Stopniodni: o ile stopni doba była chłodniejsza od 18°C">
        <PorownanieSezonow opis="Zużycie na stopniodzień" dane={dane} pole="kwh_na_stopniodzien" pelny={w => w.wskaznik_pelny_sezon} kolor={KOLORY.ogrzewanie} jednostka="kWh na stopniodzień" />
      </Karta>
      <Karta tytul="Ogrzewanie i CWU" opis="kWh w sezonie">
        <Legenda pozycje={[{ nazwa: 'Ogrzewanie', kolor: KOLORY.ogrzewanie }, { nazwa: 'CWU', kolor: KOLORY.cwu }]} />
        <Wykres opis="Zużycie na ogrzewanie i CWU w sezonach, kWh" wysokosc={dane.length * 40 + 30}>
          <BarChart data={[...dane].reverse()} layout="vertical" margin={MARGINES}>
            <XAxis type="number" {...OS} axisLine={false} tickFormatter={naOsi} />
            <YAxis type="category" dataKey="sezon" {...OS} axisLine={false} width={56} />
            <Tooltip content={<Dymek tytul={w => w.sezon} wiersze={w => [
              { nazwa: 'Ogrzewanie', wartosc: kwh(w.ogrzewanie_kwh), kolor: KOLORY.ogrzewanie },
              { nazwa: 'CWU', wartosc: kwh(w.cwu_kwh), kolor: KOLORY.cwu },
            ]} />} />
            <Bar dataKey="ogrzewanie_kwh" stackId="p" fill={KOLORY.ogrzewanie} stroke="#fff" strokeWidth={1} maxBarSize={20} />
            <Bar dataKey="cwu_kwh" stackId="p" fill={KOLORY.cwu} stroke="#fff" strokeWidth={1} maxBarSize={20} radius={[0, 4, 4, 0]} />
          </BarChart>
        </Wykres>
        <Tabela naglowki={['Sezon', 'Ogrzewanie', 'CWU', 'Udział CWU']} wiersze={[...dane].reverse().map(w => ({
          id: w.sezon_od,
          komorki: [
            <span key="s">{w.sezon}{!(w.kompletnosc_pompy_proc >= PELNA_POMPA_PROC) && <span className="block text-xs text-gray-500">niepełny</span>}</span>,
            liczba(w.ogrzewanie_kwh), liczba(w.cwu_kwh), w.udzial_cwu_proc == null ? '—' : `${liczba(w.udzial_cwu_proc)}%`,
          ],
        }))} />
      </Karta>
    </>
  );
}

const JEDNOSTKA = 'kWh z 1 kWp na kWh/m²';

/** Sezony z wpisaną produkcją: pełny obraz instalacji. */
function Produkcja({ dane }) {
  const s = dane.at(-1);
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Kafelek tytul={`Produkcja z 1 kWp na nasłonecznienie, sezon ${s.sezon}`} wartosc={liczba(s.wskaznik, 2)} opis={`miesiące w wyniku: ${s.miesiaceWskaznika} z 12${s.wskaznik === null ? ', potrzebne co najmniej 3' : ''}`} />
        <Kafelek tytul={`Autokonsumpcja, sezon ${s.sezon}`} wartosc={s.autoProc === null ? '—' : `${liczba(s.autoProc)}%`} opis="część produkcji zużyta od razu w domu" />
      </div>
      <Karta tytul="Fotowoltaika: produkcja na nasłonecznienie" opis="Ile kWh dał 1 kWp instalacji na każdą kWh/m² słońca. Rozbudowa nie zmienia tej miary">
        <PorownanieSezonow opis="Produkcja z 1 kWp na nasłonecznienie" dane={dane} pole="wskaznik" pelny={w => w.pelny} kolor={KOLORY.produkcja} jednostka={JEDNOSTKA} />
        <Tabela naglowki={['Sezon', 'Produkcja, kWh', 'kWh z 1 kWp', 'Autokonsumpcja']} wiersze={[...dane].reverse().map(w => ({
          id: w.sezon_od,
          komorki: [
            <span key="s">{w.sezon}{w.miesiace < 12 && <span className="block text-xs text-gray-500">{w.miesiace} z 12 mies.</span>}</span>,
            liczba(w.produkcja), liczba(w.uzysk),
            w.autoProc === null ? '—' : (
              <span key="a">{liczba(w.autoProc)}%{w.miesiaceAuto < w.miesiace && <span className="block text-xs text-gray-500">z {w.miesiaceAuto} mies.</span>}</span>
            ),
          ],
        }))} />
        <p className="mt-2 text-xs text-gray-500">Od pierwszego pełnego miesiąca po uruchomieniu. Wskaźnik i autokonsumpcja pomijają miesiąc rozbudowy i wymagają co najmniej 3 miesięcy.</p>
      </Karta>
    </>
  );
}

/** Sezony bez kompletu produkcji: tylko oddanie, więc wynik przybliżony. */
function Oddanie({ dane }) {
  const s = dane.at(-1);
  const szacowane = dane.filter(w => w.dniSzacowane > 0);
  return (
    <>
      <Kafelek tytul={`Oddanie z 1 kWp na nasłonecznienie, sezon ${s.sezon} (przybliżone)`} wartosc={liczba(s.wskaznik, 2)} opis={doPoprzedniego(s.zmianaProc, s.dniPorownania)} />
      <Karta tytul="Fotowoltaika: oddanie na nasłonecznienie (przybliżone)" opis="Sezony bez pełnej produkcji. Ile kWh z 1 kWp trafiło do sieci na każdą kWh/m² słońca">
        <PorownanieSezonow opis="Oddanie z 1 kWp na nasłonecznienie" dane={dane} pole="wskaznik" pelny={w => w.pelny} kolor={KOLORY.oddanie} jednostka={JEDNOSTKA} />
        <p className="mt-2 text-sm text-gray-600">
          Nie obejmuje prądu zużytego od razu w domu. Spadek może oznaczać większe własne zużycie, a nie słabszą instalację.
        </p>
        {szacowane.length > 0 && <p className="mt-1 text-xs text-gray-500">Dni z szacunkami Taurona: {szacowane.map(w => `${w.sezon}: ${w.dniSzacowane}`).join(', ')}.</p>}
      </Karta>
    </>
  );
}

const BrakMocy = () => (
  <Karta tytul="Fotowoltaika">
    <p className="text-sm text-gray-600">
      Do porównania sezonów potrzebna jest moc instalacji (kWp) z datą. Wpisz ją w pliku <code>parametry.toml</code> i zaimportuj na Macu.
    </p>
  </Karta>
);

const pobierz = async () => {
  const [sezony, miesieczne, instalacja] = await Promise.all([api.getWydajnosc(), api.getMiesieczne(), api.getInstalacjaPv()]);
  const poczatek = poczatekPv(instalacja);
  const dzienne = poczatek ? await api.getDzienne(poczatek) : [];
  const produkcja = produkcjaPv(miesieczne, instalacja.moce, poczatek);
  const zPelna = new Set(produkcja.filter(s => s.pelny).map(s => s.sezon_od));
  return {
    pompa: sezony.filter(s => s.ogrzewanie_kwh != null || s.cwu_kwh != null),
    produkcja,
    oddanie: oddaniePv(dzienne, instalacja.moce, poczatek).filter(s => s.wskaznik !== null && !zPelna.has(s.sezon_od)),
    brakMocy: poczatek === null && miesieczne.some(m => m.produkcja_kwh > 0 || oddanieMiesiaca(m) > 0),
  };
};

export default function Wydajnosc() {
  const zapytanie = useDanePradu('wydajnosc', pobierz);
  return (
    <Stan zapytanie={zapytanie}>
      {({ pompa, produkcja, oddanie, brakMocy }) => {
        if (!pompa.length && !produkcja.length && !oddanie.length && !brakMocy) return <PustyStan />;
        return (
          <>
            {pompa.length > 0 && <Pompa dane={pompa} />}
            {produkcja.length > 0 && <Produkcja dane={produkcja} />}
            {oddanie.length > 0 && <Oddanie dane={oddanie} />}
            {brakMocy && <BrakMocy />}
          </>
        );
      }}
    </Stan>
  );
}
