import { useRef, useState } from 'react';
import * as api from '../../services/energia';
import Button from '../Button';
import FormularzWpisu, { PrzyciskEdycji } from './FormularzWpisu';
import { okresyFaktur, rachunkiBezOkresu, zPoprawka } from './obliczenia';
import { dataPl, kwh, kwota, liczba, okresPl } from './format';
import { useDanePradu } from './useDanePradu';
import { Karta, Stan } from './wspolne';

const TYPY = { rozliczeniowa: 'Faktura', prognoza: 'Prognoza', korekta: 'Korekta', nota: 'Nota' };

const FAKTURA = {
  tabela: 'faktury',
  nazwa: { nowy: 'Nowy dokument', edycja: 'Dokument' },
  nowy: () => ({ typ: 'rozliczeniowa', data_wystawienia: api.dzis() }),
  pola: [
    { nazwa: 'typ', etykieta: 'Rodzaj', opcje: TYPY, wymagane: true },
    { nazwa: 'numer', etykieta: 'Numer' },
    { nazwa: 'data_wystawienia', etykieta: 'Data wystawienia', typ: 'date', wymagane: true },
    { nazwa: 'okres_od', etykieta: 'Okres od', typ: 'date' },
    { nazwa: 'okres_do', etykieta: 'Okres do', typ: 'date', pomoc: 'Korekta i nota sumują się z fakturą, gdy mają ten sam okres.' },
    { nazwa: 'kwota_brutto', etykieta: 'Kwota brutto, zł', typ: 'liczba', ujemna: true, pomoc: 'Korekta zmniejszająca rachunek ma minus.' },
    { nazwa: 'zuzycie_kwh', etykieta: 'Zużycie, kWh', typ: 'liczba', ujemna: true },
    { nazwa: 'uwagi', etykieta: 'Uwagi', typ: 'dlugi' },
  ],
  sprawdz: (w) => {
    if (!w.okres_od !== !w.okres_do) return 'Podaj początek i koniec okresu albo zostaw oba pola puste.';
    return w.okres_od > w.okres_do ? 'Koniec okresu nie może być przed początkiem.' : null;
  },
  para: ['okres_od', 'okres_do'], // baza przyjmuje okres z samym początkiem albo końcem
  bledy: { 23505: (w) => (w.numer
      ? 'Dokument z tym numerem już jest na liście.'
      : 'Jest już dokument bez numeru z tą datą i okresem. Wpisz numer albo popraw istniejący.'), 22003: 'Kwota lub zużycie są za duże.' },
};

const TARYFA = {
  tabela: 'taryfy',
  nazwa: { nowy: 'Nowa taryfa', edycja: 'Taryfa' },
  nowy: () => ({ od: `${api.dzis().slice(0, 4)}-01-01` }),
  pola: [
    { nazwa: 'taryfa', etykieta: 'Nazwa taryfy', wymagane: true, pomoc: 'Najwyżej 20 znaków.' },
    { nazwa: 'od', etykieta: 'Obowiązuje od', typ: 'date', wymagane: true },
    { nazwa: 'do', etykieta: 'Obowiązuje do', typ: 'date', pomoc: 'Puste, jeśli nadal obowiązuje.' },
    { nazwa: 'cena_kwh_brutto', etykieta: 'Cena brutto za kWh, zł', typ: 'liczba', cena: true, wymagane: true },
    { nazwa: 'limit_kwh', etykieta: 'Limit, kWh', typ: 'liczba', pomoc: 'Tylko przy mrożeniu cen.' },
    { nazwa: 'cena_ponad_limit_brutto', etykieta: 'Cena ponad limit, zł', typ: 'liczba', cena: true },
    { nazwa: 'uwagi', etykieta: 'Uwagi', typ: 'dlugi' },
  ],
  sprawdz: (w) => {
    if (w.taryfa.length > 20) return 'Nazwa taryfy może mieć najwyżej 20 znaków.';
    if (w.do && w.do < w.od) return 'Koniec nie może być przed początkiem.';
    if ((w.limit_kwh === null) !== (w.cena_ponad_limit_brutto === null)) return 'Limit i cenę ponad limit podaj razem albo zostaw oba pola puste.';
    return w.limit_kwh === 0 ? 'Limit musi być większy od zera.' : null;
  },
  bledy: {
    '23P01': 'Ten okres nakłada się na inną taryfę. Najpierw ustaw koniec poprzedniej.',
    23505: 'Jest już taryfa z tą datą początku.',
    22003: 'Cena lub limit są za duże.',
  },
};

function Dokument({ f, onEdytuj }) {
  return (
    <li className="flex items-center justify-between gap-2">
      <span className="flex-1 min-w-0 break-words">
        {TYPY[f.typ]} {f.numer ?? 'bez numeru'}{f.typ === 'prognoza' && f.okres_od && f.okres_do && ` ${okresPl(f.okres_od, f.okres_do)}`}
        <span className="block text-xs text-gray-500">z {dataPl(f.data_wystawienia)}{f.zuzycie_kwh != null && `, ${kwh(f.zuzycie_kwh)}`}</span>
        {f.uwagi && <span className="block text-xs text-gray-500">{f.uwagi}</span>}
      </span>
      <span className="tabular-nums whitespace-nowrap">{kwota(f.kwota_brutto)}</span>
      <PrzyciskEdycji opis={`${TYPY[f.typ]} ${f.numer ?? `z ${dataPl(f.data_wystawienia)}`}`} onClick={onEdytuj} />
    </li>
  );
}

