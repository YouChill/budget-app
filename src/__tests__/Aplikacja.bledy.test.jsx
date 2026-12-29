import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider } from 'react-router/dom';

// Nieudane pobranie w widokach Miesiąc i Rok (#219) i odświeżanie Roku (#220).
const user = vi.hoisted(() => ({ id: 'u1', email: 'a@test' }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user, isAuthenticated: true, isLoading: false, isRecoveringPassword: false, logout: vi.fn() }),
}));
const kanal = vi.hoisted(() => ({ zmiana: null }));
vi.mock('../lib/supabase', () => {
  const channel = { on: (_z, { table }, fn) => { if (table === 'transakcje') kanal.zmiana = fn; return channel; }, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), realtime: { setAuth: async () => {} } } };
});
vi.mock('../services/api', () => ({
  getAllData: vi.fn(),
  getBudgets: vi.fn().mockResolvedValue([]),
  getAvailableYears: vi.fn().mockResolvedValue([2026, 2025, 2024]),
  getTransakcjeForYear: vi.fn(),
  getTransakcja: vi.fn(),
  updateTransakcja: vi.fn(),
  getUserProfile: vi.fn().mockResolvedValue({ household_id: 'h1' }),
  getLicznikKolejki: vi.fn().mockResolvedValue(0),
}));
// Wykresy (recharts) nie są przedmiotem tego testu.
vi.mock('../components/CategoryCharts', () => ({ default: () => null }));
vi.mock('../components/yearly/OverviewTab', () => ({ default: ({ totalExpenses }) => <p>wydatki roku: {totalExpenses}</p> }));

vi.mock('../lib/odswiezanieTokenu', async (oryginal) => ({ ...(await oryginal()), sprawdzOdswiezanie: vi.fn() }));

import * as api from '../services/api';
import { sprawdzOdswiezanie, ustawBezTokenu } from '../lib/odswiezanieTokenu';
import { wolnoPrzeladowac } from '../lib/niezapisane';
import { uniewaznij } from '../lib/pamiecRoku';
import { ToastProvider } from '../contexts/ToastContext';
import { trasy } from '../nawigacja/trasy';
import { utworzRouter } from '../nawigacja/router';

const tx = (data, kwota) => ({ id: data, data, typ: 'Wydatek', kwota, kategoria: 'Jedzenie', podkategoria: null, osoba: 'Osoba A', komentarz: null });
const miesiac = { transakcje: [tx('2026-11-02', 40)], kategorie: { Wydatek: { Jedzenie: [] }, Przychód: {} }, osoby: ['Osoba A'] };
const lata = (...zle) => api.getTransakcjeForYear.mockImplementation(rok =>
  (zle.includes(rok) ? Promise.reject(new Error('500')) : Promise.resolve([tx(`${rok}-01-01`, rok - 2000)])));

const CZEKAJ = { timeout: 5000 }; // zdarzenia z bazy są łączone, więc odświeżenie nie jest natychmiastowe

