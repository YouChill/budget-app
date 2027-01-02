import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { DZIS, modelZwrotu, odpowiedziBazy } from '../../../test/atrapaEnergii';

// Prawdziwy serwis i widoki, atrapa dopiero w miejscu klienta Supabase.
const baza = vi.hoisted(() => ({ wiersze: {}, blad: null, bladZapisu: null, zgubOdpowiedz: false, zapisy: [], wstrzymaj: null, odczyt: null }));
vi.mock('../../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../../test/mocks/supabase');
  const odpowiedz = async (nazwa, id) => (await baza.odczyt, baza.blad
    ? { data: null, error: { message: baza.blad } }
    : { data: (baza.wiersze[nazwa] ?? []).filter(w => typeof id !== 'string' || w.id === id), error: null, count: baza.wiersze[nazwa]?.length ?? 0 });
  const zapiszDoBazy = async (nazwa, zapis, warunki) => {
    if (baza.wstrzymaj) await baza.wstrzymaj;
    if (baza.bladZapisu) return { data: null, error: baza.bladZapisu };
    const [rodzaj, rekord] = zapis;
    const wiersze = baza.wiersze[nazwa];
    const pasuje = (w) => Object.entries(warunki).every(([pole, wartosc]) => pole === 'household_id' || (w[pole] ?? null) === wartosc);
    let dotkniete = wiersze.filter(pasuje);
    if (rodzaj === 'insert') {
      if (wiersze.some(w => w.id === rekord.id || (rekord.numer && w.numer === rekord.numer))) return { data: null, error: { code: '23505', message: 'x' } };
      baza.wiersze[nazwa] = [rekord, ...wiersze];
      dotkniete = [rekord];
    }
    if (rodzaj === 'update') baza.wiersze[nazwa] = wiersze.map(w => (pasuje(w) ? { ...w, ...rekord } : w));
    baza.zapisy.push([nazwa, ...zapis]);
    if (baza.zgubOdpowiedz) return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
    return { data: dotkniete.map(({ id }) => ({ id })), error: null };
  };
  const zapytanie = (nazwa) => {
    let zapis = null;
    const warunki = {};
    const q = {
      then: (ok, zle) => (zapis ? zapiszDoBazy(nazwa, zapis, warunki) : odpowiedz(nazwa, warunki.id)).then(ok, zle),
      insert: (rekord) => { zapis = ['insert', rekord]; return q; },
      update: (rekord) => { zapis = ['update', rekord]; return q; },
      delete: () => { zapis = ['delete']; return q; },
    };
    for (const m of ['eq', 'is']) q[m] = (pole, wartosc) => { warunki[pole] = wartosc; return q; };
    for (const m of ['select', 'gte', 'order', 'limit', 'range']) q[m] = () => q;
    return q;
  };
  return mockSupabase({ from: zapytanie, rpc: odpowiedz });
});
vi.mock('../../../services/api', async (oryginal) => ({ ...(await oryginal()), getUserProfile: async () => ({ household_id: 'h1' }), getHouseholdId: async () => 'h1' }));

import { ToastProvider } from '../../../contexts/ToastContext';
import { ustawBiezacego } from '../../../lib/wlasciciel';
import Prad from '../Prad';

const renderuj = (widok, adres = '/') => render(<ToastProvider><MemoryRouter initialEntries={[adres]}><Prad widok={widok} /></MemoryRouter></ToastProvider>);
const tekst = (el) => el.textContent.replace(/\s+/g, ' ');
const kafelek = async (tytul) => tekst((await screen.findByText(tytul)).parentElement);
const zModelem = (opcje) => {
  const { model, podsumowanie } = modelZwrotu(opcje);
  baza.wiersze = { ...odpowiedziBazy(), model_zwrotu: model, model_zwrotu_podsumowanie: [podsumowanie] };
};

beforeEach(() => {
  baza.wiersze = odpowiedziBazy();
  baza.blad = null;
  baza.bladZapisu = null;
  baza.wstrzymaj = null;
  baza.odczyt = null;
  baza.zgubOdpowiedz = false;
  baza.zapisy = [];
  vi.useFakeTimers({ now: new Date(`${DZIS}T12:00:00Z`), toFake: ['Date'] });
});
afterEach(async () => {
  vi.restoreAllMocks(); // test, który padł bez sieci, nie może zabrać jej następnym
  vi.useRealTimers();
  cleanup();
  // Cofnięcie wpisu zamkniętego okna jest asynchroniczne — nie może wpaść do następnego testu.
  await waitFor(() => expect(window.history.state?.modal).toBeFalsy());
  await new Promise(r => setTimeout(r, 20));
});