function Faktury({ faktury, onEdytuj, dodajRef }) {
  const bezOkresu = rachunkiBezOkresu(faktury);
  const prognozy = faktury.filter(f => f.typ === 'prognoza');
  const lista = (dokumenty) => (
    <ul className="pb-3 pl-3 space-y-1 text-sm text-gray-600">{dokumenty.map(f => <Dokument key={f.id} f={f} onEdytuj={() => onEdytuj(f)} />)}</ul>
  );
  return (
    <Karta tytul="Faktury" opis="Koszt okresu to suma wszystkich jego dokumentów"
      akcja={<Button ref={dodajRef} onClick={() => onEdytuj({})} aria-label="Dodaj fakturę" className="shrink-0 min-h-11">Dodaj</Button>}>
      {faktury.length === 0 && <p className="text-sm text-gray-600">Nie ma jeszcze faktur.</p>}
      <ul className="divide-y divide-gray-100">
        {okresyFaktur(faktury).map(o => (
          <li key={o.klucz}>
            <details>
              <summary className="flex items-center justify-between gap-3 min-h-12 cursor-pointer text-sm">
                <span className="text-gray-800">{okresPl(o.od, o.do)}<span className="block text-xs text-gray-500">dokumenty: {o.dokumenty.length}</span></span>
                <span className="font-semibold text-gray-800">{kwota(o.koszt)}</span>
              </summary>
              {lista(o.dokumenty)}
            </details>
          </li>
        ))}
      </ul>
      {bezOkresu.length > 0 && (
        <>
          <h3 className="mt-4 mb-1 text-sm font-medium text-gray-700">Bez okresu, nie wchodzą do kosztów</h3>
          {lista(bezOkresu)}
        </>
      )}
      {prognozy.length > 0 && (
        <>
          <h3 className="mt-4 mb-1 text-sm font-medium text-gray-700">Prognozy, nie wchodzą do kosztów</h3>
          {lista(prognozy)}
        </>
      )}
    </Karta>
  );
}

function ListaTaryf({ taryfy, onEdytuj, dodajRef }) {
  return (
    <Karta tytul="Taryfy" opis="Cena brutto za kWh. Nową cenę wpisz na początku roku, bo model zwrotu liczy dalej po ostatniej"
      akcja={<Button ref={dodajRef} onClick={() => onEdytuj({})} aria-label="Dodaj taryfę" className="shrink-0 min-h-11">Dodaj</Button>}>
      {taryfy.length === 0 && <p className="text-sm text-gray-600">Nie ma jeszcze taryf.</p>}
      <ul className="divide-y divide-gray-100">
        {taryfy.map(t => (
          <li key={t.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <span className="flex-1 min-w-0 text-gray-800">
              {okresPl(t.od, t.do)}
              <span className="block text-xs text-gray-500">
                {t.taryfa}{t.limit_kwh != null && `, ponad ${liczba(t.limit_kwh)} kWh: ${liczba(t.cena_ponad_limit_brutto, 4)} zł`}
              </span>
              {t.uwagi && <span className="block text-xs text-gray-500 break-words">{t.uwagi}</span>}
            </span>
            <span className="font-semibold tabular-nums whitespace-nowrap text-gray-800">{liczba(t.cena_kwh_brutto, 4)} zł</span>
            <PrzyciskEdycji opis={`${t.taryfa} od ${dataPl(t.od)}`} onClick={() => onEdytuj(t)} />
          </li>
        ))}
      </ul>
    </Karta>
  );
}

const pobierz = async () => {
  const [faktury, taryfy] = await Promise.all([api.getFaktury(), api.getTaryfy()]);
  return { faktury, taryfy };
};

export default function Taryfy() {
  const zapytanie = useDanePradu('taryfy', pobierz);
  const [edycja, setEdycja] = useState(null); // { rodzaj: FAKTURA | TARYFA, wpis }
  const fakturyRef = useRef(null);
  const taryfyRef = useRef(null);
  return (
    <Stan zapytanie={zapytanie}>
      {({ faktury, taryfy }) => (
        <>
          <Faktury faktury={faktury} dodajRef={fakturyRef} onEdytuj={(wpis) => setEdycja({ rodzaj: FAKTURA, wpis })} />
          <ListaTaryf taryfy={taryfy} dodajRef={taryfyRef} onEdytuj={(wpis) => setEdycja({ rodzaj: TARYFA, wpis })} />
          {edycja && (
            <FormularzWpisu {...edycja.rodzaj} tytul={edycja.wpis.id ? edycja.rodzaj.nazwa.edycja : edycja.rodzaj.nazwa.nowy} id={edycja.wpis.id}
              poczatkowe={edycja.wpis.id ? edycja.wpis : edycja.rodzaj.nowy()}
              onZamknij={() => setEdycja(null)} onZmiana={(z) => (z
                ? zapytanie.popraw(dane => ({ ...dane, [edycja.rodzaj.tabela]: zPoprawka(dane[edycja.rodzaj.tabela], z) }))
                : zapytanie.refresh())}
              fokusPoUsunieciu={edycja.rodzaj === FAKTURA ? fakturyRef : taryfyRef} />
          )}
        </>
      )}
    </Stan>
  );
}
