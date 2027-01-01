import { useEffect, useRef, useState } from 'react';
import * as api from '../../services/media';
import { useToast } from '../../contexts/ToastContext';
import { radaPoBledzie } from '../../lib/bladPobrania';
import { wynikNieznany } from '../../lib/limitCzasu';
import { naGrosze, parsujUlamek, udzialWGroszach } from '../../lib/odciski';
import { biezacyUzytkownik } from '../../lib/wlasciciel';
import { oglosZmiany } from '../../lib/zmianyDanych';
import { formatCurrency, roundTo2 } from '../../utils/calculations';
import { logger } from '../../utils/logger';
import ConfirmDialog from '../ConfirmDialog';
import { Okno, POLE } from '../oszczednosci/okno';
import { useZapis } from '../oszczednosci/useZapis';
import { dataPl } from '../prad/format';
import { liczbaZPola } from '../prad/obliczenia';
import { TYPY, ostrzezeniaFaktury } from './obliczenia';
import { Ostrzezenia, Pole, PrzyciskUsun, Zaznacz } from './pola';
import { naTekst, niedokonczona, polaZe, pozaZakresem } from './polaFormularza';

const BLEDY = {
  23505: 'Faktura z tym numerem już jest na liście.',
  23503: 'Tego wydatku już nie ma. Mógł zostać usunięty na innym urządzeniu. Kliknij „Wróć” i zapisz jeszcze raz.',
  BRAK_WPISU: 'Tej faktury już nie ma. Mogła zostać usunięta na innym urządzeniu.',
  ZMIENIONY_OBOK: 'Wydatek tej faktury odłączono albo usunięto na innym urządzeniu. Zamknij okno i otwórz ją z listy jeszcze raz.',
  MD002: 'Ta faktura ma już wydatek, więc nowego nie dodano.',
  MD003: 'Wydatek potwierdził już bank. Zamknij okno i otwórz fakturę z listy jeszcze raz.',
  MD004: 'Ta faktura ma już inny wydatek, zapisany wcześniej albo na innym urządzeniu. Zamknij okno i sprawdź listę. Jeśli tamten wydatek jest zbędny, usuń fakturę razem z nim i dodaj ją jeszcze raz.',
  MD005: 'Ten wydatek należy już do innej faktury. Kliknij „Wróć”, sprawdź numer i zapisz jeszcze raz.',
};
// Przy edycji faktury, która ma wydatek, nie ma czego wybierać: musi najpierw oddać swój.
const MD002_Z_WYDATKIEM = 'Faktura o tym numerze od tego sprzedawcy ma już osobny wydatek. Popraw numer albo najpierw odłącz wydatek od tej faktury.';
const PO_ZAMKNIECIU = 'Nie wiadomo, czy faktura się zapisała. Sprawdź listę, zanim wpiszesz ją jeszcze raz.';

const FAKTURY = ['typ', 'numer', 'okres_od', 'okres_do', 'zuzycie_m3', 'zuzycie_kwh', 'uwagi'];
const WYDATKU = ['kwota_pelna', 'udzial', 'kontrahent', 'data_wystawienia', 'termin', 'osoba', 'bez_banku'];
const DATY = { okres_od: 'Okres od', okres_do: 'Okres do', data_wystawienia: 'Data wystawienia', termin: 'Termin płatności' };
const wybierz = (rekord, pola) => Object.fromEntries(pola.map(p => [p, rekord[p]]));