describe('Podsumowanie', () => {
  it('kafelki pokazują wynik modelu zwrotu', async () => {
    renderuj('prad-podsumowanie');
    expect(await kafelek('Zwrot inwestycji')).toBe('Zwrot inwestycjipaździernik 2030prognoza, po 9,8 roku');
    expect(await kafelek('Zostało do zwrotu')).toBe('Zostało do zwrotu36 800 złstan na koniec 2025');
    expect(await kafelek('IRR')).toBe('IRR6,7%rocznie, z prognozą do 2035');
    expect(await kafelek('Oszczędność roczna')).toContain('7 067 zł');
  });

  it('data zwrotu minęła, rok zwrotu niepełny: „Zwróciła się" z prognozą i zysk', async () => {
    zModelem({ koszt: 31000 });
    renderuj('prad-podsumowanie');
    expect(await kafelek('Zwrot inwestycji')).toMatch(/^Zwrot inwestycjiZwróciła się: lipiec 2026prognoza, po/);
    expect(await kafelek('Zysk po zwrocie')).toBe('Zysk po zwrocie3 480 złna koniec 2026, prognoza');
    expect(screen.queryByText('Zostało do zwrotu')).not.toBeInTheDocument();
  });

  it('rok zwrotu z pełnymi danymi: bez dopisku „prognoza"', async () => {
    zModelem({ koszt: 25000 });
    renderuj('prad-podsumowanie');
    expect(await kafelek('Zwrot inwestycji')).toMatch(/Zwróciła się: wrzesień 2025po 4,7 roku$/);
  });

  it('brak zwrotu do horyzontu i luka w cenach nie udają daty ani zera', async () => {
    zModelem({ koszt: 900000 });
    const { unmount } = renderuj('prad-podsumowanie');
    expect(await kafelek('Zwrot inwestycji')).toContain('po 2035 roku');
    unmount();
    const { model, podsumowanie } = modelZwrotu();
    baza.wiersze.model_zwrotu = model.map(w => ({ ...w, oszczednosc: null, skumulowana: null, pozostalo: null }));
    baza.wiersze.model_zwrotu_podsumowanie = [{ ...podsumowanie, data_zwrotu: null, pozostalo: null, oszczednosc_roczna: null, przeplywy: [-1, null] }];
    renderuj('prad-podsumowanie');
    expect(await kafelek('Zwrot inwestycji')).toContain('—brakuje ceny');
    for (const nazwa of ['Zostało do zwrotu', 'IRR', 'Oszczędność roczna']) expect(await kafelek(nazwa)).toContain(`${nazwa}—`);
  });

  it('nieświeże źródła przypominają o synchronizacji', async () => {
    renderuj('prad-podsumowanie');
    expect(await screen.findByText(/Brak danych z ostatnich 14 dni: Pogoda\./)).toBeInTheDocument();
  });

  it('wejście na telefonie do widoków spoza dolnego paska', async () => {
    renderuj('prad-podsumowanie');
    const nav = await screen.findByRole('navigation', { name: 'Pozostałe widoki modułu Prąd' });
    expect(within(nav).getAllByRole('link').map(l => l.getAttribute('href'))).toEqual(['/prad/wydajnosc', '/prad/zuzycie', '/prad/pompa', '/prad/dziennik', '/prad/taryfy']);
  });

  it('bez sieci wejścia są wyszarzone i nie prowadzą nigdzie', async () => {
    renderuj('prad-podsumowanie');
    await screen.findByRole('link', { name: 'Zużycie' });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    const link = await screen.findByRole('link', { name: 'Zużycie — niedostępne offline' });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    expect(link).not.toHaveAttribute('href');
    vi.restoreAllMocks();
  });

  it('ostatni rachunek: najnowszy okres z sumą dokumentów, bez prognozy', async () => {
    baza.wiersze.faktury = [
      { id: 'p', typ: 'prognoza', okres_od: '2026-11-01', okres_do: '2026-11-30', kwota_brutto: 777 },
      { id: 'k', typ: 'korekta', okres_od: '2026-10-01', okres_do: '2026-10-31', kwota_brutto: -1000.5 },
      { id: 'f', typ: 'rozliczeniowa', okres_od: '2026-10-01', okres_do: '2026-10-31', kwota_brutto: 3000 },
      { id: 's', typ: 'rozliczeniowa', okres_od: '2026-09-01', okres_do: '2026-09-30', kwota_brutto: 1 },
    ];
    renderuj('prad-podsumowanie');
    const karta = (await screen.findByRole('heading', { name: 'Ostatni rachunek' })).closest('section');
    expect(tekst(karta)).toBe('Ostatni rachunek01.10.2026 – 31.10.20261 999,50 zł');
  });

  it('niepełne lata sprzed ostatniego roku danych są podane przy kwocie', async () => {
    baza.wiersze.model_zwrotu_podsumowanie = [{ ...baza.wiersze.model_zwrotu_podsumowanie[0], lat_prognozy_w_historii: 2 }];
    renderuj('prad-podsumowanie');
    expect(await kafelek('Zostało do zwrotu')).toContain('stan na koniec 2025, lata oszacowane: 2');
  });

  it('stan danych: źródło bez danych i przeterminowane w przypomnieniu, świeże nie', async () => {
    baza.wiersze.pompa_dzienna = [];
    renderuj('prad-podsumowanie');
    expect(await screen.findByText(/Brak danych z ostatnich 14 dni: Aquarea, Pogoda\./)).toBeInTheDocument();
    expect(tekst(screen.getByText('brak danych').closest('li'))).toBe('Aquarea: brak danych');
  });

  it('są odczyty, brak inwestycji: instrukcja zamiast kafelków, reszta działa', async () => {
    baza.wiersze.model_zwrotu = [];
    baza.wiersze.model_zwrotu_podsumowanie = [];
    renderuj('prad-podsumowanie');
    expect(await screen.findByText(/Nie da się go policzyć bez kosztu inwestycji/)).toBeInTheDocument();
    expect(screen.getByText('Ostatni pełny miesiąc')).toBeInTheDocument();
  });
});

describe('Zużycie', () => {
  it('miesiąc bez faktury, niepełny i z szacunkiem są oznaczone', async () => {
    renderuj('prad-zuzycie');
    expect(await screen.findByRole('row', { name: /listopad 2026 brak faktury/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /grudzień niepełny: 58%/i })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /luty szacunek Taurona: 144 h/i })).toBeInTheDocument();
  });

  it('rok z adresu i przełącznika; koszt okresu z korektą i notą', async () => {
    renderuj('prad-zuzycie', '/?rok=2024');
    expect(tekst(await screen.findByRole('row', { name: /01.01.2024/ }))).toContain('940,00 zł');
    await userEvent.click(screen.getByRole('button', { name: '2025' }));
    const okres = screen.getByRole('row', { name: /01.01.2025/ });
    expect(tekst(okres)).toContain('975,00 zł');
    expect(okres).toHaveTextContent('razem dokumentów: 3');
    expect(screen.queryByRole('row', { name: /01.01.2024/ })).not.toBeInTheDocument();
  });

  it('miesiąc z odczytu miesięcznego jest pełny, miesiąc bez wiersza ma „brak danych"', async () => {
    renderuj('prad-zuzycie', '/?rok=2022');
    expect(tekst(await screen.findByRole('row', { name: /^marzec 500/i }))).toBe('marzec 500204+337');
    expect(tekst(screen.getByRole('row', { name: /^maj brak danych/i }))).toBe('maj brak danych ———');
    // Miesiąc z samą pogodą w środku ciągu też nie ma odczytu.
    expect(screen.getByRole('row', { name: /^luty brak danych/i })).toBeInTheDocument();
  });
});

