import { useState } from 'react';
import { dzis as dzisiaj } from '../../services/energia';
import { formatCurrency } from '../../utils/calculations';
import Button from '../Button';
import { miesiacDaty, przesun } from '../oszczednosci/obliczenia';
import { liczba, miesiacRok, okresPl } from '../prad/format';
import { Kafelek, Karta, Stan } from '../prad/wspolne';
import FormularzFaktury from './FormularzFaktury';
import FormularzOdczytu from './FormularzOdczytu';
import KartaRoku from './KartaRoku';
import { Faktura, Lista, Odczyt } from './listy';
import { jednostka, ostatniPelny, polaczMiesiace, stanMiesiaca, zCena } from './obliczenia';
import { useMedia } from './useMedia';

const RODZAJE = ['gaz'];
const NAZWY = { gaz: 'Gaz' };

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
                  <KartaRoku biezacy={biezacy}
                    serie={[{ nazwa: 'Zużycie', legenda: `Zużycie, ${j.nazwa},`, opis: 'Zużycie gazu', miesiace, pole: j.pole, format: j.format, kolor: '#6366f1' }]}
                    koszt={{ miesiace, opis: 'Koszt gazu', brak: () => '' }}
                    dopisek={(m) => stanMiesiaca(miesiace.get(m))}
                    kolumny={[
                      ['m³', (m) => liczba(miesiace.get(m)?.zuzycie_m3, 1)],
                      ...(j.nazwa === 'kWh' ? [['kWh', (m) => liczba(miesiace.get(m)?.zuzycie_kwh)]] : []),
                      ['Koszt', (m) => liczba(miesiace.get(m)?.koszt, 2)],
                    ]} />
                </>
              ) : (
                <Karta tytul="Nie ma jeszcze zużycia ani kosztów" opis="Zużycie policzymy z faktury albo z dwóch odczytów licznika. Koszty pokażą się z wydatków Mieszkanie, Gaz." />
              )}
              <Karta tytul="Faktury">
                {faktury.length ? <Lista wpisy={faktury} wiersz={f => <Faktura key={f.id} f={f} cena={f.cena_kwh != null && `${zlZaKwh(f.cena_kwh)}/kWh`} onEdytuj={() => setOkno({ faktura: f })} />} />
                  : <p className="text-sm text-gray-600">Nie ma jeszcze faktur. Koszty z wydatków widać także bez nich.</p>}
              </Karta>
              <Karta tytul="Odczyty licznika">
                {odczyty.length ? <Lista wpisy={odczyty} wiersz={o => <Odczyt key={o.id} o={o} onEdytuj={() => setOkno({ odczyt: o })} />} />
                  : <p className="text-sm text-gray-600">Nie ma jeszcze odczytów.</p>}
              </Karta>
              {okno?.faktura !== undefined && (
                <FormularzFaktury {...wspolne} rodzaje={NAZWY} zKwh wpis={okno.faktura} faktury={faktury} osoby={osoby}
                  sprzedawcy={sprzedawcy} />
              )}
              {okno?.odczyt !== undefined && <FormularzOdczytu {...wspolne} licznik="gaz" wpis={okno.odczyt} odczyty={odczyty} dzis={dzis} />}
            </>
          );
        }}
      </Stan>
    </div>
  );
}