/** Wydatki, które mogą być już tym rachunkiem, albo nowy. */
function WyborWydatku({ kandydaci, tylkoTen, wybor, onWybierz, kwotaFaktury, udzial, rodzaj, rodzaje }) {
  const naglowekRef = useRef(null);
  useEffect(() => naglowekRef.current?.focus(), []);
  const wybrany = kandydaci.find(k => k.id === wybor);
  const powinno = udzialWGroszach(naGrosze(kwotaFaktury), udzial) / 100;
  // Wydatek już podzielony, a udziału nie wpisano: rachunek jest ten sam.
  const inny = wybrany && wybrany.kwota !== powinno && (udzial !== null || wybrany.kwota_pelna !== kwotaFaktury);
  // Rachunek za ścieki bywa wpisany jako „Woda” i odwrotnie.
  const innaKategoria = wybrany && wybrany.podkategoria !== rodzaje[rodzaj] && Object.values(rodzaje).includes(wybrany.podkategoria);
  const opcja = (id, tresc) => (
    <label key={id} className="flex items-start gap-3 min-h-11 py-2 text-sm">
      <input type="radio" name="wydatek" checked={wybor === id} onChange={() => onWybierz(id)} className="mt-0.5 h-5 w-5 shrink-0 accent-indigo-600" />
      {tresc}
    </label>
  );
  return (
    <div className="space-y-3">
      <p ref={naglowekRef} tabIndex={-1} className="text-sm text-gray-600 outline-none">
        {tylkoTen ? 'Faktura o tym numerze od tego sprzedawcy ma już wydatek. Połącz je albo wróć i popraw numer.'
          : kandydaci.every(k => k.innyRodzaj) ? 'Zgadza się kwota albo numer, ale nie podkategoria. Połącz tylko wtedy, gdy to na pewno ten rachunek.'
          : kandydaci.length > 1 ? 'Te wydatki pasują do faktury. Jeśli któryś jest za nią, połącz je, żeby rachunek nie liczył się dwa razy.'
          : 'Ten wydatek pasuje do faktury. Połącz je, żeby rachunek nie liczył się dwa razy.'}
      </p>
      <fieldset className="divide-y divide-gray-100">
        <legend className="sr-only">Wydatek za tę fakturę</legend>
        {kandydaci.map(k => opcja(k.id, (
          <>
            <span className="min-w-0 flex-1 text-gray-800 break-words">{dataPl(k.data)}
              <span className="block text-gray-500">{[k.podkategoria || k.kategoria, k.komentarz].filter(Boolean).join(', ')}</span>
            </span>
            <span className="max-w-[50%] text-right font-medium text-gray-800 tabular-nums">{formatCurrency(k.kwota)}</span>
          </>
        )))}
        {!tylkoTen && opcja('nowy', <span className="text-gray-800">Żaden z nich, dodaj nowy wydatek</span>)}
      </fieldset>
      {innaKategoria && (
        <p role="status" className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          Ten wydatek ma podkategorię „{wybrany.podkategoria}”. Tutaj policzymy go jako „{rodzaje[rodzaj]}”, a w Miesiącu i Roku zostanie pod „{wybrany.podkategoria}”, dopóki tego nie zmienisz.
        </p>
      )}
      {inny && (
        <p role="status" className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          Wydatek zostaje bez zmian: {formatCurrency(wybrany.kwota)}, a {udzial ? 'nasz udział w fakturze to' : 'na fakturze jest'} {formatCurrency(powinno)}.
        </p>
      )}
    </div>
  );
}

/**
 * Nowa faktura albo zmiana istniejącej. Z kwotą zapisuje też wydatek: nowy albo wybrany z pasujących.
 * Kwotę, osobę i termin zmienia się tu, dopóki wydatek czeka na bank; potem tylko w Miesiącu.
 * `rodzaje`: { rodzaj: nazwa } do wyboru przy nowej; `faktury` wszystkich tych rodzajów, od najnowszych. Działa tylko z siecią.
 */
