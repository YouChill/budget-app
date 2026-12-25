import { DZIS, odczyty } from '../components/prad/atrapa';

// Dane modułu Prąd. ETAP 1 (#170): atrapa bez połączenia z bazą. W etapie 2
// wnętrze tych funkcji zastąpią zapytania do db.energia; nazwy i kształt zostają.
// `?atrapa=blad` w adresie pokazuje stan po nieudanym pobraniu.
const pobierz = (nazwa) => async (...argumenty) => {
  if (new URLSearchParams(window.location.search).get('atrapa') === 'blad') throw new Error('atrapa: błąd pobrania');
  return odczyty[nazwa](...argumenty);
};

export const dzis = () => DZIS;
export const getModelZwrotu = pobierz('model');
export const getPodsumowanieZwrotu = pobierz('podsumowanie');
export const getMiesieczne = pobierz('miesieczne');
export const getDzienne = pobierz('dzienne');
export const getSezony = pobierz('sezony');
export const getProfilDoby = pobierz('profil');
export const getWydajnosc = pobierz('wydajnosc');
export const getFaktury = pobierz('faktury');
export const getTaryfy = pobierz('taryfy');
export const getZmiany = pobierz('zmiany');
export const getStanDanych = pobierz('stanDanych');
export const dodajZmiane = pobierz('dodajZmiane');