describe('Zużycie: sumy i rachunki', () => {
  const m = (miesiac, bil, surowe, saldo) => ({
    miesiac, zrodlo: 'licznik_godzinowy', pobor_bil_kwh: bil, oddanie_bil_kwh: bil / 2, pobor_kwh: surowe, oddanie_kwh: surowe,
    saldo_rozliczenia_kwh: saldo, kompletnosc_bil_proc: 100, godziny_szacowane: 0,
  });

  it('sumy z wartości po bilansowaniu, saldo ze znakiem', async () => {
    baza.wiersze.v_miesieczne = [m('2026-01-01', 1000, 7777, 600.4), m('2026-02-01', 500, 8888, -900)];
    renderuj('prad-zuzycie');
    expect(await kafelek('Pobór z sieci')).toBe('Pobór z sieci1 500 kWh');
    expect(await kafelek('Oddanie do sieci')).toBe('Oddanie do sieci750 kWh');
    expect(await kafelek('Saldo do rozliczenia')).toContain('-300 kWh');
    expect(tekst(screen.getByRole('row', { name: /^luty/i }))).toBe('luty 500250-900');
  });

  it('rachunek z modelu: podpis o samej energii, „prognoza" tylko w roku prognozy', async () => {
    renderuj('prad-zuzycie');
    const zdanie = async () => tekst(await screen.findByText(/Sama energia według modelu zwrotu, bez opłat stałych/));
    expect(await zdanie()).toMatch(/cały 2026: 1 700 zł prognoza$/);
    await userEvent.click(screen.getByRole('button', { name: '2025' }));
    expect(await zdanie()).toMatch(/cały 2025: 1 610 zł $/);
  });

  it('okres przez dwa lata widać w obu, w całości', async () => {
    baza.wiersze.faktury = [{ id: 1, typ: 'rozliczeniowa', okres_od: '2024-11-01', okres_do: '2025-02-28', kwota_brutto: 1234.5 }];
    renderuj('prad-zuzycie', '/?rok=2024');
    expect(tekst(await screen.findByRole('row', { name: /01.11.2024/ }))).toContain('1 234,50 zł');
    await userEvent.click(screen.getByRole('button', { name: '2025' }));
    expect(tekst(screen.getByRole('row', { name: /01.11.2024/ }))).toContain('1 234,50 zł');
    expect(screen.queryByRole('row', { name: /luty 2025 brak/ })).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: /marzec 2025 brak faktury/ })).toBeInTheDocument();
  });

  it('przed pierwszą fakturą jedno zdanie zamiast „brak faktury"', async () => {
    renderuj('prad-zuzycie', '/?rok=2022');
    expect(tekst(await screen.findByText(/^Faktury od/))).toBe('Faktury od 01.01.2024.');
    expect(screen.queryByText('brak faktury')).not.toBeInTheDocument();
  });

  it('prognoza na przyszły rok nie zmienia domyślnego roku', async () => {
    baza.wiersze.faktury = [...baza.wiersze.faktury, { id: 'p', typ: 'prognoza', okres_od: '2027-01-01', okres_do: '2027-02-28', kwota_brutto: 1 }];
    renderuj('prad-zuzycie');
    expect(await screen.findByRole('button', { name: '2026' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '2027' })).not.toBeInTheDocument();
  });
});

