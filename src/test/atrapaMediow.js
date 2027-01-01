// Zmyślone media dla testów i zrzutów. Gaz: rozliczenia co dwa miesiące, odczyty co miesiąc, wydatki z faktur.
const iso = (rok, mies, dzien) => new Date(Date.UTC(rok, mies - 1, dzien)).toISOString().slice(0, 10);
const SEZON = [200, 170, 130, 70, 30, 15, 12, 12, 25, 80, 130, 180]; // m³ od stycznia
const PRZELICZNIK = 11.2;
const zaokr = (n, ile = 2) => Math.round(n * 10 ** ile) / 10 ** ile;

const faktura = (id, inne) => ({
  id, rodzaj: 'gaz', typ: 'rozliczenie', numer: null, zuzycie_m3: null, zuzycie_kwh: null, wspolczynnik: null, uwagi: null, transakcja_id: null, created_at: '2026-01-01T10:00:00Z',
  wydatek_data: null, wydatek_kwota: null, udzial: null, osoba: null, kwota_pelna: null, kontrahent: null, termin: null, data_wystawienia: null,
  czeka_na_bank: false, potwierdzony: false, nachodzi_rozliczenie: false, koszt_okresu: null, cena_m3: null, cena_kwh: null, ...inne,
});
const zWydatkiem = (id, kwota, data, inne) => ({
  transakcja_id: `w-${id}`, wydatek_kwota: kwota, kwota_pelna: kwota, wydatek_data: data, termin: data, osoba: 'Osoba A', kontrahent: 'gazownia', potwierdzony: true, ...inne,
});

function zbuduj() {
  const zuzycie = [];
  const odczyty = [];
  const faktury = [];
  let stan = 1000;
  for (let i = 0; i < 23; i++) {
    const [rok, mies] = [2025 + Math.floor(i / 12), (i % 12) + 1];
    const ile = Math.round(SEZON[i % 12] * (rok === 2026 ? 0.9 : 1));
    odczyty.push({ id: `o${i}`, licznik: 'gaz', data: iso(rok, mies, 1), stan_m3: stan, uwagi: i === 12 ? 'Odczyt z aplikacji dostawcy' : null });
    stan += ile;
    zuzycie.push({ rodzaj: 'gaz', miesiac: iso(rok, mies, 1), zuzycie_m3: ile, zuzycie_kwh: Math.round(ile * PRZELICZNIK), pelny: true, szacowany: i === 6 || i === 21 });
    if (i % 2 === 1) {
      const razem = ile + zuzycie.at(-2).zuzycie_m3;
      const kwh = Math.round(razem * PRZELICZNIK);
      const kwota = zaokr(40 + kwh * (rok === 2026 ? 0.33 : 0.3));
      faktury.push(faktura(`f${i}`, {
        numer: `FV/${rok}/${String(mies).padStart(2, '0')}/17`, okres_od: iso(rok, mies - 1, 1), okres_do: iso(rok, mies + 1, 0), zuzycie_m3: razem, zuzycie_kwh: kwh,
        cena_kwh: zaokr(kwota / kwh, 4), cena_m3: zaokr(kwota / razem, 4), koszt_okresu: kwota, created_at: `${iso(rok, mies + 1, 5)}T10:00:00Z`,
        ...zWydatkiem(`f${i}`, kwota, iso(rok, mies + 1, 18), i === 21 ? { potwierdzony: false, czeka_na_bank: true, wydatek_data: '2026-12-28', termin: '2026-12-28' } : {}),
      }));
    }
  }
  odczyty.push({ id: 'o23', licznik: 'gaz', data: '2026-12-01', stan_m3: stan, uwagi: null }, { id: 'o24', licznik: 'gaz', data: '2026-12-15', stan_m3: stan + 70, uwagi: null });
  zuzycie.push({ rodzaj: 'gaz', miesiac: '2026-12-01', zuzycie_m3: 70, zuzycie_kwh: 784, pelny: false, szacowany: false });
  return { zuzycie, odczyty: odczyty.toReversed(), faktury: faktury.toReversed() };
}

const koszty = (faktury) => faktury.toReversed().map(f => ({ rodzaj: 'gaz', miesiac: `${f.wydatek_data.slice(0, 7)}-01`, koszt: f.wydatek_kwota, czekaja_na_bank: f.czeka_na_bank ? 1 : 0 }));

