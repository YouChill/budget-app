import { useState } from 'react';
import { dzis as dzisiaj } from '../../services/energia';
import { formatCurrency, roundTo2 } from '../../utils/calculations';
import Button from '../Button';
import { miesiacDaty, przesun } from '../oszczednosci/obliczenia';
import { liczba, miesiacRok } from '../prad/format';
import { Kafelek, Karta, Stan } from '../prad/wspolne';
import FormularzFaktury from './FormularzFaktury';
import FormularzOdczytu from './FormularzOdczytu';
import KartaRoku from './KartaRoku';
import { Faktura, Lista, Odczyt, ZeStanem } from './listy';
import { brakRachunku, m3, ostatniPelny, polaczMiesiace, razem, zCena } from './obliczenia';
import { useMedia } from './useMedia';

const NAZWY = { woda: 'Woda', scieki: 'Ścieki' };
const RODZAJE = Object.keys(NAZWY);

const zlZaM3 = (n) => `${liczba(n, 2)} zł`;

/** Koszt miesiąca w rozbiciu, np. „woda 80,00 zł, ścieki 90,00 zł”; przy jednym rachunku mówi, którego nie ma. */
const rozbicie = (m) => brakRachunku(m) || (m?.koszt ? `woda ${formatCurrency(m.koszty.woda)}, ścieki ${formatCurrency(m.koszty.scieki)}` : '');

const Ilosc = ({ tytul, miesiace, brak }) => {
  const m = ostatniPelny(miesiace, 'zuzycie_m3');
  return (
    <Kafelek tytul={m ? `${tytul}, ${miesiacRok(m.miesiac)}` : tytul} wartosc={m3(m?.zuzycie)}
      opis={!m ? brak : [m.szacowany && 'szacowane', m.rokTemu !== null ? `rok wcześniej ${m3(m.rokTemu)}` : 'ostatni miesiąc z kompletem danych'].filter(Boolean).join(', ')} />
  );
};

function Kafelki({ woda, scieki, lacznie, faktury, biezacy }) {
  const obecny = lacznie.get(biezacy);
  const poprzedni = lacznie.get(przesun(biezacy, -1));
  const cena = (rodzaj) => zCena(faktury.filter(f => f.rodzaj === rodzaj), 'cena_m3')[0]?.cena_m3 ?? null;
  const [cenaWody, cenaSciekow] = RODZAJE.map(cena);
  const obie = cenaWody !== null && cenaSciekow !== null;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <Ilosc tytul="Woda" miesiace={woda} brak="potrzebna faktura albo dwa odczyty" />
      <Ilosc tytul="Ścieki" miesiace={scieki} brak="potrzebna faktura za ścieki" />
      <Kafelek tytul="Koszt w tym miesiącu" wartosc={formatCurrency(obecny?.koszt ?? 0)}
        opis={[rozbicie(obecny), obecny?.czekaja_na_bank > 0 && 'czeka na potwierdzenie z banku'].filter(Boolean).join(', ')
          || (poprzedni?.koszt != null ? [`${miesiacRok(poprzedni.miesiac)}: ${formatCurrency(poprzedni.koszt)}`, brakRachunku(poprzedni)].filter(Boolean).join(', ') : 'z wydatków na wodę i ścieki')} />
      <Kafelek tytul={obie ? 'Cena 1 m³ razem' : cenaSciekow !== null ? 'Cena 1 m³ ścieków' : 'Cena 1 m³ wody'} wartosc={obie ? zlZaM3(roundTo2(cenaWody) + roundTo2(cenaSciekow)) : cenaWody ?? cenaSciekow !== null ? zlZaM3(cenaWody ?? cenaSciekow) : '—'}
        opis={obie ? `woda ${zlZaM3(cenaWody)}, ścieki ${zlZaM3(cenaSciekow)}` : cenaWody !== null ? 'nie ma jeszcze ceny ścieków' : cenaSciekow !== null ? 'nie ma jeszcze ceny wody' : 'potrzebne rozliczenie z m³ i kwotą'} />
    </div>
  );
}

