// Data format specyficzny dla UI (notacja kropkowa pl-PL, np. "13.02.2026").
// Różni się od utils/calculations.formatDate (slashes) używanego w testach
// i kontekstach nie-UI — dlatego celowo nie konsolidujemy.
export const formatDate = (dateString) => {
  const date = new Date(dateString);
  return date.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

// Etykieta osi kwot na wykresach (#195): poniżej 1000 pełna kwota, od 1000
// w tysiącach („1,5k"), tak samo dla ujemnych. Do dwóch miejsc po przecinku,
// żeby podziałka 1250 nie wyszła jako „1,3k".
export const formatOsKwot = (kwota) => {
  const wTysiacach = Math.abs(kwota) >= 1000;
  const liczba = (wTysiacach ? kwota / 1000 : kwota).toLocaleString('pl-PL', { maximumFractionDigits: 2 });
  return wTysiacach ? `${liczba}k` : liczba;
};

// Nagłówek grupy dziennej na liście transakcji, np. "czwartek, 10 lipca"
export const formatDayHeader = (dateString) => {
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return dateString;
  return date.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
};

// Forma po liczebniku: 1 operacja, 2 operacje, 5 operacji, 12 operacji, 22 operacje.
export const odmiana = (n, jedna, kilka, wiele) => {
  if (n === 1) return jedna;
  return n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? kilka : wiele;
};
