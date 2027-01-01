import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider } from 'react-router/dom';

// Pulpit (#285) w całej aplikacji: te same dane co Miesiąc, każdy kafelek z własnym błędem.
const user = vi.hoisted(() => ({ id: 'u1', email: 'a@test' }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user, isAuthenticated: true, isLoading: false, isRecoveringPassword: false, logout: vi.fn() }),
}));
vi.mock('../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), realtime: { setAuth: async () => {} } } };
});
vi.mock('../services/api', () => ({
  getAllData: vi.fn(),
  getBudgets: vi.fn(),
  getAvailableYears: async () => [2026],
  getUserProfile: async () => ({ household_id: 'h1' }),
  getLicznikKolejki: vi.fn(),
}));
vi.mock('../services/energia', () => ({ getMiesieczne: vi.fn(), getStanDanych: vi.fn(), dzis: () => '2026-12-20' }));
vi.mock('../services/oszczednosci', () => ({ getOszczednosci: vi.fn() }));
vi.mock('../services/paliwo', () => ({ getPaliwo: vi.fn() }));
vi.mock('../services/media', () => ({ getMedia: vi.fn() }));
vi.mock('../components/CategoryCharts', () => ({ default: () => null }));

import * as api from '../services/api';
import * as energia from '../services/energia';
import * as oszczednosci from '../services/oszczednosci';
import * as paliwo from '../services/paliwo';
import * as media from '../services/media';
import { widokMiesieczny } from '../test/atrapaOszczednosci';
import { oglosZmiany } from '../lib/zmianyDanych';
import { ustawBezTokenu } from '../lib/odswiezanieTokenu';
import { getQueuedOperations } from '../services/offlineQueue';
import { ToastProvider } from '../contexts/ToastContext';
import { trasy } from '../nawigacja/trasy';
import { utworzRouter } from '../nawigacja/router';

const tx = (id, kwota, typ = 'Wydatek', kategoria = 'Jedzenie') => ({ id, data: '2026-12-02', typ, kwota, kategoria, podkategoria: null, osoba: 'A', komentarz: null });
const slowniki = { kategorie: { Wydatek: { Jedzenie: [] }, Przychód: {} }, osoby: ['A'] };
const TRANSAKCJE = [tx('1', 300), tx('2', 100, 'Wydatek', 'Transport'), tx('3', 1000, 'Przychód')];
const odczyt = (miesiac, pobor, inne = {}) => ({
  miesiac, zrodlo: 'licznik_godzinowy', pobor_bil_kwh: pobor, oddanie_bil_kwh: 50, kompletnosc_bil_proc: 100,
  ogrzewanie_kwh: 100, cwu_kwh: 20, dni_miesiaca: 30, dni_ogrzewanie: 30, dni_cwu: 30, ...inne,
});
const MIESIECZNE = [odczyt('2025-11-01', 400), odczyt('2026-11-01', 300, { dni_cwu: 25 }), odczyt('2026-12-01', 99, { kompletnosc_bil_proc: 60 })];
const stan = (licznik, pompa) => [{ zrodlo: 'eLicznik', do: licznik }, { zrodlo: 'Aquarea', do: pompa }, { zrodlo: 'Pogoda', do: null }];

const KONTA = [{ id: 'k1', nazwa: 'Konto 1', zamkniete_od: null }, { id: 'k2', nazwa: 'Konto 2', zamkniete_od: null }];
const salda = (...wiersze) => wiersze.map(([konto_id, miesiac, saldo]) => ({ konto_id, miesiac, saldo }));
const zSaldami = (s, konta = KONTA) => ({ konta, salda: s, miesiace: widokMiesieczny(konta, s) });
const OSZCZEDNOSCI = zSaldami(salda(['k1', '2026-10-01', 1000], ['k2', '2026-10-01', 500], ['k1', '2026-11-01', 1200], ['k2', '2026-11-01', 500]));

const PALIWO = {
  auta: [{ id: 'a', nazwa: 'Auto', aktywne_do: null }], osoby: ['A'],
  tankowania: [{ id: 't2', auto_id: 'a', data: '2026-12-10', spalanie_l_100km: null }, { id: 't1', auto_id: 'a', data: '2026-11-30', spalanie_l_100km: 6.54 }],
  miesiace: [{ miesiac: '2026-12-01', koszt_wydatkow: 250, tankowania_bez_wydatku: 1, wydatki_bez_tankowania: 1 }],
};