/** Woda i ścieki (#298): dwa osobne rachunki, jeden wodomierz. Ilość ścieków pochodzi tylko z faktur. */
export default function Woda() {
  const zapytanie = useMedia(RODZAJE);
  const [okno, setOkno] = useState(null); // { faktura } | { odczyt }, null w środku = nowy wpis
  const dzis = dzisiaj();
  const biezacy = miesiacDaty(dzis);
  const wspolne = { onZamknij: () => setOkno(null), onZmiana: zapytanie.refresh };
  return (
    <div className="space-y-6">
      <Stan zapytanie={zapytanie} czego="danych o wodzie i ściekach">
        {({ faktury, odczyty, zuzycie, koszty, osoby, sprzedawcy }) => {
          const [woda, scieki] = RODZAJE.map(r => polaczMiesiace(zuzycie.filter(z => z.rodzaj === r), koszty.filter(k => k.rodzaj === r), biezacy));
          const lacznie = razem({ woda, scieki });
          return (
            <>
              <div className="flex gap-2 sm:justify-end">
                <Button variant="secondary" onClick={() => setOkno({ odczyt: null })} className="flex-1 sm:flex-none min-h-11">Dodaj odczyt</Button>
                <Button onClick={() => setOkno({ faktura: null })} className="flex-1 sm:flex-none min-h-11">Dodaj fakturę</Button>
              </div>
              {lacznie.size > 0 ? (
                <>
                  <Kafelki woda={woda} scieki={scieki} lacznie={lacznie} faktury={faktury} biezacy={biezacy} />
                  <KartaRoku biezacy={biezacy}
                    serie={[
                      { nazwa: 'Woda', legenda: 'Woda, m³,', opis: 'Zużycie wody', miesiace: woda, pole: 'zuzycie_m3', format: m3, kolor: '#0284c7' },
                      { nazwa: 'Ścieki', legenda: 'Ścieki, m³,', opis: 'Ilość ścieków', miesiace: scieki, pole: 'zuzycie_m3', format: m3, kolor: '#a16207' },
                    ]}
                    koszt={{ miesiace: lacznie, opis: 'Koszt wody i ścieków', brak: brakRachunku }}
                    kolumny={[
                      ['Woda, m³', (m) => <ZeStanem m={woda.get(m)}>{liczba(woda.get(m)?.zuzycie_m3, 1)}</ZeStanem>],
                      ['Ścieki, m³', (m) => <ZeStanem m={scieki.get(m)}>{liczba(scieki.get(m)?.zuzycie_m3, 1)}</ZeStanem>],
                      ['Koszt', (m) => <>{liczba(lacznie.get(m)?.koszt, 2)}{rozbicie(lacznie.get(m)) && <span className="block text-xs text-gray-500">{rozbicie(lacznie.get(m))}</span>}</>],
                    ]} />
                </>
              ) : (
                <Karta tytul="Nie ma jeszcze zużycia ani kosztów" opis="Zużycie wody policzymy z faktury albo z dwóch odczytów wodomierza, a ścieki z faktury. Koszty pokażą się z wydatków Mieszkanie, Woda oraz Mieszkanie, Ścieki." />
              )}
              <Karta tytul="Faktury">
                {faktury.length ? (
                  <Lista wpisy={faktury} wiersz={f => (
                    <Faktura key={f.id} f={f} rodzaj={NAZWY[f.rodzaj]} cena={f.cena_m3 != null && `${zlZaM3(f.cena_m3)}/m³`} onEdytuj={() => setOkno({ faktura: f })} />
                  )} />
                ) : <p className="text-sm text-gray-600">Nie ma jeszcze faktur. Koszty z wydatków widać także bez nich.</p>}
              </Karta>
              <Karta tytul="Odczyty wodomierza">
                {odczyty.length ? <Lista wpisy={odczyty} wiersz={o => <Odczyt key={o.id} o={o} onEdytuj={() => setOkno({ odczyt: o })} />} />
                  : <p className="text-sm text-gray-600">Nie ma jeszcze odczytów.</p>}
              </Karta>
              {okno?.faktura !== undefined && <FormularzFaktury {...wspolne} rodzaje={NAZWY} wpis={okno.faktura} faktury={faktury} osoby={osoby} sprzedawcy={sprzedawcy} />}
              {okno?.odczyt !== undefined && <FormularzOdczytu {...wspolne} licznik="woda" wpis={okno.odczyt} odczyty={odczyty} dzis={dzis} />}
            </>
          );
        }}
      </Stan>
    </div>
  );
}
