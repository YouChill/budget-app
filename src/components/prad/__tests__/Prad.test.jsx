import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { DZIS, modelZwrotu, odpowiedziBazy } from '../../../test/atrapaEnergii';

// Prawdziwy serwis i widoki, atrapa dopiero w miejscu klienta Supabase.
const baza = vi.hoisted(() => ({ wiersze: {}, blad: null, bladZapisu: null, zapisy: [] }));
vi.mock('../../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../../test/mocks/supabase');
  const odpowiedz = async (nazwa) => (baza.blad
    ? { data: null, error: { message: baza.blad } }
    : { data: baza.wiersze[nazwa] ?? [], error: null, count: baza.wiersze[nazwa]?.length ?? 0 });
  const zapiszDoBazy = async (nazwa, zapis) => {
    if (baza.bladZapisu) return { data: null, error: baza.bladZapisu };
    baza.zapisy.push([nazwa, ...zapis]);
    if (zapis[0] === 'insert') baza.wiersze[nazwa] = [{ id: 'nowy', ...zapis[1] }, ...baza.wiersze[nazwa]];
    return { data: [{ id: 'nowy' }], error: null };
  };
  const zapytanie = (nazwa) => {
    let zapis = null;
    const q = {
      then: (ok, zle) => (zapis ? zapiszDoBazy(nazwa, zapis) : odpowiedz(nazwa)).then(ok, zle),
      insert: (rekord) => { zapis = ['insert', rekord]; return q; },
      update: (rekord) => { zapis = ['update', rekord]; return q; },
      delete: () => { zapis = ['delete']; return q; },
    };
    for (const m of ['select', 'eq', 'gte', 'order', 'limit', 'range']) q[m] = () => q;
    return q;
  };
  return mockSupabase({ from: zapytanie, rpc: odpowiedz });
});
vi.mock('../../../services/api', async (oryginal) => ({ ...(await oryginal()), getUserProfile: async () => ({ household_id: 'h1' }) }));

import { ToastProvider } from '../../../contexts/ToastContext';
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
  baza.zapisy = [];
  vi.useFakeTimers({ now: new Date(`${DZIS}T12:00:00Z`), toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); });

describe('Pulpit', () => {
  it('kafelki pokazują wynik modelu zwrotu', async () => {
    renderuj('prad-pulpit');
    expect(await kafelek('Zwrot inwestycji')).toBe('Zwrot inwestycjipaździernik 2030prognoza, po 9,8 roku');
    expect(await kafelek('Zostało do zwrotu')).toBe('Zostało do zwrotu36 800 złstan na koniec 2025');
    expect(await kafelek('IRR')).toBe('IRR6,7%rocznie, z prognozą do 2035');
    expect(await kafelek('Oszczędność roczna')).toContain('7 067 zł');
  });

  it('data zwrotu minęła, rok zwrotu niepełny: „Zwróciła się" z prognozą i zysk', async () => {
    zModelem({ koszt: 31000 });
    renderuj('prad-pulpit');
    expect(await kafelek('Zwrot inwestycji')).toMatch(/^Zwrot inwestycjiZwróciła się: lipiec 2026prognoza, po/);
    expect(await kafelek('Zysk po zwrocie')).toBe('Zysk po zwrocie3 480 złna koniec 2026, prognoza');
    expect(screen.queryByText('Zostało do zwrotu')).not.toBeInTheDocument();
  });

  it('rok zwrotu z pełnymi danymi: bez dopisku „prognoza"', async () => {
    zModelem({ koszt: 25000 });
    renderuj('prad-pulpit');
    expect(await kafelek('Zwrot inwestycji')).toMatch(/Zwróciła się: wrzesień 2025po 4,7 roku$/);
  });

  it('brak zwrotu do horyzontu i luka w cenach nie udają daty ani zera', async () => {
    zModelem({ koszt: 900000 });
    const { unmount } = renderuj('prad-pulpit');
    expect(await kafelek('Zwrot inwestycji')).toContain('po 2035 roku');
    unmount();
    const { model, podsumowanie } = modelZwrotu();
    baza.wiersze.model_zwrotu = model.map(w => ({ ...w, oszczednosc: null, skumulowana: null, pozostalo: null }));
    baza.wiersze.model_zwrotu_podsumowanie = [{ ...podsumowanie, data_zwrotu: null, pozostalo: null, oszczednosc_roczna: null, przeplywy: [-1, null] }];
    renderuj('prad-pulpit');
    expect(await kafelek('Zwrot inwestycji')).toContain('—brakuje ceny');
    for (const nazwa of ['Zostało do zwrotu', 'IRR', 'Oszczędność roczna']) expect(await kafelek(nazwa)).toContain(`${nazwa}—`);
  });

  it('nieświeże źródła przypominają o synchronizacji', async () => {
    renderuj('prad-pulpit');
    expect(await screen.findByText(/Brak danych z ostatnich 14 dni: Pogoda\./)).toBeInTheDocument();
  });

  it('wejście na telefonie do widoków spoza dolnego paska', async () => {
    renderuj('prad-pulpit');
    const nav = await screen.findByRole('navigation', { name: 'Pozostałe widoki modułu Prąd' });
    expect(within(nav).getAllByRole('link').map(l => l.getAttribute('href'))).toEqual(['/prad/zuzycie', '/prad/pompa', '/prad/dziennik', '/prad/taryfy']);
  });

  it('są odczyty, brak inwestycji: instrukcja zamiast kafelków, reszta działa', async () => {
    baza.wiersze.model_zwrotu = [];
    baza.wiersze.model_zwrotu_podsumowanie = [];
    renderuj('prad-pulpit');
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

describe('Wydajność', () => {
  it('produkcja i oddanie na osobnych wykresach, sezon z pełną produkcją tylko w pierwszym', async () => {
    renderuj('prad-wydajnosc');
    const karta = async (tytul) => (await screen.findByRole('heading', { name: tytul })).closest('section');
    const produkcja = await karta('Fotowoltaika: produkcja na nasłonecznienie');
    expect(within(produkcja).getAllByRole('row').slice(1).map(w => w.cells[0].textContent)).toEqual(['2023/246 z 12 mies.', '2022/23', '2021/228 z 12 mies.', '2020/211 z 12 mies.']);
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

describe.each(['prad-pulpit', 'prad-zuzycie', 'prad-wydajnosc', 'prad-pompa'])('%s: stany', (widok) => {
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