describe('Wydajność', () => {
  it('spadek zużycia na zielono, wzrost na czerwono, brak porównania neutralnie', async () => {
    const s = baza.wiersze.v_wydajnosc.at(-1);
    baza.wiersze.v_wydajnosc = [{ ...s, kwh_na_stopniodzien_zmiana_proc: -2, cwu_zmiana_proc: 3 }];
    const { unmount } = renderuj('prad-wydajnosc');
    expect(await screen.findByText(/^-2,0% do/)).toHaveClass('text-emerald-700');
    expect(screen.getByText(/^\+3,0% do/)).toHaveClass('text-rose-700');
    unmount();
    baza.wiersze.v_wydajnosc = [{ ...s, kwh_na_stopniodzien_zmiana_proc: null, cwu_zmiana_proc: null }];
    renderuj('prad-wydajnosc');
    for (const opis of await screen.findAllByText(/za mało danych do porównania/)) expect(opis).toHaveClass('text-gray-500');
  });

  it('niepełność pompy według jej danych, nie pogody', async () => {
    const s = baza.wiersze.v_wydajnosc.at(-1);
    baza.wiersze.v_wydajnosc = [
      { ...s, sezon_od: '2024-07-01', sezon: '2024/25', kompletnosc_pompy_proc: 95, wskaznik_pelny_sezon: false },
      { ...s, sezon_od: '2025-07-01', sezon: '2025/26', kompletnosc_pompy_proc: 94.9, wskaznik_pelny_sezon: true },
    ];
    renderuj('prad-wydajnosc');
    const karta = (await screen.findByRole('heading', { name: 'Ogrzewanie i CWU' })).closest('section');
    expect(within(karta).getAllByRole('row').slice(1).map(w => w.cells[0].textContent)).toEqual(['2025/26niepełny', '2024/25']);
  });

  it('wykresy mają opis dla czytników ekranu', async () => {
    renderuj('prad-wydajnosc');
    await screen.findByText('Ogrzewanie i CWU');
    expect(screen.getAllByRole('figure').map(w => w.getAttribute('aria-label'))).toEqual([
      'Zużycie na stopniodzień, sezon do sezonu', 'Zużycie na ogrzewanie i CWU w sezonach, kWh',
      'Produkcja z 1 kWp na nasłonecznienie, sezon do sezonu', 'Oddanie z 1 kWp na nasłonecznienie, sezon do sezonu',
    ]);
  });

  it('produkcja i oddanie na osobnych wykresach, sezon z pełną produkcją tylko w pierwszym', async () => {
    renderuj('prad-wydajnosc');
    const karta = async (tytul) => (await screen.findByRole('heading', { name: tytul })).closest('section');
    const produkcja = await karta('Fotowoltaika: produkcja na nasłonecznienie');
    expect(within(produkcja).getAllByRole('row').slice(1).map(w => w.cells[0].textContent)).toEqual(['2023/246 z 12 mies.', '2022/23', '2021/228 z 12 mies.', '2020/211 z 12 mies.']);
    expect(tekst(within(produkcja).getByRole('row', { name: /^2020\/21/ }))).toMatch(/561140—$/);
    // Rozbudowa z 4 do 6 kWp w środku sezonu 2022/23 nie podnosi wskaźnika.
    expect(await kafelek('Produkcja z 1 kWp na nasłonecznienie, sezon 2023/24')).toContain('0,85');
    expect(await karta('Fotowoltaika: oddanie na nasłonecznienie (przybliżone)')).toBeInTheDocument();
    expect(screen.getByText('Dni z szacunkami Taurona: 2025/26: 6.')).toBeInTheDocument();
  });

  it('brak wskaźnika i porównania to „—" z powodem, nie zero', async () => {
    baza.wiersze.v_wydajnosc = [{ ...baza.wiersze.v_wydajnosc[0], kwh_na_stopniodzien: null, cwu_kwh_dobe: 3, cwu_zmiana_proc: null }];
    renderuj('prad-wydajnosc');
    expect(await kafelek('Ogrzewanie, sezon 2022/23')).toContain('—za mało chłodnych dni');
    expect(await kafelek('CWU, sezon 2022/23')).toContain('za mało danych do porównania');
  });
});

it('Wydajność: brak mocy instalacji to instrukcja, nie wykres', async () => {
  baza.wiersze.instalacja = [];
  renderuj('prad-wydajnosc');
  expect(await screen.findByText(/potrzebna jest moc instalacji/)).toBeInTheDocument();
  expect(screen.queryByText(/nasłonecznienie/)).not.toBeInTheDocument();
});

