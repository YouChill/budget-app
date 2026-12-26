import { MONTHS_PL_SHORT, getMonthName } from '../../utils/calculations';

export const KOLORY = {
  pobor: '#6366f1', oddanie: '#d97706', ogrzewanie: '#ea580c', cwu: '#0891b2', produkcja: '#0d9488',
  sezony: ['#6366f1', '#ea580c', '#0d9488'], // od najnowszego
};

export const liczba = (n, miejsca = 0) =>
  n == null ? '—' : Number(n).toLocaleString('pl-PL', { minimumFractionDigits: miejsca, maximumFractionDigits: miejsca, useGrouping: 'always' });
// Podziałka osi: do dwóch miejsc, bez zaokrąglania 0,25 do 0,3.
export const naOsi = (n) => n.toLocaleString('pl-PL', { maximumFractionDigits: 2, useGrouping: 'always' });
export const naOsiTemperatury = (n) => `${naOsi(n)}°`;
export const kwota = (n) => (n == null ? 'brak kwoty' : `${liczba(n, 2)} zł`);
export const zl = (n) => (n == null ? '—' : `${liczba(n)} zł`);
export const kwh = (n, miejsca = 0) => (n == null ? '—' : `${liczba(n, miejsca)} kWh`);
export const zeZnakiem = (n, miejsca = 0) => (n == null ? '—' : `${n > 0 ? '+' : ''}${liczba(n, miejsca)}`);
export const miesiacRok = (data) => getMonthName(Number(data.slice(5, 7)), Number(data.slice(0, 4)));
export const miesiacKrotko = (data) => MONTHS_PL_SHORT[Number(data.slice(5, 7)) - 1];
export const dzienKrotko = (data) => `${Number(data.slice(8, 10))}.${data.slice(5, 7)}`;
export const dataPl = (data) => `${data.slice(8, 10)}.${data.slice(5, 7)}.${data.slice(0, 4)}`;
export const okresPl = (od, doDnia) => `${dataPl(od)} – ${doDnia ? dataPl(doDnia) : 'nadal'}`;