const zuzycieGazu = (miesiac, kwh, inne = {}) => ({ rodzaj: 'gaz', miesiac, zuzycie_m3: kwh / 11, zuzycie_kwh: kwh, pelny: true, szacowany: false, ...inne });
const GAZ = {
  faktury: [], odczyty: [], osoby: ['A'], sprzedawcy: [],
  zuzycie: [zuzycieGazu('2025-11-01', 1000), zuzycieGazu('2026-11-01', 900), zuzycieGazu('2026-12-01', 50, { pelny: false })],
  koszty: [{ rodzaj: 'gaz', miesiac: '2026-11-01', koszt: 310, czekaja_na_bank: 0 }, { rodzaj: 'gaz', miesiac: '2027-01-01', koszt: 77, czekaja_na_bank: 1 }],
};

const ilosc = (rodzaj, miesiac, m3, inne = {}) => ({ rodzaj, miesiac, zuzycie_m3: m3, zuzycie_kwh: null, pelny: true, szacowany: false, ...inne });
const kosztMediow = (rodzaj, miesiac, koszt) => ({ rodzaj, miesiac, koszt, czekaja_na_bank: 0 });
const WODA = {
  faktury: [], odczyty: [], osoby: ['A'], sprzedawcy: [],
  zuzycie: [ilosc('scieki', '2026-10-01', 9), ilosc('woda', '2025-11-01', 10), ilosc('woda', '2026-11-01', 12)],
  koszty: [kosztMediow('scieki', '2026-10-01', 90), kosztMediow('woda', '2026-10-01', 60), kosztMediow('woda', '2026-11-01', 70), kosztMediow('woda', '2027-01-01', 5)],
};
const ustawMedia = (gaz, woda = WODA) => media.getMedia.mockImplementation(async (rodzaje) => (rodzaje.includes('gaz') ? gaz : woda));

