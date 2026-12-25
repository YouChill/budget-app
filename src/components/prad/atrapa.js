// ATRAPA na etap projektowania ekranów (#170): zmyślone gospodarstwo, wyliczone
// z prostych wzorów i generatora liczb pseudolosowych. Żadna wartość nie pochodzi
// z prawdziwych odczytów, faktur ani parametrów inwestycji. Kształt wierszy jest
// taki jak w widokach z #168 i funkcjach z #169. Znika w etapie 2.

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
    const produkcja = slonce * 5.1;
    const wlasne = Math.min(produkcja * 0.3, 6);
    const brak = data >= '2024-10-12' && data <= '2024-10-15';
    dni.push({
      data, sezon_od: od, sezon: nazwaSezonu(od),
      pobor_bil_kwh: brak ? null : 9.5 + los() * 3 + ogrzewanie + cwu - wlasne,
      oddanie_bil_kwh: brak ? null : produkcja - wlasne,
      godziny_bil: brak ? 0 : 24,
      godziny_szacowane: data >= '2026-02-08' && data <= '2026-02-13' ? 24 : 0,
      ogrzewanie_kwh: ogrzewanie, cwu_kwh: cwu,
      temp_sr_c: temp, stopniodni: Math.max(0, 18 - temp), naslonecznienie_kwh_m2: slonce,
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

const miesieczne = grupuj(d => d.data.slice(0, 7)).map(([m, w]) => {
  const dniMiesiaca = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate();
  const pobor = suma(w, 'pobor_bil_kwh');
  const oddanie = suma(w, 'oddanie_bil_kwh');
  return {
    miesiac: `${m}-01`, pobor_bil_kwh: pobor, oddanie_bil_kwh: oddanie, saldo_rozliczenia_kwh: pobor - 0.8 * oddanie,
    godziny_miesiaca: dniMiesiaca * 24, godziny_szacowane: suma(w, 'godziny_szacowane'),
    kompletnosc_bil_proc: (100 * suma(w, 'godziny_bil')) / (dniMiesiaca * 24),
    ogrzewanie_kwh: suma(w, 'ogrzewanie_kwh'), cwu_kwh: suma(w, 'cwu_kwh'),
  };
});

const sezony = grupuj(d => d.sezon_od).map(([od, w]) => {
  const { pompa } = SEZONY[od];
  const chlodne = w.filter(d => d.temp_sr_c < 12).map(d => d.temp_sr_c);
  const pelny = w.length >= 365;
  return {
    sezon_od: od, sezon: nazwaSezonu(od), wskaznik_pelny_sezon: pelny,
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
  const pv = (x) => suma(x, 'oddanie_bil_kwh') / suma(x.filter(d => d.godziny_bil), 'naslonecznienie_kwh_m2');
  const hdd = (x) => suma(x, 'ogrzewanie_kwh') / suma(x, 'stopniodni');
  const cwu = (x) => suma(x, 'cwu_kwh') / x.length;
  const jest = poprz.length > 0;
  return {
    sezon_od: s.sezon_od, sezon: s.sezon, wskaznik_pelny_sezon: s.wskaznik_pelny_sezon, pv_pelny_sezon: s.wskaznik_pelny_sezon,
    ogrzewanie_kwh: s.ogrzewanie_kwh, cwu_kwh: s.cwu_kwh, udzial_cwu_proc: (100 * s.cwu_kwh) / (s.cwu_kwh + s.ogrzewanie_kwh),
    kwh_na_stopniodzien: hdd(w), kwh_na_stopniodzien_porown: jest ? hdd(w) : null, kwh_na_stopniodzien_poprz: jest ? hdd(poprz) : null,
    kwh_na_stopniodzien_zmiana_proc: jest ? zmiana(hdd(w), hdd(poprz)) : null, pompa_dni_porown: poprz.length,
    cwu_kwh_dobe: cwu(w), cwu_kwh_dobe_poprz: jest ? cwu(poprz) : null, cwu_zmiana_proc: jest ? zmiana(cwu(w), cwu(poprz)) : null,
    oddanie_na_naslonecznienie: pv(w), oddanie_na_naslonecznienie_poprz: jest ? pv(poprz) : null,
    oddanie_na_naslonecznienie_zmiana_proc: jest ? zmiana(pv(w), pv(poprz)) : null, pv_dni_porown: poprz.length,
    dni_pv_szacowane: w.filter(d => d.godziny_szacowane).length,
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

const KOSZT = 64000;
const OSZCZEDNOSCI = [2100, 3900, 6800, 7300, 7100];
const model = [];
for (let rok = 2021, skumulowana = 0; rok <= 2035; rok += 1) {
  const prognoza = rok > 2025;
  const oszczednosc = prognoza ? 7070 * 1.03 ** (rok - 2025) : OSZCZEDNOSCI[rok - 2021];
  skumulowana += oszczednosc;
  model.push({
    rok, czy_prognoza: prognoza, oszczednosc, skumulowana, pozostalo: KOSZT - skumulowana,
    rachunek: 1250 + (rok - 2021) * 90, rachunek_bez: 4300 + (rok - 2021) * 170,
  });
}
const rokZwrotu = model.find(w => w.skumulowana >= KOSZT);
const czescRoku = (rokZwrotu.oszczednosc - (rokZwrotu.skumulowana - KOSZT)) / rokZwrotu.oszczednosc;
const podsumowanie = {
  koszt_netto: KOSZT, ostatni_rok_danych: 2025, zaoszczedzone: model[4].skumulowana, pozostalo: model[4].pozostalo,
  data_zwrotu: iso(new Date(Date.UTC(rokZwrotu.rok, 0, 1 + Math.floor(czescRoku * 365)))),
  okres_zwrotu_lat: Math.round((rokZwrotu.rok - 2021 + czescRoku) * 10) / 10, oszczednosc_roczna: 7070,
  krotnosc: model.at(-1).skumulowana / KOSZT, przeplywy: [-KOSZT, ...model.map(w => w.oszczednosc)], lat_prognozy_w_historii: 1,
};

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

const taryfy = [
  { id: 1, od: '2024-01-01', do: '2024-12-31', taryfa: 'PRZYKŁAD', cena_kwh_brutto: 0.7, cena_ponad_limit_brutto: 1.1, limit_kwh: 2500 },
  { id: 2, od: '2025-01-01', do: '2025-12-31', taryfa: 'PRZYKŁAD', cena_kwh_brutto: 0.95, cena_ponad_limit_brutto: null, limit_kwh: null },
  { id: 3, od: '2026-01-01', do: null, taryfa: 'PRZYKŁAD', cena_kwh_brutto: 1, cena_ponad_limit_brutto: null, limit_kwh: null },
];

const efekt = (przed, po, zm) => ({ przed, po, zm });
const wpis = (zmiana_id, od, doDnia, kategoria, opis, { og = {}, cwu = {}, dniPo = 14, inne = 0 } = {}) => ({
  zmiana_id, od, do: doDnia, kategoria, opis, okno_dni: 14, model: og.zm == null ? null : 'kwadratowa', temp_odniesienia_c: 3,
  ogrzewanie_dni_przed: 14, ogrzewanie_dni_po: dniPo, cwu_dni_przed: 14, cwu_dni_po: dniPo,
  ogrzewanie_przed_kwh_dobe: og.przed ?? null, ogrzewanie_po_kwh_dobe: og.po ?? null, ogrzewanie_zmiana_proc: og.zm ?? null,
  cwu_przed_kwh_dobe: cwu.przed ?? null, cwu_po_kwh_dobe: cwu.po ?? null, cwu_zmiana_proc: cwu.zm ?? null, inne_zmiany_w_oknie: inne,
});
let zmiany = [
  wpis('z5', '2026-12-15', null, 'obnizenie', 'Obniżenie nocne o 1°C, 22:00–5:00', { dniPo: 3 }),
  wpis('z4', '2026-11-10', null, 'krzywa', 'Krzywa grzewcza niżej o 2°C', { og: efekt(11.4, 10.3, -9.6), cwu: efekt(3.2, 3.2, 0.5) }),
  wpis('z3', '2026-01-20', '2026-03-31', 'cwu', 'CWU raz na dobę, w południe', { og: efekt(12.1, 12, -0.8), cwu: efekt(3.9, 3.3, -15.4), inne: 1 }),
  wpis('z2', '2026-01-12', null, 'krzywa', 'Krzywa grzewcza bardziej płaska', { og: efekt(12.9, 12.1, -6.2), cwu: efekt(3.8, 3.9, 1.1), inne: 1 }),
  wpis('z1', '2024-11-05', '2024-12-01', 'inne', 'Pompa obiegowa na stałej prędkości', { og: efekt(9.8, 10.2, 4.1), cwu: efekt(3.9, 3.9, 0) }),
];

export const odczyty = {
  model: () => model,
  podsumowanie: () => podsumowanie,
  miesieczne: () => miesieczne,
  dzienne: (od, doDnia) => dni.filter(d => d.data >= od && d.data <= doDnia),
  sezony: () => sezony,
  profil: () => profil,
  wydajnosc: () => wydajnosc,
  faktury: () => faktury,
  taryfy: () => taryfy,
  zmiany: () => zmiany,
  // Pogoda celowo nieświeża — pokazuje ostrzeżenie w „Stanie danych".
  stanDanych: () => [
    { zrodlo: 'eLicznik', do: OSTATNI_ODCZYT },
    { zrodlo: 'Aquarea', do: '2026-12-17' },
    { zrodlo: 'Pogoda', do: '2026-12-01' },
  ],
  dodajZmiane: ({ od, kategoria, opis }) => {
    zmiany = [wpis(`n${zmiany.length + 1}`, od, null, kategoria, opis, { dniPo: 0 }), ...zmiany].sort((a, b) => b.od.localeCompare(a.od));
  },
};