describe.each(['prad-podsumowanie', 'prad-zuzycie', 'prad-wydajnosc', 'prad-pompa'])('%s: stany', (widok) => {
  it('nowe gospodarstwo: instrukcja', async () => {
    baza.wiersze = {};
    renderuj(widok);
    expect(await screen.findByRole('heading', { name: 'Nie ma jeszcze danych o prądzie' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Instrukcja krok po kroku' })).toHaveAttribute('href', expect.stringContaining('scripts/energia/README.md'));
  });

  it('błąd pobrania: komunikat bez liczb i ponowienie', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    baza.blad = 'awaria';
    const { container } = renderuj(widok);
    expect(await screen.findByRole('alert')).toHaveTextContent('Nie udało się wczytać');
    expect(container.textContent).not.toMatch(/\d/);
    baza.blad = null;
    await userEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
    expect((await screen.findAllByRole('heading')).length).toBeGreaterThan(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Pompa', () => {
  it('ekstrapolacja oznaczona tylko tam, gdzie nie było tak zimno', async () => {
    renderuj('prad-pompa');
    expect(await screen.findByRole('row', { name: /^2024\/25/ })).toHaveTextContent('ekstrapolacja');
    expect(screen.getByRole('row', { name: /^2025\/26/ })).not.toHaveTextContent('ekstrapolacja');
    expect(screen.getByRole('row', { name: /^2026\/27/ })).toHaveTextContent('niepełny');
  });

  it('za mało dni na krzywą: „—", nie zero', async () => {
    baza.wiersze.v_sezony = baza.wiersze.v_sezony.map(s => ({ ...s, kwadratowa_kwh_przy_0c: null, kwadratowa_kwh_przy_minus_5c: null, regresja_temp_min_c: null }));
    renderuj('prad-pompa');
    expect(tekst(await screen.findByRole('row', { name: /^2025\/26/ }))).toMatch(/^2025\/26 ——/);
  });

  it('wpis dodany w dzienniku jest znacznikiem na wykresie dziennym', async () => {
    const { unmount } = renderuj('prad-dziennik');
    await userEvent.click(await screen.findByRole('button', { name: 'Dodaj' }));
    const okno = screen.getByRole('dialog');
    fireEvent.change(within(okno).getByLabelText('Od kiedy'), { target: { value: '2026-10-05T00:30' } });
    await userEvent.type(within(okno).getByLabelText('Co zmieniono'), 'Nowa zmiana');
    await userEvent.click(within(okno).getByRole('button', { name: 'Zapisz' }));
    expect(await screen.findByText('Nowa zmiana')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // 0:30 w Warszawie to jeszcze poprzednia doba w UTC.
    expect(baza.zapisy).toEqual([['zmiany_ustawien', 'insert', {
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      household_id: 'h1', od: '2026-10-04T22:30:00.000Z', do: null, kategoria: 'krzywa', opis: 'Nowa zmiana', wynik: null,
    }]]);
    unmount();
    renderuj('prad-pompa');
    const znaczniki = within(await screen.findByRole('list', { name: 'Zmiany ustawień na wykresie' })).getAllByRole('listitem');
    expect(znaczniki.map(tekst)).toEqual([
      '1. 05.10.2026 Nowa zmiana', '2. 10.11.2026 Krzywa grzewcza niżej o 2°C', '3. 15.12.2026 Obniżenie nocne o 1°C, 22:00–5:00',
    ]);
  });
});

describe('Dziennik', () => {
  it('efekt, zastrzeżenia i pusta lista', async () => {
    const { unmount } = renderuj('prad-dziennik');
    const wpis = (opis) => tekst(screen.getByText(opis).closest('li'));
    await screen.findByText('Krzywa grzewcza niżej o 2°C');
    expect(wpis('Krzywa grzewcza niżej o 2°C')).toContain('-9,6%');
    expect(wpis('Obniżenie nocne o 1°C, 22:00–5:00')).toMatch(/15.12.2026 – nadal.*za mało danych.*14 przed zmianą i 3 po niej/);
    expect(wpis('CWU raz na dobę, w południe')).toContain('inne zmiany (1)');
    unmount();
    baza.wiersze.zmiany_ustawien = [];
    renderuj('prad-dziennik');
    expect(await screen.findByText(/Nie ma jeszcze wpisów/)).toBeInTheDocument();
  });

  it('edycja: wartości w czasie warszawskim, koniec przed początkiem odrzucony', async () => {
    renderuj('prad-dziennik');
    await userEvent.click(await screen.findByRole('button', { name: 'Edytuj: CWU raz na dobę, w południe' }));
    const okno = screen.getByRole('dialog');
    expect(within(okno).getByLabelText('Od kiedy')).toHaveValue('2026-01-20T12:00');
    fireEvent.change(within(okno).getByLabelText(/^Do kiedy/), { target: { value: '2026-01-20T12:00' } });
    await userEvent.click(within(okno).getByRole('button', { name: 'Zapisz' }));
    expect(within(okno).getByRole('alert')).toHaveTextContent('Koniec musi być później');
    expect(baza.zapisy).toEqual([]);
  });
});

describe('Taryfy i faktury', () => {
  const otworz = async (przycisk) => {
    renderuj('prad-taryfy');
    await userEvent.click(await screen.findByRole('button', { name: przycisk }));
    return within(screen.getByRole('dialog'));
  };

  it('korekta z minusem i przecinkiem trafia do kosztu swojego okresu', async () => {
    const okno = await otworz('Dodaj fakturę');
    await userEvent.selectOptions(okno.getByLabelText('Rodzaj'), 'korekta');
    for (const [pole, value] of [['Okres od', '2026-10-01'], ['Okres do', '2026-10-31']]) fireEvent.change(okno.getByLabelText(new RegExp(`^${pole}`)), { target: { value } });
    await userEvent.type(okno.getByLabelText(/^Kwota brutto/), '-10,50');
    await userEvent.click(okno.getByRole('button', { name: 'Zapisz' }));
    const okres = (await screen.findByText('84,50 zł', { normalizer: (t) => t.replace(/\s/g, ' ') })).closest('li');
    expect(okres).toHaveTextContent('dokumenty: 2');
    expect(baza.zapisy[0][2]).toMatchObject({ typ: 'korekta', kwota_brutto: -10.5, numer: null, zuzycie_kwh: null, data_wystawienia: DZIS });
  });

  it('prognoza jest na liście z oznaczeniem, poza kosztem okresu', async () => {
    baza.wiersze.faktury = [...baza.wiersze.faktury, { id: 'p', typ: 'prognoza', numer: 'P1', data_wystawienia: '2026-10-05', okres_od: '2026-10-01', okres_do: '2026-10-31', kwota_brutto: 500 }];
    renderuj('prad-taryfy');
    const okres = (await screen.findAllByText(/01.10.2026/))[0].closest('li');
    expect(tekst(okres)).toContain('dokumenty: 195,00 zł');
    const prognozy = screen.getByRole('heading', { name: 'Prognozy, nie wchodzą do kosztów' }).nextElementSibling;
    expect(tekst(prognozy)).toContain('Prognoza P1 01.10.2026 – 31.10.2026');
  });

  it('walidacja faktury i taryfy przed zapisem', async () => {
    const okno = await otworz('Dodaj taryfę');
    const zapisz = () => userEvent.click(okno.getByRole('button', { name: 'Zapisz' }));
    await zapisz();
    expect(okno.getByRole('alert')).toHaveTextContent('Uzupełnij pole „Nazwa taryfy”');
    await userEvent.type(okno.getByLabelText(/^Nazwa taryfy/), 'X');
    await userEvent.type(okno.getByLabelText(/^Cena brutto/), 'abc');
    await zapisz();
    expect(okno.getByRole('alert')).toHaveTextContent('wpisz liczbę');
    await userEvent.clear(okno.getByLabelText(/^Cena brutto/));
    await userEvent.type(okno.getByLabelText(/^Cena brutto/), '1,1');
    await userEvent.type(okno.getByLabelText(/^Limit/), '2000');
    await zapisz();
    expect(okno.getByRole('alert')).toHaveTextContent('Limit i cenę ponad limit podaj razem');
    expect(baza.zapisy).toEqual([]);
  });

  it('nakładające się taryfy: komunikat z bazy po polsku, wpisane dane zostają', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    baza.bladZapisu = { code: '23P01', message: 'conflicting key value' };
    const okno = await otworz(/^Edytuj: PRZYKŁAD od 01.01.2025/);
    fireEvent.change(okno.getByLabelText(/^Obowiązuje do/), { target: { value: '2027-12-31' } });
    await userEvent.click(okno.getByRole('button', { name: 'Zapisz' }));
    expect(await okno.findByRole('alert')).toHaveTextContent('nakłada się na inną taryfę');
    expect(okno.getByLabelText(/^Cena brutto/)).toHaveValue('0,95');
  });

  it('usunięcie wymaga potwierdzenia', async () => {
    const okno = await otworz(/^Edytuj: PRZYKŁAD od 01.01.2024/);
    await userEvent.click(okno.getByRole('button', { name: 'Usuń' }));
    expect(baza.zapisy).toEqual([]);
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Usunąć ten wpis?' })).getByRole('button', { name: 'Usuń' }));
    expect(await screen.findByText('Wpis usunięty')).toBeInTheDocument();
    expect(baza.zapisy).toEqual([['taryfy', 'delete']]);
  });
});

describe('formularz wpisu', () => {
  const EDYTUJ = 'Edytuj: CWU raz na dobę, w południe';
  const otworz = async (widok, przycisk) => {
    renderuj(widok);
    await userEvent.click(await screen.findByRole('button', { name: przycisk }));
    return within(screen.getByRole('dialog'));
  };
  const zapisz = (okno) => userEvent.click(okno.getByRole('button', { name: 'Zapisz' }));
  const wpisz = (okno, pole, value) => fireEvent.change(okno.getByLabelText(pole), { target: { value } });
  const ocen = (okno, tresc = 'Lepiej') => wpisz(okno, /^Ocena/, tresc);
  const zgub = (tak) => { baza.zgubOdpowiedz = tak; vi.spyOn(console, 'warn').mockImplementation(() => {}); };
  const blad = (kod) => { baza.bladZapisu = { code: kod, message: 'x' }; vi.spyOn(console, 'warn').mockImplementation(() => {}); };
  const wstrzymaj = () => { let pusc; baza.wstrzymaj = new Promise((ok) => { pusc = ok; }); return () => act(async () => pusc()); };

  it('niedokończona data nie zapisuje się jako pusta', async () => {
    const okno = await otworz('prad-dziennik', EDYTUJ);
    const pole = okno.getByLabelText(/^Do kiedy/);
    fireEvent.change(pole, { target: { value: '' } });
    Object.defineProperty(pole, 'validity', { value: { badInput: true } });
    await zapisz(okno);
    expect(okno.getByRole('alert')).toHaveTextContent('Dokończ datę w polu „Do kiedy”');
    expect(baza.zapisy).toEqual([]);
  });

  it('daty spoza lat 2000–2100 są odrzucone', async () => {
    const okno = await otworz('prad-taryfy', 'Dodaj fakturę');
    for (const rok of ['0202', '1999', '2101']) {
      fireEvent.change(okno.getByLabelText('Data wystawienia'), { target: { value: `${rok}-01-01` } });
      await zapisz(okno);
      expect(okno.getByRole('alert')).toHaveTextContent('podaj datę z lat 2000–2100');
    }
    expect(baza.zapisy).toEqual([]);
  });

  it('edycja nie wysyła nietkniętych dat, a wyczyszczoną tak', async () => {
    const okno = await otworz('prad-dziennik', EDYTUJ);
    fireEvent.change(okno.getByLabelText(/^Do kiedy/), { target: { value: '' } });
    await zapisz(okno);
    await screen.findByText('Zmiany zapisane');
    expect(baza.zapisy).toEqual([['zmiany_ustawien', 'update', { do: null }]]);
  });

  it('w trakcie zapisu przyciski są zablokowane, Escape i tło nie zamykają', async () => {
    const pusc = wstrzymaj();
    const okno = await otworz('prad-dziennik', EDYTUJ);
    await ocen(okno);
    await zapisz(okno);
    for (const nazwa of ['Usuń', 'Anuluj', 'Zapisywanie…']) expect(okno.getByRole('button', { name: nazwa })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await pusc();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(baza.zapisy).toHaveLength(1);
  });

  it('„wstecz" w trakcie zapisu: zakończony zapis nie zamyka okna otwartego później', async () => {
    const pusc = wstrzymaj();
    const okno = await otworz('prad-dziennik', EDYTUJ);
    await ocen(okno);
    await zapisz(okno);
    act(() => { window.history.back(); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Dodaj' }));
    await userEvent.type(screen.getByLabelText('Co zmieniono'), 'Nowy tekst');
    await pusc();
    expect(await screen.findByText('Zmiany zapisane')).toBeInTheDocument();
    expect(screen.getByLabelText('Co zmieniono')).toHaveValue('Nowy tekst');
  });

  it.each([
    ['23514', /^Baza odrzuciła te wartości/], ['22008', /^Baza odrzuciła te wartości/], [undefined, /Sprawdź połączenie/],
    ['23505', /Jest już dokument bez numeru z tą datą i okresem/], ['42501', /^Nie udało się zapisać\. /],
  ])('błąd zapisu %s ma właściwy komunikat', async (kod, tresc) => {
    blad(kod);
    const okno = await otworz('prad-taryfy', 'Dodaj fakturę');
    await zapisz(okno);
    expect((await okno.findByRole('alert')).textContent).toMatch(tresc);
    expect(okno.getByRole('button', { name: 'Zapisz' })).toBeEnabled();
  });

  it.each([['udany', null], ['nieudany', { code: '23514', message: 'x' }]])('zmiana konta w trakcie: %s zapis nie pokazuje komunikatu następnej osobie', async (_, wynik) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ustawBiezacego('A');
    try {
      const pusc = wstrzymaj();
      baza.bladZapisu = wynik;
      const okno = await otworz('prad-dziennik', EDYTUJ);
      await ocen(okno);
      await zapisz(okno);
      ustawBiezacego('B');
      await pusc();
      expect(screen.queryByText('Zmiany zapisane')).not.toBeInTheDocument();
      expect(screen.queryByText(/^Baza odrzuciła/)).not.toBeInTheDocument();
    } finally {
      ustawBiezacego(undefined);
    }
  });

  it('po powtórzonym numerze lista się odświeża, a okno zostaje', async () => {
    blad('23505');
    const okno = await otworz('prad-taryfy', 'Dodaj fakturę');
    await userEvent.type(okno.getByLabelText(/^Numer/), 'N1');
    baza.wiersze.faktury = [{ id: 'n', typ: 'nota', numer: 'N1', data_wystawienia: '2026-11-30', okres_od: '2026-11-01', okres_do: '2026-11-30', kwota_brutto: 7 }];
    await zapisz(okno);
    expect(await okno.findByRole('alert')).toHaveTextContent('Dokument z tym numerem już jest');
    expect(await screen.findByText(/01.11.2026/)).toBeInTheDocument();
    expect(okno.getByLabelText(/^Numer/)).toHaveValue('N1');
  });

  it('po limicie czasu wynik jest nieznany: lista się odświeża i pokazuje, co się zapisało', async () => {
    blad('LIMIT_CZASU');
    const okno = await otworz('prad-taryfy', 'Dodaj fakturę');
    await userEvent.type(okno.getByLabelText(/^Numer/), 'N1');
    baza.wiersze.faktury = [{ id: 'n', typ: 'nota', numer: 'N1', data_wystawienia: '2026-11-30', okres_od: '2026-11-01', okres_do: '2026-11-30', kwota_brutto: 7 }];
    await zapisz(okno);
    expect(await okno.findByRole('alert')).toHaveTextContent('nie wiadomo, czy zmiana dotarła');
    expect(await screen.findByText(/01.11.2026/)).toBeInTheDocument();
  });

  it('edycja wysyła tylko zmienione pole, liczba zapisana inaczej to nie zmiana', async () => {
    const okno = await otworz('prad-taryfy', /^Edytuj: PRZYKŁAD od 01.01.2025/);
    wpisz(okno, /^Cena brutto/, '0,950');
    wpisz(okno, /^Uwagi/, 'Nowa uwaga');
    await zapisz(okno);
    await screen.findByText('Zmiany zapisane');
    expect(baza.zapisy).toEqual([['taryfy', 'update', { uwagi: 'Nowa uwaga' }]]);
  });

  it('edycja bez zmian niczego nie wysyła', async () => {
    const okno = await otworz('prad-dziennik', EDYTUJ);
    ocen(okno);
    ocen(okno, '  ');
    await zapisz(okno);
    expect(await screen.findByText('Nic nie zmieniono')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(baza.zapisy).toEqual([]);
  });

  it('zgubiona odpowiedź przy edycji: pole przywrócone do początkowego też się wysyła', async () => {
    const okno = await otworz('prad-dziennik', EDYTUJ);
    zgub(true);
    ocen(okno);
    await zapisz(okno);
    expect(await okno.findByRole('alert')).toHaveTextContent('nie wiadomo, czy zmiana dotarła');
    zgub(false);
    ocen(okno, '');
    await zapisz(okno);
    await screen.findByText('Zmiany zapisane');
    expect(baza.zapisy[1]).toEqual(['zmiany_ustawien', 'update', { wynik: null }]);
  });

  const FAKTURA = { id: 'f', typ: 'rozliczeniowa', numer: 'N1', data_wystawienia: '2026-11-30', okres_od: '2026-11-01', okres_do: '2026-11-30', kwota_brutto: 7 };
  it.each([
    ['bez zmian obok zapisuje samą zmianę', '2026-11-01', 'Zmiany zapisane'],
    ['gdy obok usunięto okres, nie zostawia połowy', null, 'zmieniono albo usunięto na innym urządzeniu'],
  ])('jedna data okresu: %s', async (_, okresOd, komunikat) => {
    baza.wiersze.faktury = [FAKTURA];
    const okno = await otworz('prad-taryfy', 'Edytuj: Faktura N1');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    baza.wiersze.faktury = [{ ...FAKTURA, okres_od: okresOd, okres_do: okresOd && FAKTURA.okres_do }];
    wpisz(okno, /^Okres do/, '2026-11-29');
    await zapisz(okno);
    expect(await screen.findByText(new RegExp(komunikat))).toBeInTheDocument();
    expect(baza.wiersze.faktury[0].okres_do).toBe(okresOd && '2026-11-29');
  });

  // Lista po zapisie jeszcze się nie odświeżyła albo już się nie odświeży (#269).
  it.each([['trwa', { wisi: true }], ['nie powiodło się', { blad: 'x' }]])('ponowne otwarcie, gdy odświeżanie listy %s: widać zapisane wartości i można je zmienić', async (_, { wisi, blad: bladOdczytu }) => {
    baza.wiersze.faktury = [FAKTURA];
    const okno = await otworz('prad-taryfy', 'Edytuj: Faktura N1');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    wpisz(okno, /^Okres do/, '2026-12-05');
    baza.blad = bladOdczytu;
    if (wisi) baza.odczyt = new Promise(() => {});
    await zapisz(okno);
    await screen.findByText('Zmiany zapisane');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Edytuj: Faktura N1' }));
    const drugie = within(screen.getByRole('dialog'));
    expect(drugie.getByLabelText(/^Okres do/)).toHaveValue('2026-12-05');
    wpisz(drugie, /^Okres od/, '2026-11-03');
    await zapisz(drugie);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(baza.wiersze.faktury).toEqual([{ ...FAKTURA, okres_od: '2026-11-03', okres_do: '2026-12-05' }]);
  });

  it('dziennik i taryfy też pokazują zapisane wartości bez odświeżenia (#269)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let okno = await otworz('prad-dziennik', EDYTUJ);
    wpisz(okno, 'Od kiedy', '2026-01-22T09:30');
    baza.blad = 'x';
    await zapisz(okno);
    await screen.findByText('Zmiany zapisane');
    const wpis = (await screen.findByText(/22.01.2026, 09:30/)).closest('li');
    expect(wpis).not.toHaveTextContent('Ogrzewanie'); // efekt liczono dla starej daty
    await userEvent.click(within(wpis).getByRole('button', { name: EDYTUJ }));
    expect(screen.getByLabelText('Od kiedy')).toHaveValue('2026-01-22T09:30');
    cleanup();

    baza.blad = null;
    okno = await otworz('prad-taryfy', /^Edytuj: PRZYKŁAD od 01.01.2025/);
    wpisz(okno, /^Uwagi/, 'Nowa uwaga');
    baza.blad = 'x';
    await zapisz(okno);
    expect(await screen.findByText('Nowa uwaga')).toBeInTheDocument();
  });

  const nowaFaktura = async () => {
    baza.wiersze.faktury = [];
    const okno = await otworz('prad-taryfy', 'Dodaj fakturę');
    wpisz(okno, /^Numer/, 'N1');
    wpisz(okno, /^Kwota/, '100');
    zgub(true);
    await zapisz(okno);
    await okno.findByRole('alert');
    zgub(false);
    return okno;
  };

  it('zgubiona odpowiedź przy dodaniu: ponowienie to sukces i jeden wpis', async () => {
    await zapisz(await nowaFaktura());
    expect(await screen.findByText('Wpis dodany')).toBeInTheDocument();
    expect(baza.wiersze.faktury).toHaveLength(1);
    expect(baza.zapisy).toHaveLength(1);
  });

  it('zgubiona odpowiedź i poprawka przed ponowieniem: zostaje ostatnia wersja', async () => {
    const okno = await nowaFaktura();
    wpisz(okno, /^Kwota/, '120');
    await zapisz(okno);
    await screen.findByText('Wpis dodany');
    expect(baza.wiersze.faktury).toEqual([expect.objectContaining({ numer: 'N1', kwota_brutto: 120 })]);
    expect(baza.zapisy[1]).toEqual(['faktury', 'update', { kwota_brutto: 120 }]);
  });

  it('dwie zgubione odpowiedzi: komunikat nie zgaduje, a trzecia próba kończy się sukcesem', async () => {
    const okno = await nowaFaktura();
    wpisz(okno, /^Kwota/, '120');
    zgub(true);
    await zapisz(okno);
    await waitFor(() => expect(baza.zapisy).toHaveLength(2));
    expect((await okno.findByRole('alert')).textContent).toBe('Połączenie zostało przerwane i nie wiadomo, czy zmiana dotarła. Sprawdź połączenie i spróbuj ponownie.');
    zgub(false);
    await zapisz(okno);
    await screen.findByText('Wpis dodany');
    expect(baza.wiersze.faktury).toEqual([expect.objectContaining({ kwota_brutto: 120 })]);
  });

  it('usunięcie ze zgubioną odpowiedzią: wynik nieznany', async () => {
    const okno = await otworz('prad-dziennik', EDYTUJ);
    zgub(true);
    await userEvent.click(okno.getByRole('button', { name: 'Usuń' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Usunąć ten wpis?' })).getByRole('button', { name: 'Usuń' }));
    expect(await okno.findByRole('alert')).toHaveTextContent('nie wiadomo, czy zmiana dotarła. Sprawdź połączenie');
  });

  it('zmiana samej kwoty nie zależy od okresu zmienionego obok', async () => {
    baza.wiersze.faktury = [FAKTURA];
    const okno = await otworz('prad-taryfy', 'Edytuj: Faktura N1');
    baza.wiersze.faktury = [{ ...FAKTURA, okres_od: null, okres_do: null }];
    wpisz(okno, /^Kwota/, '9');
    await zapisz(okno);
    await screen.findByText('Zmiany zapisane');
    expect(baza.wiersze.faktury).toEqual([{ ...FAKTURA, okres_od: null, okres_do: null, kwota_brutto: 9 }]);
  });

  it('odrzucona poprawka po zgubionej odpowiedzi: komunikat mówi, co jest zapisane', async () => {
    const okno = await nowaFaktura();
    wpisz(okno, /^Kwota/, '120');
    baza.bladZapisu = { code: '22003', message: 'x' };
    await zapisz(okno);
    expect(await okno.findByText(/Kwota lub zużycie są za duże. Zapisana jest wcześniejsza wersja/)).toBeInTheDocument();
  });

  it('okno zamknięte „wstecz" i zerwane połączenie: rada, żeby sprawdzić listę', async () => {
    const pusc = wstrzymaj();
    const okno = await otworz('prad-dziennik', EDYTUJ);
    zgub(true);
    ocen(okno);
    await zapisz(okno);
    act(() => { window.history.back(); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await pusc();
    expect(await screen.findByText(/nie wiadomo, czy zmiana dotarła. Sprawdź listę/)).toBeInTheDocument();
  });

  it('po usunięciu fokus trafia na „Dodaj"', async () => {
    const okno = await otworz('prad-dziennik', EDYTUJ);
    await userEvent.click(okno.getByRole('button', { name: 'Usuń' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Usunąć ten wpis?' })).getByRole('button', { name: 'Usuń' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dodaj' })).toHaveFocus());
  });

  it('parametry wpisu są widoczne, ale nie w formularzu', async () => {
    const okno = await otworz('prad-dziennik', 'Edytuj: Obniżenie nocne o 1°C, 22:00–5:00');
    expect(screen.getByText('Parametry: obnizenie_k: 1, godziny: 22-5')).toBeInTheDocument();
    expect(okno.queryByText(/Parametry/)).not.toBeInTheDocument();
  });
});

it('Pompa: wpis późniejszy niż dane czeka na synchronizację, tylko w ostatnim sezonie', async () => {
  baza.wiersze.zmiany_ustawien = [{ id: 'x', od: '2026-12-19T12:00:00Z', do: null, kategoria: 'inne', opis: 'Świeża zmiana' }];
  renderuj('prad-pompa');
  expect(await screen.findByText('Pojawi się po synchronizacji danych: 19.12.2026 Świeża zmiana.')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '2025/26' }));
  expect(screen.queryByText(/Pojawi się po synchronizacji/)).not.toBeInTheDocument();
});