export default function FormularzFaktury({ rodzaje, wpis, faktury, osoby, sprzedawcy, zKwh, onZamknij, onZmiana }) {
  const { addToast } = useToast();
  const nieznanyRef = useRef(false);
  const wysylaRef = useRef(false);
  const zamknij = () => {
    if (nieznanyRef.current && !wysylaRef.current) addToast(PO_ZAMKNIECIU, 'error');
    onZamknij();
  };
  const maWydatek = Boolean(wpis?.transakcja_id);
  const zapis = useZapis({
    onZamknij: zamknij, onZmiana, bledy: maWydatek ? { ...BLEDY, MD002: MD002_Z_WYDATKIEM } : BLEDY, modul: 'Media', odrzucone: 'Baza odrzuciła te wartości. Sprawdź daty i liczby.',
    poZamknieciu: () => (nieznanyRef.current ? PO_ZAMKNIECIU : null),
  });
  const zamkniety = maWydatek && !wpis.czeka_na_bank; // potwierdzony przez bank albo bez wyciągu
  // Nowa faktura jest zwykle od tego samego sprzedawcy i dzielona tak samo jak poprzednia.
  const podpowiedz = (rodzaj) => {
    const f = faktury.find(x => x.rodzaj === rodzaj && x.kontrahent);
    return { udzial: f?.udzial ?? '', kontrahent: f?.kontrahent ?? '', osoba: f?.osoba ?? osoby[0] ?? '' };
  };
  const [poczatkowe] = useState(() => {
    const rodzaj = wpis?.rodzaj ?? Object.keys(rodzaje)[0];
    const wzor = wpis ?? podpowiedz(rodzaj);
    return {
      rodzaj,
      typ: wpis?.typ ?? 'rozliczenie', numer: wpis?.numer ?? '', okres_od: wpis?.okres_od ?? '', okres_do: wpis?.okres_do ?? '',
      zuzycie_m3: naTekst(wpis?.zuzycie_m3), zuzycie_kwh: naTekst(wpis?.zuzycie_kwh), uwagi: wpis?.uwagi ?? '',
      kwota_pelna: naTekst(wpis?.kwota_pelna), udzial: wzor?.udzial ?? '', kontrahent: wzor?.kontrahent ?? '',
      data_wystawienia: wpis?.data_wystawienia ?? '', termin: wpis?.termin ?? '', osoba: wzor?.osoba ?? osoby[0] ?? '', bez_banku: false,
    };
  });
  const [pola, setPola] = useState(poczatkowe);
  const [kandydaci, setKandydaci] = useState(null); // niepusta lista = krok wyboru
  const [wybor, setWybor] = useState(null); // id wydatku | 'nowy'
  const [tylkoTen, setTylkoTen] = useState(false); // dokument ma już wydatek (MD002), nowego nie da się dodać
  const [szuka, setSzuka] = useState(false);
  const [pyta, setPyta] = useState(null); // 'usun' | 'rozlacz'
  const [usunWydatek, setUsunWydatek] = useState(false);
  const [noweId] = useState(() => ({ faktura: crypto.randomUUID(), wydatek: crypto.randomUUID() }));
  // Poprzedni wybór: { kandydat (null = „Żaden z nich”), rachunek }. Wskazany wydatek zostaje na liście, bo jeśli
  // tamta próba dotarła, baza już go nie proponuje. Zaznaczamy go z góry tylko dla tego samego rachunku.
  const poprzedniRef = useRef(null);
  const dotknieteRef = useRef(new Set()); // pola zmienione ręcznie
  const zWydatkiemRef = useRef(false); // próba o nieznanym wyniku mogła zapisać wydatek
  const otwartyRef = useRef(true);
  useEffect(() => {
    otwartyRef.current = true;
    return () => { otwartyRef.current = false; };
  }, []);
  const bylaProbaRef = useRef(false);
  const ramkaRef = useRef(null);
  const ustaw = (nazwa) => (w) => {
    dotknieteRef.current.add(nazwa);
    setPola(p => ({ ...p, [nazwa]: w }));
  };
  const pole = polaZe(pola, ustaw);
  const { rodzaj } = pola;
  // Podpowiedź poprzedniego rodzaju zamieniamy, a to, co wpisano ręcznie, zostaje.
  const zmienRodzaj = (nowy) => {
    const nietkniete = Object.entries(podpowiedz(nowy)).filter(([n]) => !dotknieteRef.current.has(n));
    setPola(p => ({ ...p, rodzaj: nowy, ...Object.fromEntries(nietkniete) }));
  };

  const wartosci = (z) => ({
    typ: z.typ, numer: z.numer.trim() || null, okres_od: z.okres_od || null, okres_do: z.okres_do || null,
    zuzycie_m3: liczbaZPola(z.zuzycie_m3), zuzycie_kwh: liczbaZPola(z.zuzycie_kwh), uwagi: z.uwagi.trim() || null,
    kwota_pelna: liczbaZPola(z.kwota_pelna), udzial: z.udzial.replace(/\s/g, '') || null, kontrahent: z.kontrahent.trim().toLowerCase() || null,
    data_wystawienia: z.data_wystawienia || null, termin: z.termin || null, osoba: z.osoba || null, bez_banku: z.bez_banku,
  });
  const w = wartosci(pola);
  const kwotaOk = w.kwota_pelna > 0;
  const udzialOk = w.udzial === null || (parsujUlamek(w.udzial) !== null && /^[1-9]\d{0,3}\/[1-9]\d{0,3}$/.test(w.udzial));

  const problem = () => {
    if (niedokonczona(ramkaRef.current)) return 'Dokończ datę albo ją wyczyść.';
    if (!w.okres_od || !w.okres_do) return 'Uzupełnij pola „Okres od” i „Okres do”.';
    const zlaData = Object.keys(DATY).find(d => pozaZakresem(w[d]));
    if (zlaData) return `W polu „${DATY[zlaData]}” podaj datę z lat 2000–2100.`;
    if (w.okres_do < w.okres_od) return 'Koniec okresu nie może być przed początkiem.';
    if (w.zuzycie_m3 !== null && !(w.zuzycie_m3 >= 0)) return `W polu „${rodzaj === 'scieki' ? 'Ilość' : 'Zużycie'}, m³” wpisz liczbę, np. 123,4.`;
    if (w.zuzycie_kwh !== null && !(w.zuzycie_kwh >= 0)) return 'W polu „Zużycie, kWh” wpisz liczbę, np. 1234,5.';
    if (zamkniety) return null;
    if (w.kwota_pelna === null) {
      if (maWydatek) return 'Uzupełnij pole „Kwota do zapłaty”. Żeby usunąć wydatek, usuń fakturę razem z nim.';
      return zWydatkiemRef.current ? 'Poprzednia próba mogła już dodać wydatek. Zostaw kwotę, a po zapisaniu sprawdź fakturę na liście.' : null;
    }
    if (!kwotaOk || roundTo2(w.kwota_pelna) !== w.kwota_pelna) return 'W polu „Kwota do zapłaty” wpisz kwotę większą od zera, np. 250,40.';
    if (!udzialOk) return 'W polu „Nasz udział” wpisz ułamek, np. 1/2, albo zostaw je puste.';
    if (!w.kontrahent) return 'Uzupełnij pole „Sprzedawca”. Po nim rozpoznamy płatność na wyciągu.';
    if (!w.termin) return 'Uzupełnij pole „Termin płatności”.';
    return w.osoba ? null : 'Wybierz osobę. Osoby dodaje się w Ustawieniach.';
  };

  const wyslij = (operacja, potwierdzenie, zWydatkiem = false) => zapis.wykonaj(async (autor) => {
    wysylaRef.current = true;
    try {
      await operacja(autor);
      nieznanyRef.current = false;
    } catch (err) {
      if (wynikNieznany(err)) {
        nieznanyRef.current = true;
        zWydatkiemRef.current ||= zWydatkiem;
      }
      if (['23503', 'MD005'].includes(err.code)) poprzedniRef.current = null; // tego wydatku nie da się już wskazać
      if (err.code === 'MD002' && err.details && !maWydatek) {
        const jego = await api.getWydatek(err.details).catch(() => []);
        if (jego.length) {
          setKandydaci(jego);
          setTylkoTen(true);
          setWybor(jego[0].id);
        }
      }
      throw err;
    } finally {
      wysylaRef.current = false;
      oglosZmiany(['transakcje', 'zobowiazania']); // Miesiąc i Pulpit mają pokazać wydatek od razu
    }
  }, potwierdzenie);

  /** `decyzja`: { tryb, id } dla faktury, która dostaje wydatek, albo null. */
  const wyslijZapis = (decyzja) => {
    const opis = wybierz(w, WYDATKU);
    if (!wpis) {
      return wyslij((autor) => api.dodajFakture(noweId.faktura, { ...wybierz(w, FAKTURY), rodzaj }, decyzja && { ...opis, ...decyzja }, autor),
        !decyzja ? 'Faktura dodana' : decyzja.tryb === 'nowy' ? 'Faktura i wydatek dodane' : 'Faktura dodana i połączona z wydatkiem', Boolean(decyzja));
    }
    const przedtem = wartosci(poczatkowe);
    const zmienione = (nazwy) => Object.fromEntries(nazwy.filter(n => bylaProbaRef.current || w[n] !== przedtem[n]).map(n => [n, w[n]]));
    const zmiany = zmienione(FAKTURY);
    const zmianyWydatku = decyzja ? opis : maWydatek && !zamkniety ? zmienione(WYDATKU) : {};
    if (!decyzja && !Object.keys(zmiany).length && !Object.keys(zmianyWydatku).length) {
      addToast('Nic nie zmieniono', 'info');
      return onZamknij();
    }
    bylaProbaRef.current = true;
    return wyslij((autor) => api.zmienFakture(wpis.id, zmiany, { zmianyWydatku, wybor: decyzja }, autor), 'Zmiany zapisane', Boolean(decyzja));
  };

  /** Pasujące wydatki; z innego rodzaju z tego ekranu dopiero na końcu i z `innyRodzaj`. */
  const szukajWydatkow = async () => {
    const listy = await Promise.all([rodzaj, ...Object.keys(rodzaje).filter(r => r !== rodzaj)].map(r => api.kandydaciWydatku({ ...w, rodzaj: r })));
    const znane = new Set();
    return listy.flatMap((lista, i) => lista.map(k => (i ? { ...k, innyRodzaj: true } : k))).filter(k => !znane.has(k.id) && znane.add(k.id));
  };

  const zapisz = async () => {
    const rachunek = JSON.stringify([rodzaj, w.kwota_pelna, w.udzial, w.numer, w.data_wystawienia, w.termin]);
    if (kandydaci) {
      if (!wybor) return zapis.setBlad('Wybierz wydatek albo „Żaden z nich”.');
      poprzedniRef.current = { kandydat: kandydaci.find(k => k.id === wybor) ?? null, rachunek };
      return wyslijZapis(wybor === 'nowy' ? { tryb: 'nowy', id: noweId.wydatek } : { tryb: 'istniejacy', id: wybor });
    }
    const blad = problem();
    if (blad) return zapis.setBlad(blad);
    if (maWydatek || w.kwota_pelna === null) return wyslijZapis(null);
    zapis.setBlad(null);
    setSzuka(true);
    const autor = biezacyUzytkownik(); // przed pierwszym await — wpis jest jego
    // Okno zamknięte albo konto zmienione w trakcie szukania: z zapisu zrezygnowano.
    const nieaktualne = () => !otwartyRef.current || biezacyUzytkownik() !== autor;
    try {
      const pasujace = await szukajWydatkow();
      if (nieaktualne()) return;
      const poprzedni = poprzedniRef.current;
      const wskazany = poprzedni?.kandydat;
      const lista = wskazany && !pasujace.some(k => k.id === wskazany.id) ? [wskazany, ...pasujace] : pasujace;
      if (lista.length) {
        setKandydaci(lista);
        if (poprzedni) setWybor(poprzedni.rachunek === rachunek ? wskazany?.id ?? 'nowy' : null);
        else setWybor(lista.length === 1 && !lista[0].innyRodzaj ? lista[0].id : null);
        return;
      }
    } catch (err) {
      if (nieaktualne()) return;
      logger.warn('Media', 'Nie udało się sprawdzić wydatków', err);
      return zapis.setBlad(`Nie udało się sprawdzić, czy ten rachunek jest już w wydatkach, więc nic nie zapisano. ${radaPoBledzie(err)}`);
    } finally {
      setSzuka(false);
    }
    return wyslijZapis({ tryb: 'nowy', id: noweId.wydatek });
  };
  const wroc = () => {
    setKandydaci(null);
    setTylkoTen(false);
    setWybor(null);
    zapis.setBlad(null);
  };

  const stanOkna = { ...zapis, trwa: zapis.trwa || szuka };
  if (kandydaci) {
    return (
      <Okno tytul="Czy ten rachunek jest już w wydatkach?" zapis={stanOkna} onSubmit={zapisz} onAnuluj={zamknij}
        akcja={<button type="button" disabled={stanOkna.trwa} onClick={wroc} className="min-h-11 px-2 text-sm font-medium text-indigo-700 hover:underline disabled:opacity-50">Wróć</button>}>
        <WyborWydatku kandydaci={kandydaci} tylkoTen={tylkoTen} wybor={wybor} onWybierz={setWybor} kwotaFaktury={w.kwota_pelna} udzial={w.udzial} rodzaj={rodzaj} rodzaje={rodzaje} />
      </Okno>
    );
  }
  // Baza przy zmianie kwoty, osoby albo terminu ustawia wydatkowi datę terminu.
  const przesunieDate = maWydatek && !zamkniety && w.termin && wpis.wydatek_data !== w.termin
    && ['kwota_pelna', 'udzial', 'osoba', 'termin'].some(n => w[n] !== wartosci(poczatkowe)[n]);
  const kwotaWydatku = maWydatek && formatCurrency(wpis.wydatek_kwota);
  return (
    <Okno tytul={wpis ? 'Faktura' : 'Nowa faktura'} zapis={stanOkna} onSubmit={zapisz} onAnuluj={zamknij}
      akcja={wpis && <PrzyciskUsun zapis={stanOkna} onClick={() => setPyta('usun')} />}>
      <div ref={ramkaRef} className="space-y-4">
        {wpis ? Object.keys(rodzaje).length > 1 && <p className="text-sm font-medium text-gray-700">{rodzaje[rodzaj]}</p> : Object.keys(rodzaje).length > 1 && (
          <Pole etykieta="Za co"><select value={rodzaj} onChange={(e) => zmienRodzaj(e.target.value)} className={POLE}>
            {Object.entries(rodzaje).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>)}
          </select></Pole>
        )}
        <div className="grid grid-cols-2 items-end gap-3">
          <Pole etykieta="Rodzaj"><select value={pola.typ} onChange={(e) => ustaw('typ')(e.target.value)} className={POLE}>
            {Object.entries(TYPY).map(([id, nazwa]) => <option key={id} value={id}>{nazwa}</option>)}
          </select></Pole>
          <Pole etykieta="Numer" opcjonalne><input maxLength={100} {...pole.tekst('numer')} /></Pole>
          <Pole etykieta="Okres od"><input {...pole.data('okres_od')} /></Pole>
          <Pole etykieta="Okres do"><input {...pole.data('okres_do')} /></Pole>
          <Pole etykieta={rodzaj === 'scieki' ? 'Ilość, m³' : 'Zużycie, m³'} opcjonalne><input {...pole.liczba('zuzycie_m3')} /></Pole>
          {zKwh && <Pole etykieta="Zużycie, kWh" opcjonalne><input {...pole.liczba('zuzycie_kwh')} /></Pole>}
        </div>
        {!zamkniety && (
          <Pole etykieta="Kwota do zapłaty" opcjonalne={!maWydatek}
            pomoc={maWydatek ? 'Pełna kwota z faktury, przed podziałem.' : 'Pełna kwota z faktury, przed podziałem. Bez kwoty zapiszemy samo zużycie, bez wydatku.'}>
            <input {...pole.liczba('kwota_pelna')} />
          </Pole>
        )}
        {kwotaOk && w.typ === 'rozliczenie' && !zamkniety && (
          <p className="text-xs text-gray-500">Jeśli kwota jest pomniejszona o zapłacone prognozy, dodaj też te prognozy. Bez nich cena wyjdzie za niska.</p>
        )}
        {!zamkniety && w.kwota_pelna !== null && (
          <>
            <Pole etykieta="Nasz udział" opcjonalne pomoc={kwotaOk && udzialOk
              ? `Do wydatków trafi ${formatCurrency(udzialWGroszach(naGrosze(w.kwota_pelna), w.udzial) / 100)}.` : 'Ułamek, np. 1/2. Puste: cała kwota.'}>
              <input placeholder="np. 1/2" {...pole.tekst('udzial')} />
            </Pole>
            <Pole etykieta="Sprzedawca" pomoc="Po nim rozpoznamy płatność na wyciągu."><input list="sprzedawcy" maxLength={100} {...pole.tekst('kontrahent')} /></Pole>
            <datalist id="sprzedawcy">{sprzedawcy.map(s => <option key={s} value={s} />)}</datalist>
            <div className="grid grid-cols-2 items-end gap-3">
              <Pole etykieta="Data wystawienia" opcjonalne><input {...pole.data('data_wystawienia')} /></Pole>
              <Pole etykieta="Termin płatności"><input {...pole.data('termin')} /></Pole>
            </div>
            <Pole etykieta="Osoba">
              <select value={pola.osoba} onChange={(e) => ustaw('osoba')(e.target.value)} className={POLE}>
                {!osoby.includes(pola.osoba) && <option value={pola.osoba}>{pola.osoba || 'Wybierz…'}</option>}
                {osoby.map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            </Pole>
            <Zaznacz etykieta="Płatności nie będzie na wyciągu" pomoc="Na przykład gotówka. Inaczej wydatek poczeka na potwierdzenie z banku."
              wartosc={pola.bez_banku} onZmiana={ustaw('bez_banku')} />
          </>
        )}
        <Pole etykieta="Uwagi" opcjonalne><input maxLength={500} {...pole.tekst('uwagi')} /></Pole>
      </div>
      {maWydatek && (
        <div className="text-sm text-gray-600">
          <p>Wydatek: {kwotaWydatku}, {dataPl(wpis.wydatek_data)}, {wpis.potwierdzony ? 'potwierdzony przez bank' : zamkniety ? 'bez wyciągu' : 'czeka na bank'}.
            {zamkniety && ' Kwotę, datę i osobę zmienisz w Miesiącu.'}</p>
          <button type="button" disabled={stanOkna.trwa} onClick={() => setPyta('rozlacz')} className="min-h-11 font-medium text-indigo-700 hover:underline disabled:opacity-50">Odłącz wydatek</button>
        </div>
      )}
      <Ostrzezenia lista={[...ostrzezeniaFaktury({ ...w, rodzaj, id: wpis?.id }, faktury),
        przesunieDate && `Zapis zmieni też datę wydatku: z ${dataPl(wpis.wydatek_data)} na termin płatności, ${dataPl(w.termin)}.`].filter(Boolean)} />
      {pyta === 'rozlacz' && (
        <ConfirmDialog title="Odłączyć wydatek?" confirmLabel="Odłącz" isWarning message="Faktura i wydatek zostaną, ale ceny za ten okres nie policzymy."
          onCancel={() => setPyta(null)} onConfirm={() => { setPyta(null); wyslij((autor) => api.rozlaczFakture(wpis.id, autor), 'Wydatek odłączony'); }} />
      )}
      {pyta === 'usun' && (
        <ConfirmDialog title="Usunąć tę fakturę?"
          message={<>
            {wpis.potwierdzony && 'Wydatek potwierdził bank, więc zostanie. '}Tej operacji nie można cofnąć.
            {maWydatek && !wpis.potwierdzony && <Zaznacz etykieta={`Usuń też wydatek ${kwotaWydatku}`} pomoc="Inaczej zostanie w wydatkach." wartosc={usunWydatek} onZmiana={setUsunWydatek} />}
          </>}
          onCancel={() => setPyta(null)}
          onConfirm={() => {
            setPyta(null);
            wyslij((autor) => api.usunFakture(wpis.id, usunWydatek, autor), usunWydatek ? 'Faktura i wydatek usunięte' : 'Faktura usunięta');
          }} />
      )}
    </Okno>
  );
}
