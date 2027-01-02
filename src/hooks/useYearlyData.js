import { useCallback, useEffect, useMemo, useState } from 'react';
import * as api from '../services/api';
import { poUniewaznieniu, wczytaj } from '../lib/pamiecRoku';
import { biezacyUzytkownik } from '../lib/wlasciciel';
import { logger } from '../utils/logger';
import { liczone, pobranaOd } from '../lib/niewyslane';
import { useDaneOkresu } from './useDaneOkresu';
import { useZNiewyslanymi } from './useZNiewyslanymi';
import {
  MONTHS_PL_SHORT,
  aggregateByMonth,
  aggregateByCategory,
  aggregateByPerson,
  calculateYoY,
} from '../utils/calculations';

const BRAK = [];
const BEZ_ZMIAN = { operacje: BRAK, wyslane: BRAK };

// Rok razem z niewysłanymi zmianami (#243): w sumach jak w Miesiącu.
function useRok(dane, zmiany, year) {
  const { lista } = useZNiewyslanymi(dane, zmiany, { year });
  return useMemo(() => (lista ? liczone(lista) : BRAK), [lista]);
}
// Import albo zatwierdzenie kolejki to wiele zmian naraz — jedno odświeżenie.
const ZWLOKA_ODSWIEZENIA_MS = 300;

const onError = (err) => logger.warn('useYearlyData', 'Nie udało się pobrać danych rocznych', err);
// Rok z pamięci mógł powstać przed każdą z wysłanych zmian.
const zapamietany = (rok) => () => pobranaOd(wczytaj(biezacyUzytkownik(), rok), 0);
const pobierzRok = (rok) => async () => {
  const od = performance.now();
  return pobranaOd(await api.getTransakcjeForYear(rok), od);
};
const wczytywane = ({ dane, isLoading }) => dane === undefined && isLoading;

