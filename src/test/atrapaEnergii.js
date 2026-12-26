// Zmyślone gospodarstwo do testów i zrzutów ekranu modułu Prąd (#170), wyliczone
// z prostych wzorów i generatora liczb pseudolosowych. Żadna wartość nie pochodzi
// z prawdziwych odczytów, faktur ani parametrów inwestycji. Kształt wierszy jest
// taki jak w widokach z #168 i funkcjach z #169. Nie importować w kodzie aplikacji.

export const DZIS = '2026-12-20';
const OSTATNI_ODCZYT = '2026-12-18';
const PIERWSZY_DZIEN = '2022-07-01';

const losuj = (ziarno) => () => {
  ziarno = (ziarno + 0x6d2b79f5) | 0;
  let t = Math.imul(ziarno ^ (ziarno >>> 15), 1 | ziarno);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const los = losuj(170);
const iso = (d) => d.toISOString().slice(0, 10);
const suma = (w, pole) => w.reduce((s, x) => s + (x[pole] ?? 0), 0);
const sezonOd = (data) => `${Number(data.slice(0, 4)) - (data.slice(5, 7) < '07' ? 1 : 0)}-07-01`;
const nazwaSezonu = (od) => `${od.slice(0, 4)}/${String(Number(od.slice(2, 4)) + 1).padStart(2, '0')}`;

// Mnożnik zużycia pompy, przesunięcie temperatury i najniższa średnia dobowa sezonu.
const SEZONY = {
  '2022-07-01': { pompa: 1.16, cwu: 4.4, temp: 0, min: -9 },
  '2023-07-01': { pompa: 1.1, cwu: 4.2, temp: 0.4, min: -8 },
  '2024-07-01': { pompa: 1.04, cwu: 3.9, temp: 2, min: -3.4 },
  '2025-07-01': { pompa: 0.95, cwu: 3.5, temp: -0.6, min: -10 },
  '2026-07-01': { pompa: 0.88, cwu: 3.2, temp: 0, min: -4.1 },
};
const KRZYWA = { a: 0.022, b: -1.2, c: 14 };
const ogrzewaniePrzy = (t, mnoznik) => (KRZYWA.a * t * t + KRZYWA.b * t + KRZYWA.c) * mnoznik;

// Rozbudowa w środku sezonu 2022/23: moc rośnie, wydajność z 1 kWp nie.
const URUCHOMIENIE = '2021-05-15';
const MOCE = [{ od: URUCHOMIENIE, moc_kw: 4 }, { od: '2022-10-12', moc_kw: 6 }];
const moc = (data) => MOCE.findLast(m => m.od <= data).moc_kw;
const WYDAJNOSC_PV = 0.85; // kWh z 1 kWp na kWh/m²

function zbudujDni() {
  const dni = [];
  let odchylka = 0;
  for (let d = new Date(`${PIERWSZY_DZIEN}T00:00:00Z`); iso(d) <= OSTATNI_ODCZYT; d.setUTCDate(d.getUTCDate() + 1)) {
    const data = iso(d);
    const od = sezonOd(data);
    const s = SEZONY[od];
    const doy = (d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5;
    odchylka = odchylka * 0.75 + (los() - 0.5) * 7;
    const temp = Math.max(s.min, 9 + s.temp - 10.5 * Math.cos((2 * Math.PI * (doy - 20)) / 365) + odchylka);
    const slonce = (2.9 - 2.4 * Math.cos((2 * Math.PI * (doy + 10)) / 365)) * (0.45 + los() * 0.9);
    const ogrzewanie = temp < 13 ? Math.max(0, ogrzewaniePrzy(temp, s.pompa) + (los() - 0.5) * 3.2) : 0;
    const cwu = s.cwu + (los() - 0.5) * 1.6;
    const produkcja = slonce * WYDAJNOSC_PV * moc(data);
    const wlasne = Math.min(produkcja * 0.3, 6);
    const brak = data >= '2024-10-12' && data <= '2024-10-15';
    dni.push({
      data, sezon_od: od, sezon: nazwaSezonu(od),
      pobor_bil_kwh: brak ? null : 9.5 + los() * 3 + ogrzewanie + cwu - wlasne,
      oddanie_bil_kwh: brak ? null : produkcja - wlasne,
      oddanie_kwh: brak ? null : produkcja - wlasne, godziny_brak_odczytu: brak ? 24 : 0,
      godziny_bil: brak ? 0 : 24,
      godziny_szacowane: data >= '2026-02-08' && data <= '2026-02-13' ? 24 : 0,
      ogrzewanie_kwh: ogrzewanie, cwu_kwh: cwu, produkcja_kwh: produkcja,
      temp_sr_c: temp, temp_pompy_c: temp, stopniodni: Math.max(0, 18 - temp), naslonecznienie_kwh_m2: slonce,
    });
  }
  return dni;
}
const dni = zbudujDni();

const grupuj = (klucz) => {
  const mapa = new Map();
  dni.forEach(d => { const k = klucz(d); mapa.set(k, [...(mapa.get(k) ?? []), d]); });
  return [...mapa];
};

// Produkcja wpisana do końca 2023 r., później tylko oddanie z licznika.
const produkcjaMiesiaca = (m, w, oddanie) => {
  const slonce = suma(w, 'naslonecznienie_kwh_m2');
  if (m > '2023-12') return { naslonecznienie_kwh_m2: slonce, produkcja_kwh: null, uzysk_kwh_kwp: null, produkcja_na_naslonecznienie: null, autokonsumpcja_kwh: null };
  const produkcja = suma(w, 'produkcja_kwh');
  return {
    naslonecznienie_kwh_m2: slonce, produkcja_kwh: produkcja, uzysk_kwh_kwp: produkcja / moc(`${m}-01`),
    produkcja_na_naslonecznienie: produkcja / slonce, autokonsumpcja_kwh: produkcja - oddanie,
  };
};
const miesieczne = grupuj(d => d.data.slice(0, 7)).map(([m, w]) => {
  const dniMiesiaca = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate();
  const pobor = suma(w, 'pobor_bil_kwh');
  const oddanie = suma(w, 'oddanie_bil_kwh');
  return {
    miesiac: `${m}-01`, zrodlo: 'licznik_godzinowy', pobor_kwh: pobor * 1.02, oddanie_kwh: oddanie * 1.02, pobor_bil_kwh: pobor, oddanie_bil_kwh: oddanie, saldo_rozliczenia_kwh: pobor - 0.8 * oddanie,
    godziny_miesiaca: dniMiesiaca * 24, godziny_szacowane: suma(w, 'godziny_szacowane'),
    kompletnosc_bil_proc: (100 * suma(w, 'godziny_bil')) / (dniMiesiaca * 24),
    ogrzewanie_kwh: suma(w, 'ogrzewanie_kwh'), cwu_kwh: suma(w, 'cwu_kwh'),
    ...produkcjaMiesiaca(m, w, oddanie),
    dni_miesiaca: dniMiesiaca, dni_ogrzewanie: w.length, dni_cwu: w.length,
  };
});
// Sprzed licznika godzinowego: odczyty miesięczne od 2019-07. Przed uruchomieniem
// PV produkcja to 0, a miesiąc uruchomienia jest niepełny. Luty 2022: sama pogoda.
const SLONCE_MIESIACA = [20, 40, 80, 120, 155, 165, 160, 140, 95, 55, 25, 15];
const dawne = [];
for (let i = 0; i < 33; i += 1) {
  const d = new Date(Date.UTC(2019, 6 + i, 1));
  const miesiac = iso(d);
  const slonce = SLONCE_MIESIACA[d.getUTCMonth()];
  const produkcja = miesiac < '2021-05-01' ? 0 : slonce * WYDAJNOSC_PV * 4 * (miesiac === '2021-05-01' ? 0.5 : 1);
  dawne.push(miesiac === '2022-02-01'
    ? { miesiac, zrodlo: null, pobor_kwh: null, oddanie_kwh: null, saldo_rozliczenia_kwh: null, naslonecznienie_kwh_m2: slonce }
    : {
      miesiac, zrodlo: 'odczyty_miesieczne', pobor_kwh: 500, oddanie_kwh: produkcja * 0.75, saldo_rozliczenia_kwh: 500 - 0.6 * produkcja,
      naslonecznienie_kwh_m2: slonce, produkcja_kwh: produkcja, autokonsumpcja_kwh: produkcja * 0.25,
      uzysk_kwh_kwp: miesiac < '2021-05-01' ? null : produkcja / 4, produkcja_na_naslonecznienie: produkcja / slonce,
    });
}
miesieczne.unshift(...dawne);

const sezony = grupuj(d => d.sezon_od).map(([od, w]) => {
  const { pompa } = SEZONY[od];
  const chlodne = w.filter(d => d.temp_sr_c < 12).map(d => d.temp_sr_c);
  const pelny = w.length >= 365;
  return {
    sezon_od: od, sezon: nazwaSezonu(od), wskaznik_pelny_sezon: pelny, pompa_pelny_sezon: pelny,
    ogrzewanie_kwh: suma(w, 'ogrzewanie_kwh'), cwu_kwh: suma(w, 'cwu_kwh'), cwu_kwh_dobe: suma(w, 'cwu_kwh') / w.length,
    kwh_na_stopniodzien: suma(w, 'ogrzewanie_kwh') / suma(w, 'stopniodni'),
    regresja_dni: chlodne.length, regresja_temp_min_c: Math.min(...chlodne), regresja_temp_max_c: Math.max(...chlodne),
    kwadratowa_a: KRZYWA.a * pompa, kwadratowa_b: KRZYWA.b * pompa, kwadratowa_c: KRZYWA.c * pompa,
    kwadratowa_kwh_przy_0c: ogrzewaniePrzy(0, pompa), kwadratowa_kwh_przy_minus_5c: ogrzewaniePrzy(-5, pompa),
  };
});

const zmiana = (teraz, przed) => (100 * (teraz - przed)) / przed;
const wydajnosc = sezony.map((s, i) => {
  const w = dni.filter(d => d.sezon_od === s.sezon_od);
  const daty = new Set(w.map(d => d.data.slice(5)));
  const poprz = i ? dni.filter(d => d.sezon_od === sezony[i - 1].sezon_od && daty.has(d.data.slice(5))) : [];
  const hdd = (x) => suma(x, 'ogrzewanie_kwh') / suma(x, 'stopniodni');
  const cwu = (x) => suma(x, 'cwu_kwh') / x.length;
  const jest = poprz.length > 0;
  return {
    sezon_od: s.sezon_od, sezon: s.sezon, wskaznik_pelny_sezon: s.wskaznik_pelny_sezon,
    kompletnosc_pompy_proc: (100 * w.length) / 365,
    ogrzewanie_kwh: s.ogrzewanie_kwh, cwu_kwh: s.cwu_kwh, cwu_dni_porown: poprz.length, udzial_cwu_proc: (100 * s.cwu_kwh) / (s.cwu_kwh + s.ogrzewanie_kwh),
    kwh_na_stopniodzien: hdd(w), kwh_na_stopniodzien_porown: jest ? hdd(w) : null, kwh_na_stopniodzien_poprz: jest ? hdd(poprz) : null,
    kwh_na_stopniodzien_zmiana_proc: jest ? zmiana(hdd(w), hdd(poprz)) : null, pompa_dni_porown: poprz.length,
    cwu_kwh_dobe: cwu(w), cwu_kwh_dobe_poprz: jest ? cwu(poprz) : null, cwu_zmiana_proc: jest ? zmiana(cwu(w), cwu(poprz)) : null,
  };
});

const profil = sezony.flatMap((s, i) => Array.from({ length: 24 }, (_, godzina) => {
  const noc = godzina < 5 || godzina > 21;
  const szczyt = Math.exp(-((godzina - 7) ** 2) / 5) * 0.5 + Math.exp(-((godzina - 18) ** 2) / 8) * 0.6;
  const poludnie = Math.exp(-((godzina - 12) ** 2) / 9) * 0.45;
  return {
    sezon_od: s.sezon_od, sezon: s.sezon, godzina,
    pobor_bil_sr_grzewcze_kwh: 1.15 - i * 0.06 + szczyt - poludnie - (noc ? 0.1 + i * 0.07 : 0),
  };
}));

/** Model i podsumowanie jak z RPC (#169) dla podanego kosztu. */
export function modelZwrotu({ koszt = 64000, ostatniRok = 2025, oszczednosci = [2100, 3900, 6800, 7300, 7100, 7280] } = {}) {
  const model = [];
  for (let rok = 2021, skumulowana = 0; rok <= 2035; rok += 1) {
    const oszczednosc = oszczednosci[rok - 2021] ?? 7280 * 1.03 ** (rok - 2026);
    skumulowana += oszczednosc;
    model.push({
      rok, czy_prognoza: rok > ostatniRok, oszczednosc, skumulowana, pozostalo: koszt - skumulowana, rachunek: 1250 + (rok - 2021) * 90,
    });
  }
  const zwrot = model.find(w => w.skumulowana >= koszt);
  const czesc = zwrot && (zwrot.oszczednosc - (zwrot.skumulowana - koszt)) / zwrot.oszczednosc;
  const ostatni = model.find(w => w.rok === ostatniRok);
  const srednia = model.filter(w => w.rok <= ostatniRok).slice(-3);
  return {
    model,
    podsumowanie: {
      koszt_netto: koszt, ostatni_rok_danych: ostatniRok, zaoszczedzone: ostatni.skumulowana, pozostalo: ostatni.pozostalo,
      data_zwrotu: zwrot ? iso(new Date(Date.UTC(zwrot.rok, 0, 1 + Math.round(czesc * 365)))) : null,
      okres_zwrotu_lat: zwrot ? zwrot.rok - 2021 + czesc : null, oszczednosc_roczna: suma(srednia, 'oszczednosc') / srednia.length,
      krotnosc: model.at(-1).skumulowana / koszt, przeplywy: [-koszt, ...model.map(w => w.oszczednosc)], lat_prognozy_w_historii: 0,
    },
  };
}

const faktura = (id, typ, okres_od, okres_do, kwota_brutto, uwagi = null) =>
  ({ id, numer: `PRZYKŁAD/${id}`, typ, okres_od, okres_do, data_wystawienia: okres_do, kwota_brutto, uwagi });
const faktury = [
  faktura(1, 'rozliczeniowa', '2024-01-01', '2024-06-30', 940),
  faktura(2, 'rozliczeniowa', '2024-07-01', '2024-12-31', 610),
  faktura(3, 'rozliczeniowa', '2025-01-01', '2025-06-30', 1080),
  faktura(4, 'korekta', '2025-01-01', '2025-06-30', -120, 'Korekta faktury PRZYKŁAD/3'),
  faktura(5, 'nota', '2025-01-01', '2025-06-30', 15),
  faktura(6, 'rozliczeniowa', '2025-07-01', '2025-12-31', 700),
  faktura(7, 'rozliczeniowa', '2026-01-01', '2026-06-30', 1010),
  faktura(8, 'rozliczeniowa', '2026-07-01', '2026-07-31', 45),
  faktura(9, 'rozliczeniowa', '2026-08-01', '2026-08-31', 45),
  faktura(10, 'rozliczeniowa', '2026-09-01', '2026-09-30', 60),
  faktura(11, 'rozliczeniowa', '2026-10-01', '2026-10-31', 95),
];

// Od najnowszej, jak w zapytaniu.
const taryfy = [
  { id: 1, od: '2024-01-01', do: '2024-12-31', taryfa: 'PRZYKŁAD', cena_kwh_brutto: 0.7, cena_ponad_limit_brutto: 1.1, limit_kwh: 2500 },
  { id: 2, od: '2025-01-01', do: '2025-12-31', taryfa: 'PRZYKŁAD', cena_kwh_brutto: 0.95, cena_ponad_limit_brutto: null, limit_kwh: null },
  { id: 3, od: '2026-01-01', do: null, taryfa: 'PRZYKŁAD', cena_kwh_brutto: 1, cena_ponad_limit_brutto: null, limit_kwh: null },
].reverse();

const wpis = (id, od, doDnia, kategoria, opis, { og = [], cwu = [], dniPo = 14, inne = 0, wynik = null, parametry = null } = {}) => ({
  wpis: { id, od, do: doDnia, kategoria, opis, wynik, parametry },
  efekt: {
    zmiana_id: id, okno_dni: 14, model: og.length ? 'kwadratowa' : null, temp_odniesienia_c: 3,
    ogrzewanie_dni_przed: 14, ogrzewanie_dni_po: dniPo, cwu_dni_przed: 14, cwu_dni_po: dniPo,
    ogrzewanie_przed_kwh_dobe: og[0] ?? null, ogrzewanie_po_kwh_dobe: og[1] ?? null, ogrzewanie_zmiana_proc: og[2] ?? null,
    cwu_przed_kwh_dobe: cwu[0] ?? null, cwu_po_kwh_dobe: cwu[1] ?? null, cwu_zmiana_proc: cwu[2] ?? null, inne_zmiany_w_oknie: inne,
  },
});
// Od najnowszej, jak w zapytaniu. Pierwsza zaczyna się o północy w Warszawie.
const zmiany = [
  wpis('z5', '2026-12-14T23:00:00+00:00', null, 'obnizenie', 'Obniżenie nocne o 1°C, 22:00–5:00', { dniPo: 3, parametry: { obnizenie_k: 1, godziny: '22-5' } }),
  wpis('z4', '2026-11-10T17:30:00+00:00', null, 'krzywa', 'Krzywa grzewcza niżej o 2°C', { og: [11.4, 10.3, -9.6], cwu: [3.2, 3.2, 0.5], wynik: 'W domu bez różnicy.' }),
  wpis('z3', '2026-01-20T11:00:00+00:00', '2026-03-31T10:00:00+00:00', 'cwu', 'CWU raz na dobę, w południe', { og: [12.1, 12, -0.8], cwu: [3.9, 3.3, -15.4], inne: 1 }),
  wpis('z2', '2026-01-12T11:00:00+00:00', null, 'krzywa', 'Krzywa grzewcza bardziej płaska', { og: [12.9, 12.1, -6.2], cwu: [3.8, 3.9, 1.1], inne: 1 }),
];

/**
 * Wiersze bazy: tabela, widok albo RPC → odpowiedź (najnowsze dane pierwsze tam,
 * gdzie aplikacja czyta tylko ostatni wiersz).
 *   'dane'     – przed zwrotem, pogoda celowo nieświeża (ostrzeżenie)
 *   'po-zwrocie' – data zwrotu już minęła, rok zwrotu jeszcze jest prognozą
 *   'pusto'    – nowe gospodarstwo
 */
export function odpowiedziBazy(scenariusz = 'dane') {
  if (scenariusz === 'pusto') return {};
  const { model, podsumowanie } = modelZwrotu(scenariusz === 'po-zwrocie' ? { koszt: 31000 } : {});
  return {
    model_zwrotu: model,
    model_zwrotu_podsumowanie: [podsumowanie],
    v_miesieczne: miesieczne,
    v_dzienne: dni,
    v_wydajnosc: wydajnosc,
    inwestycja: [{ data_uruchomienia: URUCHOMIENIE }],
    instalacja: MOCE.map(m => ({ ...m, typ: 'pv' })),
    faktury,
    v_sezony: sezony,
    v_profil_godzinowy: profil,
    taryfy,
    zmiany_ustawien: zmiany.map(z => z.wpis),
    v_zmiany_efekt: zmiany.map(z => z.efekt),
    licznik_godzinowy: [{ od: `${OSTATNI_ODCZYT}T22:00:00+00:00` }],
    pompa_dzienna: [{ data: '2026-12-17' }],
    pogoda_dzienna: [{ data: '2026-12-01' }],
  };
}