/** Dwa wydatki, które mogą być fakturą z formularza na zrzucie. */
const KANDYDACI = [
  { id: 'k1', data: '2026-12-14', kwota: 318.4, kwota_pelna: null, kategoria: 'Mieszkanie', podkategoria: 'Gaz', komentarz: 'Przelew za gaz', numer_w_opisie: false, potwierdzony: true },
  { id: 'k2', data: '2026-12-09', kwota: 318.4, kwota_pelna: null, kategoria: 'Dom', podkategoria: null, komentarz: 'Market budowlany', numer_w_opisie: false, potwierdzony: false },
];

/** 'dane' | 'pusto' | 'same-wydatki' → wiersze według widoków i funkcji schematu media. */
export function mediaZBazy(scenariusz = 'dane') {
  if (scenariusz === 'pusto') return {};
  const { zuzycie, odczyty, faktury } = zbuduj();
  if (scenariusz === 'same-wydatki') return { v_koszty_miesieczne: koszty(faktury) };
  return { v_faktury: faktury, odczyty, v_zuzycie_miesieczne: zuzycie, v_koszty_miesieczne: koszty(faktury), kandydaci_wydatku: KANDYDACI };
}

/** Woda i ścieki: rachunki co dwa miesiące, ten sam okres, osobne faktury. Ostatniej za ścieki jeszcze nie ma. */
export function wodaZBazy(scenariusz = 'dane') {
  if (scenariusz === 'pusto') return {};
  const [v_faktury, odczyty, v_zuzycie_miesieczne] = [[], [], []];
  let stan = 300;
  for (let i = 0; i < 23; i++) {
    const [rok, mies] = [2025 + Math.floor(i / 12), (i % 12) + 1];
    const ile = 9 + ((i * 5) % 4) + (mies > 5 && mies < 9 ? 4 : 0);
    const jestSciek = i < 22;
    if (i % 2 === 0) odczyty.push({ id: `wo${i}`, licznik: 'woda', data: iso(rok, mies, 1), stan_m3: stan, uwagi: null });
    stan += ile;
    for (const rodzaj of jestSciek ? ['woda', 'scieki'] : ['woda']) {
      v_zuzycie_miesieczne.push({ rodzaj, miesiac: iso(rok, mies, 1), zuzycie_m3: ile, zuzycie_kwh: null, pelny: true, szacowany: i === 4 });
      if (i % 2 === 0 && i < 22) continue;
      const razem = i === 22 ? ile : ile + v_zuzycie_miesieczne.findLast(z => z.rodzaj === rodzaj && z.miesiac < iso(rok, mies, 1)).zuzycie_m3;
      const cena = (rodzaj === 'woda' ? 5.1 : 7.4) + (rok === 2026 ? 0.4 : 0);
      const kwota = zaokr(razem * cena);
      const czeka = i === 22 ? { potwierdzony: false, czeka_na_bank: true, wydatek_data: '2026-12-22', termin: '2026-12-22' } : {};
      v_faktury.push(faktura(`${rodzaj}${i}`, {
        rodzaj, numer: `${rodzaj === 'woda' ? 'W' : 'K'}/${rok}/${mies}`, okres_od: iso(rok, i === 22 ? mies : mies - 1, 1), okres_do: iso(rok, mies + 1, 0), zuzycie_m3: razem,
        cena_m3: cena, koszt_okresu: kwota, ...zWydatkiem(`${rodzaj}${i}`, kwota, iso(rok, mies + 1, 14), { kontrahent: 'wodociągi', ...czeka }),
      }));
    }
  }
  odczyty.push({ id: 'wo23', licznik: 'woda', data: '2026-12-01', stan_m3: stan, uwagi: null });
  const v_koszty_miesieczne = [...v_faktury].map(f => ({ rodzaj: f.rodzaj, miesiac: `${f.wydatek_data.slice(0, 7)}-01`, koszt: f.wydatek_kwota, czekaja_na_bank: f.czeka_na_bank ? 1 : 0 }));
  if (scenariusz === 'same-wydatki') return { v_koszty_miesieczne };
  return { v_faktury: v_faktury.toReversed(), odczyty: odczyty.toReversed(), v_zuzycie_miesieczne, v_koszty_miesieczne };
}