let router;
const otworz = (adres = '/') => {
  window.history.pushState(null, '', adres);
  router = utworzRouter(trasy);
  return render(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
};
const kafelek = (tytul) => screen.getByRole('region', { name: tytul });
const tekst = (tytul) => kafelek(tytul).textContent.replace(/\s+/g, ' ');
const maTekst = (tytul, wzor) => waitFor(() => expect(tekst(tytul)).toMatch(wzor));
const siec = (jest) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(jest);
  act(() => { window.dispatchEvent(new Event(jest ? 'online' : 'offline')); });
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z'), toFake: ['Date'] });
  api.getAllData.mockReset().mockResolvedValue({ transakcje: TRANSAKCJE, ...slowniki });
  api.getBudgets.mockReset().mockResolvedValue([{ kategoria: 'Jedzenie', limit: 600, zakres: 'yearly', miesiac: null, rok: 2026 }]);
  api.getLicznikKolejki.mockReset().mockImplementation(async (zakres) => (zakres ? 2 : 5));
  oszczednosci.getOszczednosci.mockReset().mockResolvedValue(OSZCZEDNOSCI);
  paliwo.getPaliwo.mockReset().mockResolvedValue(PALIWO);
  media.getMedia.mockReset();
  ustawMedia(GAZ);
  energia.getMiesieczne.mockReset().mockResolvedValue(MIESIECZNE);
  energia.getStanDanych.mockReset().mockResolvedValue(stan('2026-12-18', '2026-12-17'));
});
afterEach(() => {
  cleanup();
  router?.dispose();
  act(() => ustawBezTokenu(false));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Pulpit', () => {
  it('liczby bieżącego miesiąca, kolejki i ostatniego pełnego miesiąca prądu', async () => {
    otworz();
    await maTekst('Wydatki', /grudzień 2026400,00 złPrzychody: 1000,00 złBudżet: 50% \(300,00 zł z 600,00 zł/);
    await maTekst('Wydatki', /2 operacje z tego miesiąca czekają na rozliczenie — sumy są niepełne/);
    await maTekst('Do rozliczenia', /5 operacjiw tym z bieżącego miesiąca: 2/);
    await maTekst('Prąd', /listopad 2026300 kWhpobór z sieci, rok temu 400 kWh \(-25%\)Oddanie50 kWhPompa ciepła120 kWh/);
    expect(tekst('Prąd')).toMatch(/Pompa: dane z 25 z 30 dni\.Dane: licznik do 18\.12\.2026, pompa do 17\.12\.2026\./);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.getAllData).toHaveBeenCalledTimes(1);
    expect(within(kafelek('Wydatki')).getByRole('link')).toHaveAttribute('href', '/wydatki/miesiac/2026-12');
  });

  it('po obejrzeniu innego miesiąca nadal bieżący, a Miesiąc wraca do oglądanego', async () => {
    api.getAllData.mockImplementation(async (m) => ({ transakcje: m === 12 ? TRANSAKCJE : [tx('9', 7)], ...slowniki }));
    api.getBudgets.mockImplementation(async (m) => [{ kategoria: 'Jedzenie', limit: m === 12 ? 600 : 7, zakres: 'monthly', miesiac: m, rok: 2026 }]);
    api.getLicznikKolejki.mockImplementation(async ({ od } = {}) => (!od ? 5 : od === '2026-12-01' ? 2 : 4));
    otworz('/wydatki/miesiac/2026-03');
    await screen.findByText('Transakcje (1)');
    await act(() => router.navigate('/pulpit'));
    await maTekst('Wydatki', /grudzień 2026400,00 zł.*Budżet: 50%.*2 operacje z tego miesiąca/);
    const pasek = within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));
    await userEvent.click(pasek.getByRole('link', { name: 'Miesiąc' }));
    expect(await screen.findByText('Transakcje (1)')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/wydatki/miesiac/2026-03');
  });

  it.each([
    ['Wydatki', () => api.getAllData, /Nie udało się wczytać tego miesiąca/, /400,00 zł/],
    ['Do rozliczenia', () => api.getLicznikKolejki, /Nie udało się pobrać liczby operacji/, /5 operacji/],
    ['Oszczędności', () => oszczednosci.getOszczednosci, /Nie udało się wczytać oszczędności/, /listopad 2026/],
    ['Paliwo', () => paliwo.getPaliwo, /Nie udało się wczytać danych o paliwie/, /250,00 zł/],
    ['Gaz', () => media.getMedia, /Nie udało się wczytać danych o gazie/, /900 kWh/],
    ['Prąd', () => energia.getMiesieczne, /Nie udało się wczytać danych o prądzie/, /300 kWh/],
  ])('błąd kafelka %s nie psuje reszty, ponowienie go wczytuje', async (tytul, fn, komunikat, liczba) => {
    fn().mockRejectedValueOnce(new Error('500'));
    otworz();
    await maTekst(tytul, komunikat);
    expect(tekst(tytul)).not.toMatch(liczba);
    for (const [inny, wzor] of [['Wydatki', /400,00 zł/], ['Do rozliczenia', /5 operacji/], ['Prąd', /300 kWh/], ['Oszczędności', /listopad 2026/], ['Paliwo', /250,00 zł/], ['Gaz', /900 kWh/], ['Woda i ścieki', /12 m³/]]) {
      if (inny !== tytul) await maTekst(inny, wzor);
    }
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await userEvent.click(within(kafelek(tytul)).getByRole('button', { name: 'Spróbuj ponownie' }));
    await maTekst(tytul, liczba);
  });

  it('bez limitów i licznika suma ma zastrzeżenie', async () => {
    api.getBudgets.mockRejectedValueOnce(new Error('500'));
    api.getLicznikKolejki.mockRejectedValueOnce(new Error('500'));
    otworz();
    await maTekst('Wydatki', /400,00 zł.*Nie udało się pobrać limitów budżetów i liczby operacji do rozliczenia\. Sumy mogą być niepełne\./);
    await userEvent.click(within(kafelek('Wydatki')).getByRole('button', { name: 'Spróbuj ponownie' }));
    await maTekst('Wydatki', /Budżet: 50%/);
    await waitFor(() => expect(tekst('Wydatki')).not.toMatch(/Nie udało się/));
    expect(api.getAllData).toHaveBeenCalledTimes(1);
  });

  it('utrata sieci: wydatki zostają z dopiskiem, reszta mówi o sieci; po powrocie wraca', async () => {
    otworz();
    await maTekst('Wydatki', /400,00 zł/);
    await maTekst('Prąd', /300 kWh/);
    siec(false);
    expect(tekst('Wydatki')).toMatch(/400,00 zł.*Dane mogą być nieaktualne\. Brak połączenia z internetem\./);
    expect(tekst('Prąd')).toMatch(/Te dane wymagają sieci/);
    expect(tekst('Do rozliczenia')).toMatch(/Ta liczba wymaga sieci/);
    expect(within(kafelek('Prąd')).queryByRole('link')).not.toBeInTheDocument();
    siec(true);
    await maTekst('Prąd', /300 kWh/);
    await maTekst('Do rozliczenia', /5 operacji/);
  });

  it('start bez sieci: bez zer i bez pytania serwera', async () => {
    siec(false);
    otworz();
    await maTekst('Wydatki', /Nie udało się wczytać tego miesiąca\. Brak połączenia z internetem\./);
    expect(tekst('Wydatki')).not.toMatch(/0,00/);
    expect(api.getAllData).not.toHaveBeenCalled();
    expect(energia.getMiesieczne).not.toHaveBeenCalled();
    expect(oszczednosci.getOszczednosci).not.toHaveBeenCalled();
    expect(paliwo.getPaliwo).not.toHaveBeenCalled();
    expect(media.getMedia).not.toHaveBeenCalled();
  });

  it('pusty miesiąc, pusta kolejka i brak danych o prądzie: zdania zamiast zer', async () => {
    api.getAllData.mockResolvedValue({ transakcje: [], ...slowniki });
    api.getLicznikKolejki.mockResolvedValue(0);
    energia.getMiesieczne.mockResolvedValue([]);
    energia.getStanDanych.mockResolvedValue(stan(null, null));
    paliwo.getPaliwo.mockResolvedValue({ ...PALIWO, tankowania: [], miesiace: [] });
    ustawMedia({ ...GAZ, zuzycie: [], koszty: [] }, { ...WODA, zuzycie: [], koszty: [] });
    otworz();
    await maTekst('Woda i ścieki', /Nie ma jeszcze danych o wodzie i ściekach\.Dodaj fakturę lub odczyt/);
    await maTekst('Gaz', /Nie ma jeszcze danych o gazie\.Dodaj fakturę lub odczyt/);
    await maTekst('Paliwo', /W tym miesiącu nie ma jeszcze wydatków na paliwo/);
    await maTekst('Wydatki', /W tym miesiącu nie ma jeszcze żadnych transakcji/);
    await maTekst('Do rozliczenia', /Nic nie czeka na rozliczenie/);
    await maTekst('Prąd', /Nie ma jeszcze danych o prądzie/);
    expect(document.querySelector('main').textContent).not.toMatch(/0,00|0 kWh|0 operacji/);
  });

  it('nieświeże odczyty i niepełny miesiąc są oznaczone', async () => {
    energia.getMiesieczne.mockResolvedValue([odczyt('2026-11-01', 99, { kompletnosc_bil_proc: 60 })]);
    energia.getStanDanych.mockResolvedValue(stan('2026-11-18', '2026-12-17'));
    otworz();
    await maTekst('Prąd', /Nie ma jeszcze miesiąca z kompletem odczytów.*Dane nie są świeże: licznik do 18\.11\.2026/);
    expect(tekst('Prąd')).not.toMatch(/99 kWh/);
  });

  it('zmiana na innym urządzeniu odświeża wydatki, a powrót do aplikacji także prąd', async () => {
    otworz();
    await maTekst('Wydatki', /400,00 zł/);
    await maTekst('Prąd', /300 kWh/);
    api.getAllData.mockResolvedValue({ transakcje: [tx('1', 55)] });
    await act(async () => { oglosZmiany(['transakcje']); });
    await maTekst('Wydatki', /55,00 zł/);
    expect(energia.getMiesieczne).toHaveBeenCalledTimes(1);
    energia.getMiesieczne.mockResolvedValue([odczyt('2026-11-01', 310)]);
    vi.setSystemTime(new Date('2026-12-20T12:01:00Z'));
    window.dispatchEvent(new Event('focus'));
    vi.setSystemTime(new Date('2026-12-20T12:01:01Z'));
    await maTekst('Prąd', /310 kWh/);
  });

  it('nieudane odświeżenie: zastrzeżenie w kafelku, bez ogólnego paska błędu', async () => {
    otworz();
    await maTekst('Wydatki', /400,00 zł/);
    api.getAllData.mockRejectedValue(new Error('500'));
    await act(async () => { oglosZmiany(['transakcje']); });
    await maTekst('Wydatki', /400,00 zł.*Dane mogą być nieaktualne/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('limity i licznik w drodze albo niewczytane bez sieci: suma nie udaje kompletnej', async () => {
    api.getBudgets.mockReturnValue(new Promise(() => {}));
    api.getLicznikKolejki.mockReturnValue(new Promise(() => {}));
    otworz();
    await maTekst('Wydatki', /400,00 zł.*Sprawdzam limity i operacje do rozliczenia/);
    siec(false);
    expect(tekst('Wydatki')).toMatch(/400,00 zł.*Nie udało się pobrać limitów budżetów i liczby operacji do rozliczenia\. Sumy mogą być niepełne\./);
  });

  it('brak samego tokenu: przyczyna i ponowienie w każdym kafelku', async () => {
    otworz();
    await maTekst('Prąd', /300 kWh/);
    act(() => ustawBezTokenu(true));
    for (const tytul of ['Wydatki', 'Prąd', 'Do rozliczenia']) {
      expect(tekst(tytul)).toMatch(/Serwer logowania nie odpowiada\./);
      expect(tekst(tytul)).not.toMatch(/sieci/);
      expect(within(kafelek(tytul)).getByRole('button', { name: 'Spróbuj ponownie' })).toBeInTheDocument();
    }
  });

  it('nowy miesiąc przy otwartym Pulpicie: „Miesiąc" w pasku też prowadzi do nowego', async () => {
    otworz();
    await maTekst('Wydatki', /grudzień 2026/);
    vi.setSystemTime(new Date('2027-01-01T09:00:00Z'));
    await act(async () => { oglosZmiany(['transakcje']); });
    await maTekst('Wydatki', /styczeń 2027/);
    const pasek = within(screen.getByRole('navigation', { name: 'Główna nawigacja' }));
    expect(pasek.getByRole('link', { name: 'Miesiąc' })).toHaveAttribute('href', '/wydatki/miesiac/2027-01');
  });

  it('cofnięcie niewysłanego usunięcia z Pulpitu przywraca transakcję w jej miesiącu', async () => {
    const marcowa = { ...tx('9', 7), data: '2026-03-02' };
    api.getAllData.mockImplementation(async (m) => ({ transakcje: m === 12 ? TRANSAKCJE : [marcowa], ...slowniki }));
    otworz('/pulpit');
    await maTekst('Wydatki', /400,00 zł/);
    await act(() => router.navigate('/wydatki/miesiac/2026-03'));
    await screen.findByText('Transakcje (1)');
    siec(false);
    const klik = (nazwa) => userEvent.click(screen.getByRole('button', { name: nazwa }));
    await klik(/^Usuń transakcję/);
    await klik('Usuń');
    await screen.findByText('Transakcje (0)');
    await act(() => router.navigate('/pulpit'));
    await klik(/1 do synchronizacji/);
    await klik(/^Usuń: Usunięcie/);
    await klik('Usuń');
    await waitFor(() => expect(getQueuedOperations('u1')).toEqual([]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Usuń' })).not.toBeInTheDocument());
    expect(tekst('Wydatki')).toMatch(/400,00 zł/);
    await act(() => router.navigate('/wydatki/miesiac/2026-03'));
    expect(await screen.findByText('Transakcje (1)')).toBeInTheDocument();
  });

  describe('kafelek oszczędności', () => {
    const pokaz = () => userEvent.click(within(kafelek('Oszczędności')).getByRole('button', { name: 'Pokaż kwoty oszczędności' }));

    it('kwoty są zasłonięte, jedno dotknięcie je pokazuje, wyjście z aplikacji zasłania', async () => {
      otworz();
      await maTekst('Oszczędności', /listopad 2026/);
      expect(kafelek('Oszczędności').innerHTML).not.toMatch(/1\s?700|200,00/);
      await pokaz();
      expect(tekst('Oszczędności')).toMatch(/1700,00 złprzyrost w miesiącu: \+200,00 zł/);
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(tekst('Oszczędności')).not.toMatch(/1700/);
      expect(tekst('Oszczędności')).not.toMatch(/uzupełnić/);
    });

    it('brak salda za poprzedni miesiąc: przypomnienie i poprzedni stan', async () => {
      oszczednosci.getOszczednosci.mockResolvedValue(zSaldami(salda(['k1', '2026-10-01', 1000], ['k2', '2026-10-01', 500])));
      otworz();
      await maTekst('Oszczędności', /październik 2026.*Czas uzupełnić salda za listopad 2026\.Wpisz salda/);
    });

    it('zamknięcie konta bez nowych sald nie wygląda jak spadek', async () => {
      const konta = [KONTA[0], { ...KONTA[1], zamkniete_od: '2026-12-01' }];
      oszczednosci.getOszczednosci.mockResolvedValue(zSaldami(OSZCZEDNOSCI.salda, konta));
      otworz();
      await maTekst('Oszczędności', /listopad 2026/);
      await pokaz();
      expect(tekst('Oszczędności')).toMatch(/1700,00 zł/);
    });

    it('bez kont: zdanie zamiast zera i przejście do dodania', async () => {
      oszczednosci.getOszczednosci.mockResolvedValue({ konta: [], salda: [], miesiace: [] });
      otworz();
      await maTekst('Oszczędności', /Nie ma jeszcze kont\.Dodaj konto/);
      expect(within(kafelek('Oszczędności')).getByRole('link')).toHaveAttribute('href', '/wydatki/oszczednosci');
    });
  });

  describe('gaz', () => {
    it('ostatni pełny miesiąc i koszt najpóźniej z bieżącego; nowy wydatek odświeża kafelek', async () => {
      otworz();
      await maTekst('Gaz', /listopad 2026900 kWhzużycie, rok temu 1 000 kWh \(-10%\)Ostatni koszt: 310,00 zł \(listopad 2026\)/);
      expect(within(kafelek('Gaz')).getByRole('link')).toHaveAttribute('href', '/media/gaz');
      ustawMedia({ ...GAZ, zuzycie: [], koszty: [{ ...GAZ.koszty[0], miesiac: '2026-12-01', koszt: 120 }] });
      act(() => oglosZmiany(['transakcje']));
      await maTekst('Gaz', /Nie ma jeszcze miesiąca z pełnym zużyciem\.Ostatni koszt: 120,00 zł \(grudzień 2026\)/);
    });

    it('zużycie szacowane jest oznaczone, a bez przelicznika pokazuje m³', async () => {
      ustawMedia({ ...GAZ, zuzycie: [zuzycieGazu('2026-11-01', 0, { zuzycie_m3: 81.5, zuzycie_kwh: null, szacowany: true })] });
      otworz();
      await maTekst('Gaz', /81,5 m³zużycie szacowane/);
    });
  });

  describe('woda i ścieki', () => {
    it('zużycie wody, ścieki z tego samego miesiąca i koszt; brakujący rachunek jest nazwany', async () => {
      otworz();
      await maTekst('Woda i ścieki', /listopad 202612 m³zużycie wody, rok temu 10 m³ \(\+20%\)Ścieki: brak pełnych danych za ten miesiącOstatni koszt: 70,00 zł \(listopad 2026, bez ścieków\)/);
      expect(within(kafelek('Woda i ścieki')).getByRole('link')).toHaveAttribute('href', '/media/woda');
      ustawMedia(GAZ, { ...WODA, zuzycie: [...WODA.zuzycie, ilosc('scieki', '2026-11-01', 11, { szacowany: true })], koszty: [...WODA.koszty, kosztMediow('scieki', '2026-11-01', 80)] });
      act(() => oglosZmiany(['transakcje']));
      await maTekst('Woda i ścieki', /Ścieki: 11 m³, szacowaneOstatni koszt: 150,00 zł \(listopad 2026\)/);
    });

    it('błąd nie psuje kafelka gazu', async () => {
      media.getMedia.mockImplementation(async (rodzaje) => { if (rodzaje.includes('gaz')) return GAZ; throw new Error('500'); });
      otworz();
      await maTekst('Woda i ścieki', /Nie udało się wczytać danych o wodzie i ściekach/);
      await maTekst('Gaz', /900 kWh/);
    });
  });

  describe('paliwo', () => {
    it('koszt miesiąca i ostatnie spalanie; wydatek dodany obok odświeża kafelek', async () => {
      otworz();
      await maTekst('Paliwo', /grudzień 2026250,00 złz wydatków na paliwoOstatnie spalanie: 6,5 l\/100 km \(30\.11\.2026\)/);
      expect(tekst('Paliwo')).not.toMatch(/nie ma jeszcze w wydatkach/);
      expect(within(kafelek('Paliwo')).getByRole('link')).toHaveAttribute('href', '/auto/paliwo');
      paliwo.getPaliwo.mockResolvedValue({ ...PALIWO, tankowania: [], miesiace: [{ ...PALIWO.miesiace[0], koszt_wydatkow: 0, wydatki_bez_tankowania: 0 }] });
      act(() => oglosZmiany(['transakcje']));
      await maTekst('Paliwo', /W tym miesiącu nie ma jeszcze wydatków na paliwo\.Części tankowań nie ma jeszcze w wydatkach/);
    });

    it('bez auta i wydatków zachęca do dodania auta', async () => {
      paliwo.getPaliwo.mockResolvedValue({ auta: [], tankowania: [], miesiace: [], osoby: [] });
      otworz();
      await maTekst('Paliwo', /Nie ma jeszcze auta ani wydatków na paliwo\.Dodaj auto/);
    });
  });
});
