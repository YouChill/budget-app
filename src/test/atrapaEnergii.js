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
      ogrzewanie_kwh: ogrzewanie, cwu_kwh: cwu, produkcja_kwh: produkcja,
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
    miesiac: `${m}-01`, zrodlo: 'licznik_godzinowy', pobor_kwh: pobor * 1.02, oddanie_kwh: oddanie * 1.02, pobor_bil_kwh: pobor, oddanie_bil_kwh: oddanie, saldo_rozliczenia_kwh: pobor - 0.8 * oddanie,
    godziny_miesiaca: dniMiesiaca * 24, godziny_szacowane: suma(w, 'godziny_szacowane'),
    kompletnosc_bil_proc: (100 * suma(w, 'godziny_bil')) / (dniMiesiaca * 24),
    ogrzewanie_kwh: suma(w, 'ogrzewanie_kwh'), cwu_kwh: suma(w, 'cwu_kwh'),
    dni_miesiaca: dniMiesiaca, dni_ogrzewanie: w.length, dni_cwu: w.length,
  };
});
// Miesiąc sprzed licznika godzinowego i miesiąc z samą pogodą, jak w v_miesieczne.
miesieczne.unshift(
  { miesiac: '2022-02-01', zrodlo: null, pobor_kwh: null, oddanie_kwh: null, pobor_bil_kwh: null, oddanie_bil_kwh: null, saldo_rozliczenia_kwh: null, kompletnosc_bil_proc: null, godziny_szacowane: null },
  { miesiac: '2022-03-01', zrodlo: 'odczyty_miesieczne', pobor_kwh: 500, oddanie_kwh: 300, pobor_bil_kwh: null, oddanie_bil_kwh: null, saldo_rozliczenia_kwh: 260, kompletnosc_bil_proc: null, godziny_szacowane: null },
);

const sezony = grupuj(d => d.sezon_od).map(([od, w]) => {
  const pelny = w.length >= 365;
  return {
    sezon_od: od, sezon: nazwaSezonu(od), wskaznik_pelny_sezon: pelny,
    ogrzewanie_kwh: suma(w, 'ogrzewanie_kwh'), cwu_kwh: suma(w, 'cwu_kwh'), cwu_kwh_dobe: suma(w, 'cwu_kwh') / w.length,
    kwh_na_stopniodzien: suma(w, 'ogrzewanie_kwh') / suma(w, 'stopniodni'),
  };
});

const zmiana = (teraz, przed) => (100 * (teraz - przed)) / przed;
const MOC_KWP = 6;
const produkcjaSezonu = (w, miesiace) => {
  if (!miesiace) return { produkcja_kwh: null, miesiace_z_produkcja: 0, miesiace_z_autokonsumpcja: 0, uzysk_kwh_kwp: null, autokonsumpcja_proc: null, produkcja_na_naslonecznienie: null };
  const x = w.slice(0, Math.round((w.length * miesiace) / 12));
  const produkcja = suma(x, 'produkcja_kwh');
  return {
    produkcja_kwh: produkcja, miesiace_z_produkcja: miesiace, miesiace_z_autokonsumpcja: miesiace, uzysk_kwh_kwp: produkcja / MOC_KWP,
    autokonsumpcja_proc: (100 * (produkcja - suma(x, 'oddanie_bil_kwh'))) / produkcja,
    produkcja_na_naslonecznienie: produkcja / suma(x, 'naslonecznienie_kwh_m2'),
  };
};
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
    // Produkcja wpisana: pełny sezon 2022/23, połowa 2023/24, dalej wcale.
    ...produkcjaSezonu(w, i === 0 ? 12 : i === 1 ? 6 : 0),
    ogrzewanie_kwh: s.ogrzewanie_kwh, cwu_kwh: s.cwu_kwh, cwu_dni_porown: poprz.length, udzial_cwu_proc: (100 * s.cwu_kwh) / (s.cwu_kwh + s.ogrzewanie_kwh),
    kwh_na_stopniodzien: hdd(w), kwh_na_stopniodzien_porown: jest ? hdd(w) : null, kwh_na_stopniodzien_poprz: jest ? hdd(poprz) : null,
    kwh_na_stopniodzien_zmiana_proc: jest ? zmiana(hdd(w), hdd(poprz)) : null, pompa_dni_porown: poprz.length,
    cwu_kwh_dobe: cwu(w), cwu_kwh_dobe_poprz: jest ? cwu(poprz) : null, cwu_zmiana_proc: jest ? zmiana(cwu(w), cwu(poprz)) : null,
    oddanie_na_naslonecznienie: pv(w), oddanie_na_naslonecznienie_poprz: jest ? pv(poprz) : null,
    oddanie_na_naslonecznienie_zmiana_proc: jest ? zmiana(pv(w), pv(poprz)) : null, pv_dni_porown: poprz.length,
    dni_pv_szacowane: w.filter(d => d.godziny_szacowane).length,
  };
});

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
    v_wydajnosc: wydajnosc,
    faktury,
    licznik_godzinowy: [{ od: `${OSTATNI_ODCZYT}T22:00:00+00:00` }],
    pompa_dzienna: [{ data: '2026-12-17' }],
    pogoda_dzienna: [{ data: '2026-12-01' }],
  };
}