let router;
const otworz = (adres) => {
  window.history.pushState(null, '', adres);
  router = utworzRouter(trasy);
  return render(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
};
const klik = (nazwa) => userEvent.click(screen.getByRole('button', { name: nazwa }));

// Leniwe widoki wczytane z góry: przy obciążeniu ich import trwa dłużej niż limit findBy.
beforeAll(() => import('../components/YearlySummary'), 20000);

beforeEach(() => {
  kanal.zmiana = null;
  vi.clearAllMocks();
  api.getAllData.mockResolvedValue(miesiac);
  api.getAvailableYears.mockResolvedValue([2026, 2025, 2024]);
  api.getLicznikKolejki.mockReset().mockResolvedValue(0);
  lata();
});
afterEach(() => {
  cleanup();
  router?.dispose();
  vi.restoreAllMocks();
});

describe('Miesiąc', () => {
  it('nieudane pobranie: komunikat zamiast zer, ponowienie wczytuje', async () => {
    api.getAllData.mockRejectedValueOnce(new Error('500'));
    otworz('/wydatki/miesiac/2026-11');
    expect(await screen.findByText('Nie udało się wczytać tego miesiąca.')).toBeInTheDocument();
    expect(screen.queryByText('Bilans')).not.toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await klik('Spróbuj ponownie');
    expect(await screen.findByText('Transakcje (1)')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('wyszukiwanie wstrzymuje samo przejście na nową wersję tylko w widoku Miesiąc (#263)', async () => {
    otworz('/wydatki/miesiac/2026-11');
    await screen.findByText('Transakcje (1)');
    await userEvent.type(screen.getByLabelText('Szukaj transakcji'), 'jedz');
    expect(wolnoPrzeladowac()).toBe(false);
    await act(() => router.navigate('/wydatki/rok/2026'));
    expect(await screen.findByText(/wydatki roku/)).toBeInTheDocument();
    expect(wolnoPrzeladowac()).toBe(true);
    await act(() => router.navigate('/wydatki/miesiac/2026-11'));
    expect(await screen.findByLabelText('Szukaj transakcji')).toHaveValue('jedz');
    expect(wolnoPrzeladowac()).toBe(false);
  });

  it('nieudane odświeżenie: dane zostają z ostrzeżeniem', async () => {
    otworz('/wydatki/miesiac/2026-11');
    await screen.findByText('Transakcje (1)');
    await waitFor(() => expect(kanal.zmiana).not.toBeNull());
    api.getAllData.mockRejectedValue(new Error('500'));
    await act(async () => kanal.zmiana());
    expect(await screen.findByText(/Nie udało się odświeżyć danych/, {}, CZEKAJ)).toBeInTheDocument();
    expect(screen.getByText('Transakcje (1)')).toBeInTheDocument();
  });

  it('bez sieci wczytany miesiąc ma dopisek, że może być nieaktualny', async () => {
    otworz('/wydatki/miesiac/2026-11');
    await screen.findByText('Transakcje (1)');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(await screen.findByText('Brak połączenia — dane mogą być nieaktualne.')).toBeInTheDocument();
    expect(screen.getByText('Transakcje (1)')).toBeInTheDocument();
  });
});

describe('Miesiąc: błąd obok wczytanych transakcji (#237, #239)', () => {
  it('jedno zdanie o wszystkim, a ponowienie pobiera tylko to, czego brakuje', async () => {
    api.getBudgets.mockRejectedValueOnce(new Error('500'));
    api.getLicznikKolejki.mockRejectedValueOnce(new Error('500'));
    otworz('/wydatki/miesiac/2026-11');
    expect(await screen.findByText(
      'Nie udało się pobrać limitów budżetów i liczby operacji do rozliczenia. Sumy mogą być niepełne.')).toBeInTheDocument();
    expect(screen.getByText('Transakcje (1)')).toBeInTheDocument();
    await klik('Spróbuj ponownie');
    await waitFor(() => expect(screen.queryByText(/Nie udało się/)).not.toBeInTheDocument());
    expect(api.getAllData).toHaveBeenCalledTimes(1);
  });

  it('błąd słownika ma ponowienie i nie ma drugiego komunikatu', async () => {
    api.getAllData.mockResolvedValueOnce({ ...miesiac, kategorie: null });
    otworz('/wydatki/miesiac/2026-11');
    expect(await screen.findByText('Nie udało się pobrać kategorii.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await klik('Spróbuj ponownie');
    await waitFor(() => expect(screen.queryByText(/Nie udało się/)).not.toBeInTheDocument());
  });

  it('„sumy są niepełne” wraca razem z miesiącem, także bez sieci (#261)', async () => {
    api.getLicznikKolejki.mockImplementation(async ({ od } = {}) => (od === '2026-10-01' ? 3 : 0));
    otworz('/wydatki/miesiac/2026-10');
    await screen.findByText(/3 operacji z tego miesiąca/);
    await klik('Następny miesiąc');
    await waitFor(() => expect(api.getLicznikKolejki).toHaveBeenCalledWith({ od: '2026-11-01', do: '2026-11-30' }));
    await screen.findByText('Transakcje (1)');
    expect(screen.queryByText(/sumy są niepełne/)).not.toBeInTheDocument();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    await klik('Poprzedni miesiąc');
    expect(await screen.findByText(/3 operacji z tego miesiąca czeka na rozliczenie — sumy są niepełne/)).toBeInTheDocument();
    await klik('Następny miesiąc');
    await screen.findByText('Transakcje (1)');
    expect(screen.queryByText(/sumy są niepełne/)).not.toBeInTheDocument();
  });

  it('własna edycja po limicie czasu nie wygląda na cudzą (#257)', async () => {
    const [stara] = miesiac.transakcje;
    api.getTransakcja.mockResolvedValue(stara);
    api.updateTransakcja.mockRejectedValue(Object.assign(new Error('x'), { code: 'LIMIT_CZASU', httpStatus: 408 }));
    otworz('/wydatki/miesiac/2026-11');
    const edytuj = async () => userEvent.click((await screen.findAllByRole('button', { name: /^Edytuj/ }))[0]);
    await edytuj();
    await userEvent.clear(screen.getByLabelText(/Kwota/));
    await userEvent.type(screen.getByLabelText(/Kwota/), '55');
    await klik(/Zapisz/);
    await screen.findByText(/nie wiadomo, czy zmiana dotarła/);
    api.getTransakcja.mockResolvedValue({ ...stara, kwota: 55 }); // jednak dotarła
    const pobran = api.getAllData.mock.calls.length;
    await klik('Zamknij formularz'); // lista się odświeża, tu jeszcze ze starą treścią
    await waitFor(() => expect(api.getAllData).toHaveBeenCalledTimes(pobran + 1));
    await edytuj();
    expect(await screen.findByText(/Twoja poprzednia zmiana tej transakcji jest już zapisana/)).toBeInTheDocument();
    expect(screen.queryByText(/na innym urządzeniu/)).not.toBeInTheDocument();
    api.getAllData.mockResolvedValue({ ...miesiac, transakcje: [{ ...stara, kwota: 55 }] });
    await klik('Zamknij formularz');
    await screen.findByText('Transakcje (1)');
    await edytuj();
    expect(screen.getByLabelText(/Kwota/)).toHaveValue(55);
    expect(screen.queryByText(/Twoja poprzednia zmiana/)).not.toBeInTheDocument();
  });

  it('401 bez wylogowania: przyczyna w Miesiącu (#242)', async () => {
    api.getAllData.mockRejectedValue(Object.assign(new Error('JWT issued at future'), { brakSesji: true, odpowiedz401: true }));
    otworz('/wydatki/miesiac/2026-11');
    expect(await screen.findByText(/Odczekaj minutę i spróbuj ponownie/)).toBeInTheDocument();
  });
});

it('ogólny pasek błędu poza Miesiącem: z siecią jest, bez sieci mówi o tym baner', async () => {
  otworz('/wydatki/rok/2026');
  await screen.findByText('wydatki roku: 26');
  await waitFor(() => expect(kanal.zmiana).not.toBeNull());
  api.getAllData.mockRejectedValue(new Error('500'));
  act(() => kanal.zmiana());
  expect(await screen.findByRole('alert', {}, CZEKAJ)).toHaveTextContent('Nie udało się pobrać danych. Sprawdź połączenie');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => { window.dispatchEvent(new Event('offline')); });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

describe('Rok', () => {
  it('błąd listy lat nie blokuje przejścia do poprzedniego roku (#238)', async () => {
    api.getAvailableYears.mockRejectedValue(new Error('500'));
    otworz('/wydatki/rok/2026');
    await screen.findByText('wydatki roku: 26');
    await klik('Poprzedni rok');
    expect(await screen.findByText('wydatki roku: 25')).toBeInTheDocument();
  });

  it('nieudane pobranie: komunikat zamiast zer, ponowienie wczytuje', async () => {
    lata(2026);
    otworz('/wydatki/rok/2026');
    expect(await screen.findByText('Nie udało się wczytać tego roku.')).toBeInTheDocument();
    lata();
    await klik('Spróbuj ponownie');
    expect(await screen.findByText('wydatki roku: 26')).toBeInTheDocument();
  });

  it('błąd poprzedniego i porównywanego roku jest nazwany', async () => {
    lata(2025, 2024);
    otworz('/wydatki/rok/2026');
    expect(await screen.findByText('wydatki roku: 26')).toBeInTheDocument();
    expect(screen.getByText(/Nie udało się wczytać roku 2025/)).toBeInTheDocument();
    await klik('Porównanie lat');
    await klik('2024');
    expect(await screen.findByText('Nie udało się wczytać roku 2024.')).toBeInTheDocument();
    expect(screen.queryByText('Zmiana wydatków')).not.toBeInTheDocument();
  });

  it('ponowienie z ostrzeżenia zostawia rok na ekranie', async () => {
    lata(2025);
    otworz('/wydatki/rok/2026');
    await screen.findByText(/Nie udało się wczytać roku 2025/);
    let oddaj;
    api.getTransakcjeForYear.mockImplementation(rok => (rok === 2025
      ? new Promise(ok => { oddaj = ok; }) : Promise.resolve([tx(`${rok}-01-01`, rok - 2000)])));
    await klik('Spróbuj ponownie');
    expect(screen.getByText('wydatki roku: 26')).toBeInTheDocument();
    await act(async () => oddaj([tx('2025-01-01', 25)]));
    expect(screen.queryByText(/roku 2025/)).not.toBeInTheDocument();
    expect(screen.getByText('wydatki roku: 26')).toBeInTheDocument();
  });

  it('błąd listy lat jest widoczny w porównaniu', async () => {
    api.getAvailableYears.mockRejectedValue(new Error('500'));
    otworz('/wydatki/rok/2026');
    await screen.findByText('wydatki roku: 26');
    await klik('Porównanie lat');
    expect(screen.getByText('Nie udało się pobrać listy lat do porównania.')).toBeInTheDocument();
  });

  it('dane z pamięci mają dopisek: bez sieci i po nieudanym odświeżeniu', async () => {
    otworz('/wydatki/rok/2026');
    await screen.findByText('wydatki roku: 26');
    await waitFor(() => expect(kanal.zmiana).not.toBeNull());
    lata(2026);
    act(() => kanal.zmiana());
    expect(await screen.findByText(/Nie udało się odświeżyć danych/, {}, CZEKAJ)).toBeInTheDocument();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByText('Brak połączenia — dane mogą być nieaktualne.')).toBeInTheDocument();
    expect(screen.getByText('wydatki roku: 26')).toBeInTheDocument();
  });

  it('bez sieci jeden komunikat i żadnego ponowienia (#238)', async () => {
    lata(2025);
    api.getAvailableYears.mockRejectedValue(new Error('500'));
    otworz('/wydatki/rok/2026');
    await screen.findByText(/Nie udało się wczytać roku 2025/);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByText('Brak połączenia — dane mogą być nieaktualne, brakuje porównania z rokiem 2025.')).toBeInTheDocument();
    await klik('Porównanie lat');
    expect(screen.getByText('Brak połączenia — dane mogą być nieaktualne, brakuje listy lat do porównania.')).toBeInTheDocument();
    expect(screen.queryByText(/Nie udało się/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Spróbuj ponownie' })).not.toBeInTheDocument();
  });

  it('bez sieci jeden komunikat także przy wczytanym poprzednim i porównywanym roku (#238)', async () => {
    otworz('/wydatki/rok/2026');
    await screen.findByText('wydatki roku: 26');
    const siec = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    const jeden = () => {
      expect(screen.getAllByText(/Brak połączenia/)).toHaveLength(1);
      expect(screen.queryByText(/Nie udało się|brakuje/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Spróbuj ponownie' })).not.toBeInTheDocument();
    };
    jeden();
    siec.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    await klik('Porównanie lat');
    await klik('2024');
    await screen.findByText('Zmiana wydatków');
    siec.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    act(() => uniewaznij()); // próba odświeżenia, która bez sieci się nie uda
    await act(() => new Promise(ok => { setTimeout(ok, 400); }));
    jeden();
    expect(screen.getByText('Zmiana wydatków')).toBeInTheDocument();
  });

  it('otwarty bez sieci: jeden komunikat, bez ponowienia (#238)', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    otworz('/wydatki/rok/2026');
    expect(await screen.findByText('Nie udało się wczytać tego roku. Brak połączenia z internetem.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Spróbuj ponownie' })).not.toBeInTheDocument();
  });

  it('odświeża się po zmianie z innego urządzenia i po powrocie sieci', async () => {
    otworz('/wydatki/rok/2026');
    await screen.findByText('wydatki roku: 26');
    await waitFor(() => expect(kanal.zmiana).not.toBeNull());
    api.getTransakcjeForYear.mockResolvedValue([tx('2026-01-01', 77)]);
    act(() => kanal.zmiana());
    expect(await screen.findByText('wydatki roku: 77', {}, CZEKAJ)).toBeInTheDocument();

    const siec = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    api.getTransakcjeForYear.mockResolvedValue([tx('2026-01-01', 88)]);
    siec.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(await screen.findByText('wydatki roku: 88', {}, CZEKAJ)).toBeInTheDocument();
  });
});

describe('sieć jest, brakuje tylko nowego tokenu (#258)', () => {
  beforeEach(() => ustawBezTokenu(true));
  afterEach(() => ustawBezTokenu(false));

  it.each([
    ['/wydatki/miesiac/2026-11', 'Nie udało się wczytać tego miesiąca. Serwer logowania nie odpowiada.'],
    ['/wydatki/rok/2026', 'Nie udało się wczytać tego roku. Serwer logowania nie odpowiada.'],
  ])('%s: nie mówi o braku internetu, a „Spróbuj ponownie” prosi o token', async (adres, tekst) => {
    sessionStorage.clear();
    otworz(adres);
    expect(await screen.findByText(tekst)).toBeInTheDocument();
    expect(screen.queryByText(/internet/)).not.toBeInTheDocument();
    sprawdzOdswiezanie.mockClear();
    await klik('Spróbuj ponownie');
    expect(sprawdzOdswiezanie).toHaveBeenCalledTimes(1);
  });

  it.each([['/wydatki/miesiac/2026-11', 'Transakcje (1)'], ['/wydatki/rok/2026', 'wydatki roku: 26']])('%s z danymi: tak samo', async (adres, dane) => {
    ustawBezTokenu(false);
    otworz(adres);
    await screen.findByText(dane);
    act(() => ustawBezTokenu(true));
    expect(screen.getByText('Nie udało się odświeżyć danych — mogą być nieaktualne. Serwer logowania nie odpowiada.')).toBeInTheDocument();
    expect(screen.queryByText(/Brak połączenia/)).not.toBeInTheDocument();
    sprawdzOdswiezanie.mockClear();
    await klik('Spróbuj ponownie');
    expect(sprawdzOdswiezanie).toHaveBeenCalledTimes(1);
    expect(screen.getByText(dane)).toBeInTheDocument();
  });
});
