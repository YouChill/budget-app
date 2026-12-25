import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { DZIS, modelZwrotu, odpowiedziBazy } from '../../../test/atrapaEnergii';

// Prawdziwy serwis i widoki, atrapa dopiero w miejscu klienta Supabase.
const baza = vi.hoisted(() => ({ wiersze: {}, blad: null }));
vi.mock('../../../lib/supabase', async () => {
  const { mockSupabase } = await import('../../../test/mocks/supabase');
  const odpowiedz = async (nazwa) => (baza.blad
    ? { data: null, error: { message: baza.blad } }
    : { data: baza.wiersze[nazwa] ?? [], error: null, count: baza.wiersze[nazwa]?.length ?? 0 });
  const zapytanie = (nazwa) => {
    const q = { then: (ok, zle) => odpowiedz(nazwa).then(ok, zle) };
    for (const m of ['select', 'eq', 'gte', 'order', 'limit', 'range']) q[m] = () => q;
    return q;
  };
  return mockSupabase({ from: zapytanie, rpc: odpowiedz });
});
vi.mock('../../../services/api', async (oryginal) => ({ ...(await oryginal()), getUserProfile: async () => ({ household_id: 'h1' }) }));

import Prad from '../Prad';

const renderuj = (widok, adres = '/') => render(<MemoryRouter initialEntries={[adres]}><Prad widok={widok} /></MemoryRouter>);
const tekst = (el) => el.textContent.replace(/\s+/g, ' ');
const kafelek = async (tytul) => tekst((await screen.findByText(tytul)).parentElement);
const zModelem = (opcje) => {
  const { model, podsumowanie } = modelZwrotu(opcje);
  baza.wiersze = { ...odpowiedziBazy(), model_zwrotu: model, model_zwrotu_podsumowanie: [podsumowanie] };
};

beforeEach(() => {
  baza.wiersze = odpowiedziBazy();
  baza.blad = null;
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
    expect(within(nav).getAllByRole('link').map(l => l.getAttribute('href'))).toEqual(['/prad/zuzycie']);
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

describe.each(['prad-pulpit', 'prad-zuzycie', 'prad-wydajnosc'])('%s: stany', (widok) => {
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