// Single hook that owns all data-fetching + derived computations for the
// yearly summary view. Returning everything as a flat object keeps the
// rendering component focused on layout and keeps recharts/jsx separate
// from data logic.
export function useYearlyData(year, zmiany = BEZ_ZMIAN) {
  const [wybor, setWybor] = useState(null); // { dla: rok bazowy, rok: porównywany }
  // Zmiana roku bazowego kasuje wybór roku do porównania.
  if (wybor && wybor.dla !== year) setWybor(null);
  const compareYear = wybor?.dla === year ? wybor.rok : null;
  const setCompareYear = useCallback((rok) => setWybor({ dla: year, rok }), [year]);

  // Każdy rok osobno: błąd jednego nie zabiera pozostałych (#219). Zapamiętany
  // pokazuje się od razu, a serwer i tak jest pytany: gdy aplikacja była
  // zamknięta, nikt nie unieważnił pamięci (#245).
  const bazowy = useDaneOkresu({
    klucz: year, pobierz: pobierzRok(year), zPamieci: zapamietany(year), onError,
  });
  const poprzedni = useDaneOkresu({
    klucz: year - 1, pobierz: pobierzRok(year - 1), zPamieci: zapamietany(year - 1), onError,
  });
  // Porównanie z rokiem poprzednim korzysta z tego, co już pobrano (#238).
  const zPoprzednim = compareYear === year - 1;
  const inny = useDaneOkresu({
    klucz: compareYear,
    pobierz: pobierzRok(compareYear),
    zPamieci: zapamietany(compareYear),
    onError,
    enabled: compareYear !== null && !zPoprzednim,
  });
  const porownywany = zPoprzednim ? poprzedni : inny;
  const lata = useDaneOkresu({ klucz: 'lata', pobierz: () => api.getAvailableYears(), onError });

  // Na poprzedni rok widok czeka tylko przy pierwszym pobraniu: ponowienie po
  // błędzie nie może zasłonić wczytanego roku. Lista lat dochodzi sama — czekanie
  // na nią zasłaniałoby rok z pamięci. Rok z pamięci nie czeka na nic.
  const isLoading = wczytywane(bazowy) || (!bazowy.bylZPamieci && wczytywane(poprzedni) && !poprzedni.blad);
  const isLoadingCompare = compareYear !== null && wczytywane(porownywany);
  const yearData = useRok(bazowy.dane, zmiany, year);
  const prevYearData = useRok(poprzedni.dane, zmiany, year - 1);
  const compareData = useRok(compareYear === null ? undefined : porownywany.dane, zmiany, compareYear);
  const availableYears = useMemo(() => lata.dane ?? [year], [lata.dane, year]);

  const odswiezBazowy = bazowy.refresh;
  const odswiezPoprzedni = poprzedni.refresh;
  const odswiezInny = inny.refresh;
  const odswiezLata = lata.refresh;
  const odswiez = useCallback(() => {
    odswiezBazowy();
    odswiezPoprzedni();
    odswiezLata();
    if (compareYear !== null && !zPoprzednim) odswiezInny();
  }, [odswiezBazowy, odswiezPoprzedni, odswiezLata, odswiezInny, compareYear, zPoprzednim]);

  // Zapis, zmiana z innego urządzenia, powrót sieci (#220).
  useEffect(() => {
    let zegar;
    const wypisz = poUniewaznieniu(() => {
      clearTimeout(zegar);
      zegar = setTimeout(odswiez, ZWLOKA_ODSWIEZENIA_MS);
    });
    return () => {
      wypisz();
      clearTimeout(zegar);
    };
  }, [odswiez]);

  // Derived — base year
  const monthlyData = useMemo(() => aggregateByMonth(yearData), [yearData]);
  const totalIncome = useMemo(() => monthlyData.reduce((s, m) => s + m.przychody, 0), [monthlyData]);
  const totalExpenses = useMemo(() => monthlyData.reduce((s, m) => s + m.wydatki, 0), [monthlyData]);
  const totalBalance = totalIncome - totalExpenses;
  const avgMonthlyExpense = totalExpenses / 12;

  const cumulativeSavings = useMemo(() => {
    const result = [];
    let cum = 0;
    for (const m of monthlyData) {
      cum += m.przychody - m.wydatki;
      result.push({ month: m.month, savings: Math.round(cum * 100) / 100 });
    }
    return result;
  }, [monthlyData]);

  const categoryData = useMemo(() => aggregateByCategory(yearData, 'Wydatek'), [yearData]);
  const personData = useMemo(() => aggregateByPerson(yearData), [yearData]);
  const personPieData = useMemo(
    () => personData.map(p => ({ name: p.name, value: p.wydatki })).filter(p => p.value > 0),
    [personData]
  );
  const maxCategoryValue = categoryData.length > 0 ? categoryData[0].value : 1;

  // Derived — previous year (for YoY)
  const prevMonthlyData = useMemo(() => aggregateByMonth(prevYearData), [prevYearData]);
  const prevTotalIncome = useMemo(() => prevMonthlyData.reduce((s, m) => s + m.przychody, 0), [prevMonthlyData]);
  const prevTotalExpenses = useMemo(() => prevMonthlyData.reduce((s, m) => s + m.wydatki, 0), [prevMonthlyData]);
  const prevTotalBalance = prevTotalIncome - prevTotalExpenses;
  const yoyIncome = useMemo(() => calculateYoY(totalIncome, prevTotalIncome), [totalIncome, prevTotalIncome]);
  const yoyExpenses = useMemo(() => calculateYoY(totalExpenses, prevTotalExpenses), [totalExpenses, prevTotalExpenses]);
  const yoyBalance = useMemo(() => calculateYoY(totalBalance, prevTotalBalance), [totalBalance, prevTotalBalance]);

  // Derived — compare year
  const compareMonthlyData = useMemo(() => aggregateByMonth(compareData), [compareData]);
  const compareCategoryData = useMemo(() => aggregateByCategory(compareData, 'Wydatek'), [compareData]);
  const compareTotalIncome = useMemo(() => compareMonthlyData.reduce((s, m) => s + m.przychody, 0), [compareMonthlyData]);
  const compareTotalExpenses = useMemo(() => compareMonthlyData.reduce((s, m) => s + m.wydatki, 0), [compareMonthlyData]);

  const compareChartData = useMemo(() => {
    if (!compareYear) return [];
    return MONTHS_PL_SHORT.map((m, i) => ({
      month: m,
      [`Wydatki ${year}`]: monthlyData[i].wydatki,
      [`Wydatki ${compareYear}`]: compareMonthlyData[i].wydatki,
      [`Przychody ${year}`]: monthlyData[i].przychody,
      [`Przychody ${compareYear}`]: compareMonthlyData[i].przychody,
    }));
  }, [compareYear, year, monthlyData, compareMonthlyData]);

  const categoryCompareTable = useMemo(() => {
    if (!compareYear) return [];
    const map = new Map();
    categoryData.forEach(c => map.set(c.name, { base: c.value, compare: 0 }));
    compareCategoryData.forEach(c => {
      if (map.has(c.name)) map.get(c.name).compare = c.value;
      else map.set(c.name, { base: 0, compare: c.value });
    });
    return Array.from(map.entries())
      .map(([name, { base, compare }]) => ({ name, base, compare, change: base - compare }))
      .sort((a, b) => b.base - a.base);
  }, [compareYear, categoryData, compareCategoryData]);

  return {
    // raw state
    yearData,
    prevYearData,
    availableYears,
    compareYear,
    setCompareYear,
    isLoading,
    isLoadingCompare,

    // błędy: `wczytany*` = są dane tego roku (przy błędzie mogą być nieaktualne)
    blad: bazowy.blad,
    przyczyna: bazowy.przyczyna,
    wczytany: bazowy.dane !== undefined,
    bladPoprzedniego: poprzedni.blad,
    wczytanyPoprzedni: poprzedni.dane !== undefined,
    bladPorownania: compareYear !== null && porownywany.blad,
    wczytanePorownanie: compareYear !== null && porownywany.dane !== undefined,
    bladLat: lata.blad,
    wczytaneLata: lata.dane !== undefined,
    odswiez,

    // base year totals + aggregations
    monthlyData,
    totalIncome,
    totalExpenses,
    totalBalance,
    avgMonthlyExpense,
    cumulativeSavings,
    categoryData,
    personData,
    personPieData,
    maxCategoryValue,

    // YoY
    yoyIncome,
    yoyExpenses,
    yoyBalance,

    // compare
    compareMonthlyData,
    compareCategoryData,
    compareTotalIncome,
    compareTotalExpenses,
    compareChartData,
    categoryCompareTable,
  };
}
