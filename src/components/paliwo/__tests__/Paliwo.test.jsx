import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/supabase', () => ({ supabase: {}, db: {} }));
vi.mock('../../../services/paliwo', () => ({
  getPaliwo: vi.fn(), dodajAuto: vi.fn(), zmienAuto: vi.fn(), usunAuto: vi.fn(), dodajTankowanie: vi.fn(), zmienTankowanie: vi.fn(), usunTankowanie: vi.fn(),
}));

import * as api from '../../../services/paliwo';
import { ToastProvider } from '../../../contexts/ToastContext';
import { poZmianie } from '../../../lib/zmianyDanych';
import { widokTankowan } from '../../../test/atrapaPaliwa';
import Paliwo from '../Paliwo';
import { ciagMiesiecy, kosztKm, kosztNiepelny, ostrzezenia, srednieSpalanie, szacowaneSpalanie, odNajnowszych } from '../obliczenia';

const auto = (id, nazwa, inne = {}) => ({ id, nazwa, paliwo: 'benzyna', aktywne_do: null, kolejnosc: 1, ...inne });
const A = auto('a', 'Auto A');
const t = (id, data, litry, przebieg_km, inne = {}) => ({ id, auto_id: 'a', data, litry, przebieg_km, do_pelna: true, ...inne });
const zWydatkiem = (kwota) => ({ kwota_paragonu: kwota, wydatek_kwota: kwota, transakcja_id: `w${kwota}` });
// 1000 km na 60 l, potem 500 km na 20 + 20 l: 6 i 8 l/100 km.
const WPISY = [
  t('1', '2026-10-01', 50, 10000, zWydatkiem(300)), t('2', '2026-11-01', 60, 11000, zWydatkiem(360)),
  t('3', '2026-11-20', 20, null, { do_pelna: false, kwota_paragonu: 120 }), t('4', '2026-12-05', 20, 11500, { kwota_paragonu: 121 }),
];
const TANKOWANIA = widokTankowan(WPISY).toReversed();
const miesiac = (m, koszt, inne = {}) => ({
  miesiac: m, koszt_wydatkow: koszt, liczba_wydatkow: 1, wydatki_bez_tankowania: 0, litry: null, liczba_tankowan: 0, tankowania_bez_wydatku: 0, spalanie_l_100km: null, koszt_km: null, ...inne,
});
const MIESIACE = [miesiac('2026-10-01', 300), miesiac('2026-12-01', 45)];
const ustaw = (inne = {}) => api.getPaliwo.mockResolvedValue({ auta: [A], tankowania: TANKOWANIA, miesiace: MIESIACE, osoby: ['Osoba A', 'Osoba B'], ...inne });

const user = userEvent.setup({ advanceTimers: () => {} });
const renderuj = () => render(<ToastProvider><Paliwo /></ToastProvider>);
const tekst = (el) => el.textContent.replace(/\s+/g, ' ');
const kafelek = async (tytul) => tekst((await screen.findByText(tytul, { selector: 'p' })).parentElement);
const okno = () => within(screen.getByRole('dialog'));
const nowe = async () => { renderuj(); await user.click(await screen.findByRole('button', { name: 'Dodaj tankowanie' })); };
const wpisz = async (etykieta, wartosc) => {
  const pole = okno().getByLabelText(etykieta);
  await user.clear(pole);
  await user.type(pole, wartosc);
};
const zapisz = () => user.click(okno().getByRole('button', { name: 'Zapisz' }));
const zamkniete = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-20T12:00:00Z'), toFake: ['Date'] });
  for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue();
  ustaw();
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await new Promise(r => setTimeout(r, 20)); // popstate po zamkniętym oknie
});

describe('obliczenia', () => {
  it('średnie spalanie ważone dystansem, koszt km tylko z odcinków z wydatkami', () => {
    expect(srednieSpalanie(TANKOWANIA)).toBeCloseTo((100 * 100) / 1500);
    expect(kosztKm(TANKOWANIA)).toBeCloseTo(0.36);
    expect([srednieSpalanie([]), kosztKm(TANKOWANIA.slice(0, 2))]).toEqual([null, null]);
  });

  it('miesiące bez wpisu uzupełnione do bieżącego', () => {
    expect(ciagMiesiecy(MIESIACE, '2027-01-01').map(m => [m.miesiac, m.koszt_wydatkow])).toEqual([['2026-10-01', 300], ['2026-11-01', 0], ['2026-12-01', 45], ['2027-01-01', 0]]);
    expect(ciagMiesiecy([], '2027-01-01')).toEqual([]);
  });

  it('koszt niepełny dopiero, gdy tankowań bez wydatku jest więcej niż wydatków bez tankowania', () => {
    const m = (tankowania_bez_wydatku, wydatki_bez_tankowania) => kosztNiepelny({ tankowania_bez_wydatku, wydatki_bez_tankowania });
    expect([m(1, 0), m(1, 1), m(0, 1), kosztNiepelny(undefined)]).toEqual([true, false, false, false]);
  });

  const wpis = (inne) => ({ auto_id: 'a', data: '2026-12-15', litry: 35, kwota_paragonu: null, przebieg_km: 12000, do_pelna: true, pominieto_poprzednie: false, ...inne });
  it('szacowane spalanie jak w widoku: litry częściowych wchodzą do odcinka', () => {
    expect(szacowaneSpalanie(wpis(), TANKOWANIA)).toBe(7);
    // Edycja ostatniego: odcinek od 1.11 z tankowaniem częściowym.
    expect(szacowaneSpalanie(wpis({ id: '4', data: '2026-12-05', litry: 20, przebieg_km: 11500 }), TANKOWANIA)).toBe(8);
    for (const inne of [{ do_pelna: false }, { przebieg_km: null }, { pominieto_poprzednie: true }, { przebieg_km: 11500 }, { auto_id: 'b' }]) {
      expect(szacowaneSpalanie(wpis(inne), TANKOWANIA)).toBeNull();
    }
  });

  it.each([
    ['zwykłe', {}, []],
    ['niższy przebieg', { przebieg_km: 11400 }, [/niższy niż przy tankowaniu z 05\.12\.2026 \(11.500 km\)/]],
    ['wsteczna data, za wysoki przebieg', { data: '2026-10-15', przebieg_km: 11200, litry: 70 }, [/wyższy niż przy późniejszym tankowaniu z 01\.11\.2026/]],
    ['cena', { kwota_paragonu: 350 }, [/Nietypowa cena: 10,00 zł\/l, a 05\.12\.2026 było 6,05 zł\/l/]],
    ['za małe spalanie', { przebieg_km: 13500 }, [/Nietypowe spalanie: 1,8 l\/100 km\. Jeśli po drodze/]],
    ['za duże spalanie', { przebieg_km: 11600 }, [/Nietypowe spalanie: 35,0 l\/100 km\. Sprawdź litry/]],
    ['brak daty', { data: '', przebieg_km: 1 }, []],
    ['inne auto', { auto_id: 'b', przebieg_km: 5 }, []],
  ])('ostrzeżenia: %s', (_, inne, wzory) => {
    const lista = ostrzezenia(wpis(inne), TANKOWANIA);
    expect(lista).toHaveLength(wzory.length);
    wzory.forEach((w, i) => expect(lista[i].replace(/\s/g, ' ')).toMatch(w));
  });

  it('dwa tankowania jednego dnia: kolejność wyznacza licznik', () => {
    expect(ostrzezenia(wpis({ data: '2026-12-05', przebieg_km: 11300, litry: 1, do_pelna: false }), TANKOWANIA)).toEqual([]);
  });
});

describe('kolejność w jednym dniu jak w v_tankowania', () => {
  const o = (id, created_at, przebieg_km, inne) => ({ ...t(id, '2026-12-10', 10, przebieg_km, inne), created_at });
  const ids = (...lista) => odNajnowszych(lista).map(x => x.id).join('');

  it('decyduje licznik, a gdy któregoś brakuje, kolejność zapisu', () => {
    expect(ids(o('a', '1', 10900), o('b', '2', 10500))).toBe('ab');
    expect(ids(o('a', '1', 10900), o('b', '2', 10500), o('c', '3', null))).toBe('cba');
    // Inne auto bez licznika nie zmienia kolejności tego.
    expect(ids(o('a', '1', 10900), o('b', '2', 10500), o('c', '3', null, { auto_id: 'b' }))).toBe('cab');
  });

  it('późniejszy wpis bez licznika nie wchodzi do edytowanego odcinka', () => {
    const lista = [{ ...t('p', '2026-12-01', 30, 10000), created_at: '0' }, o('e', '1', 10500, { litry: 35 }), o('x', '2', null, { do_pelna: false })];
    expect(szacowaneSpalanie(lista[1], lista)).toBe(7);
  });

  it('ekran pokazuje ostatnie spalanie z najwyższego przebiegu', async () => {
    ustaw({ tankowania: [o('b', '2', 10500, { spalanie_l_100km: 7 }), o('a', '1', 10900, { spalanie_l_100km: 7.5 })] });
    renderuj();
    expect(await kafelek('Ostatnie spalanie')).toContain('7,5 l/100 km');
  });
});

describe('ekran', () => {
  it('koszt z wydatków, ostatnie spalanie, koszt kilometra i lista', async () => {
    renderuj();
    expect(await kafelek('Koszt w tym miesiącu')).toContain('45,00 złlistopad 2026: 0,00 zł');
    expect(await kafelek('Ostatnie spalanie')).toContain('8,0 l/100 km05.12.2026');
    expect(await kafelek('Koszt kilometra')).toContain('0,36 zł/km');
    expect(tekst(screen.getByText('20.11.2026').closest('li'))).toMatch(/6,00 zł\/lnie do pełna20,00 l120,00 zł/);
    expect(tekst(screen.getByText('Auto A').closest('li'))).toContain('Średnie spalanie: 6,7 l/100 km');
    expect(screen.queryByText(/może być niepełny/)).not.toBeInTheDocument();
  });

  it('bez auta: koszty z wydatków widać, a zamiast tankowania jest „Dodaj auto”', async () => {
    ustaw({ auta: [], tankowania: [] });
    renderuj();
    expect(await kafelek('Koszt w tym miesiącu')).toContain('45,00 zł');
    expect(screen.queryByRole('button', { name: 'Dodaj tankowanie' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dodaj auto' }));
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('Uzupełnij pole „Nazwa”');
    await wpisz(/^Nazwa/, ' Auto B ');
    api.dodajAuto.mockRejectedValueOnce(new Error('Failed to fetch'));
    await zapisz();
    await okno().findByRole('alert');
    await zapisz();
    await zamkniete();
    const [pierwsze, drugie] = api.dodajAuto.mock.calls;
    expect(drugie.slice(0, 2)).toEqual([pierwsze[0], { nazwa: 'Auto B', paliwo: 'benzyna', kolejnosc: 1 }]);
  });

  it('tankowanie spoza wydatków oznacza koszt jako niepełny; błąd to nie zera', async () => {
    ustaw({ miesiace: [miesiac('2026-12-01', 0, { tankowania_bez_wydatku: 1 })] });
    const { unmount } = renderuj();
    expect(await screen.findByText(/Koszt tego miesiąca może być niepełny/)).toBeInTheDocument();
    unmount();
    api.getPaliwo.mockRejectedValue(new Error('500'));
    renderuj();
    expect(await screen.findByText('Nie udało się wczytać danych o paliwie.')).toBeInTheDocument();
  });
});

describe('tankowanie', () => {
  it('jedno auto: bez pytania o auto, domyślnie dziś, do pełna i bez wydatku', async () => {
    await nowe();
    expect(okno().queryByLabelText('Auto')).not.toBeInTheDocument();
    await wpisz('Litry', '35,5');
    await wpisz(/^Kwota za paliwo/, '220');
    expect(okno().getByText('Cena: 6,20 zł/l')).toBeInTheDocument();
    await wpisz(/^Przebieg/, '12 000');
    await zapisz();
    await zamkniete();
    expect(api.dodajTankowanie.mock.calls[0].slice(1, 3)).toEqual([
      { auto_id: 'a', data: '2026-12-20', litry: 35.5, kwota_paragonu: 220, przebieg_km: 12000, do_pelna: true, pominieto_poprzednie: false, uwagi: null },
      { wydatek: null, cofnijWydatek: null },
    ]);
    expect(api.getPaliwo).toHaveBeenCalledTimes(2);
  });

  it('dwa używane auta: wybór, domyślnie ostatnio tankowane; nieużywanego nie ma', async () => {
    ustaw({ auta: [auto('b', 'Auto B'), A, auto('c', 'Auto C', { aktywne_do: '2026-01-01' })] });
    await nowe();
    const pole = okno().getByLabelText('Auto');
    expect(pole).toHaveValue('a');
    expect([...pole.options].map(o => o.text)).toEqual(['Auto A', 'Auto B']);
  });

  it('dwa auta tego samego dnia: domyślne to zapisane później', async () => {
    const wpis = (auto_id, created_at) => ({ ...t(auto_id, '2026-12-10', 10, 1000), auto_id, created_at });
    ustaw({ auta: [A, auto('b', 'Auto B')], tankowania: [wpis('b', '1'), wpis('a', '2')] });
    await nowe();
    expect(okno().getByLabelText('Auto')).toHaveValue('a');
  });

  it('błędne pola nie wychodzą, nietypowe tylko ostrzegają', async () => {
    await nowe();
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('Uzupełnij pole „Litry”');
    await wpisz('Litry', '0');
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('większą od zera');
    await wpisz('Litry', '30');
    await wpisz(/^Przebieg/, '11.400');
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('pełne kilometry');
    expect(api.dodajTankowanie).not.toHaveBeenCalled();
    await wpisz(/^Przebieg/, '11400');
    expect(okno().getByRole('status')).toHaveTextContent('Przebieg jest niższy');
    await zapisz();
    await zamkniete();
    expect(api.dodajTankowanie).toHaveBeenCalledTimes(1);
  });

  it('z wydatkiem: wymaga kwoty, po błędzie dane i id zostają, a inne widoki się odświeżają', async () => {
    const ogloszone = vi.fn();
    const wypisz = poZmianie(['transakcje'], ogloszone);
    await nowe();
    await wpisz('Litry', '40');
    await user.click(okno().getByRole('checkbox', { name: /^Dodaj też wydatek/ }));
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('uzupełnij pole „Kwota za paliwo”');
    await wpisz('Kwota za paliwo', '250,4');
    await user.selectOptions(okno().getByLabelText(/^Osoba/), 'Osoba B');
    api.dodajTankowanie.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '23514', czesciowo: true }));
    await zapisz();
    expect(await okno().findByRole('alert')).toHaveTextContent('Wydatek jest już zapisany. Ponowienie w tym oknie go nie powtórzy.');
    expect(okno().getByLabelText('Litry')).toHaveValue('40');
    await zapisz();
    await zamkniete();
    const [pierwsze, drugie] = api.dodajTankowanie.mock.calls;
    expect(drugie.slice(0, 3)).toEqual(pierwsze.slice(0, 3));
    expect(drugie[2].wydatek).toMatchObject({ data: '2026-12-20', typ: 'Wydatek', kwota: 250.4, kategoria: 'Transport', podkategoria: 'Paliwo', osoba: 'Osoba B' });
    expect(drugie[2].wydatek.id).not.toBe(drugie[0]);
    expect(ogloszone).toHaveBeenCalledTimes(2);
    wypisz();
  });

  const zWydatkiemDo = async (blad) => {
    await wpisz('Litry', '40');
    await wpisz(/^Kwota za paliwo/, '250');
    await user.click(okno().getByRole('checkbox', { name: /^Dodaj też wydatek/ }));
    if (blad) api.dodajTankowanie.mockRejectedValueOnce(blad);
    await zapisz();
  };
  const zerwane = (inne) => Object.assign(new Error('Failed to fetch'), inne);

  it.each([
    ['wydatek jest, tankowanie nieznane', { czesciowo: true }, /Nie wiadomo, czy zmiana dotarła.*Wydatek jest już zapisany/, /^Wydatek jest już zapisany\. Jeśli tankowania nie ma na liście, wpisz je bez/],
    ['nieznane oba', {}, /Nie wiadomo, czy zmiana dotarła/, /^Nie wiadomo, czy wydatek i tankowanie się zapisały/],
  ])('zerwana sieć, %s: mówi o tym okno, a po „Anuluj” powiadomienie', async (_, inne, wOknie, poZamknieciu) => {
    await nowe();
    await zWydatkiemDo(zerwane(inne));
    expect(await okno().findByRole('alert')).toHaveTextContent(wOknie);
    await user.click(okno().getByRole('button', { name: 'Anuluj' }));
    await zamkniete();
    expect(screen.getByText(poZamknieciu)).toBeInTheDocument();
  });

  it('zerwana próba bez wydatku, potem z wydatkiem: powiadomienie wspomina o wydatku', async () => {
    await nowe();
    await wpisz('Litry', '40');
    api.dodajTankowanie.mockRejectedValueOnce(zerwane());
    await zapisz();
    await okno().findByRole('alert');
    await zWydatkiemDo(zerwane());
    await okno().findByRole('alert');
    await user.click(okno().getByRole('button', { name: 'Anuluj' }));
    expect(await screen.findByText(/^Nie wiadomo, czy wydatek i tankowanie się zapisały/)).toBeInTheDocument();
  });

  it('okno zamknięte przez „wstecz” w trakcie: komunikat nie obiecuje ponowienia', async () => {
    let odrzuc;
    api.dodajTankowanie.mockReturnValueOnce(new Promise((_, r) => { odrzuc = r; }));
    await nowe();
    await zWydatkiemDo();
    window.history.back();
    await zamkniete();
    await act(async () => odrzuc(Object.assign(new Error('x'), { code: '23514', czesciowo: true })));
    expect(screen.getByText(/^Wydatek jest już zapisany\. Jeśli tankowania nie ma na liście/)).toBeInTheDocument();
    expect(screen.queryByText(/nie powtórzy/)).not.toBeInTheDocument();
  });

  it('po udanym ponowieniu i po zwykłym „Anuluj” nie ma ostrzeżenia', async () => {
    await nowe();
    await zWydatkiemDo(zerwane({ czesciowo: true }));
    await okno().findByRole('alert');
    await zapisz();
    await zamkniete();
    await user.click(screen.getByRole('button', { name: 'Dodaj tankowanie' }));
    await user.click(okno().getByRole('button', { name: 'Anuluj' }));
    await zamkniete();
    expect(screen.queryByText(/Wydatek jest już zapisany|Nie wiadomo/)).not.toBeInTheDocument();
  });

  it('data: domyślna według Warszawy, z przyszłości nie przechodzi', async () => {
    vi.setSystemTime(new Date('2026-12-20T23:30:00Z'));
    await nowe();
    expect(okno().getByLabelText('Data')).toHaveValue('2026-12-21');
    await wpisz('Litry', '40');
    await wpisz('Data', '2026-12-22');
    await zapisz();
    expect(okno().getByRole('alert')).toHaveTextContent('Data nie może być z przyszłości.');
    expect(api.dodajTankowanie).not.toHaveBeenCalled();
  });

  it('odznaczenie wydatku po nieudanej próbie cofa tamten wydatek', async () => {
    await nowe();
    await wpisz('Litry', '40');
    await wpisz(/^Kwota za paliwo/, '250');
    await user.click(okno().getByRole('checkbox', { name: /^Dodaj też wydatek/ }));
    api.dodajTankowanie.mockRejectedValueOnce(new Error('Failed to fetch'));
    await zapisz();
    await okno().findByRole('alert');
    await user.click(okno().getByRole('checkbox', { name: /^Dodaj też wydatek/ }));
    await zapisz();
    const [pierwsze, drugie] = api.dodajTankowanie.mock.calls;
    expect(drugie[2]).toEqual({ wydatek: null, cofnijWydatek: pierwsze[2].wydatek.id });
  });

  it('edycja wysyła tylko zmienione pola, a po nieudanej próbie wszystkie; wydatku nie rusza', async () => {
    renderuj();
    await user.click(await screen.findByRole('button', { name: /^Edytuj: tankowanie z 01\.11\.2026/ }));
    expect(okno().queryByRole('checkbox', { name: /^Dodaj też wydatek/ })).not.toBeInTheDocument();
    expect(tekst(screen.getByRole('dialog'))).toContain('Połączony wydatek: 360,00 zł. Zmiany w tym oknie go nie zmieniają.');
    api.zmienTankowanie.mockRejectedValueOnce(new Error('Failed to fetch'));
    await wpisz('Litry', '61');
    await zapisz();
    await okno().findByRole('alert');
    await wpisz('Litry', '60');
    await zapisz();
    expect(api.zmienTankowanie.mock.calls[0].slice(0, 2)).toEqual(['2', { litry: 61 }]);
    expect(Object.keys(api.zmienTankowanie.mock.calls[1][1])).toHaveLength(8);
    expect(api.zmienTankowanie.mock.calls[1][1]).not.toHaveProperty('transakcja_id');
  });

  it('bez zmian nic nie wysyła; usunięcie po potwierdzeniu, z informacją o wydatku', async () => {
    renderuj();
    const edytuj = () => user.click(screen.getByRole('button', { name: /^Edytuj: tankowanie z 01\.11\.2026/ }));
    await screen.findByText('Tankowania');
    await edytuj();
    await zapisz();
    await zamkniete();
    expect(api.zmienTankowanie).not.toHaveBeenCalled();
    await edytuj();
    await user.click(okno().getByRole('button', { name: 'Usuń' }));
    const pytanie = within(screen.getByRole('dialog', { name: 'Usunąć to tankowanie?' }));
    expect(pytanie.getByText(/Połączony wydatek zostanie/)).toBeInTheDocument();
    await user.click(pytanie.getByRole('button', { name: 'Usuń' }));
    await waitFor(() => expect(api.usunTankowanie.mock.calls[0]?.[0]).toBe('2'));
  });
});

describe('auto', () => {
  it('z tankowaniami: bez usuwania, koniec używania wysyła tylko to pole', async () => {
    renderuj();
    await user.click(await screen.findByRole('button', { name: 'Edytuj: Auto A' }));
    expect(okno().queryByRole('button', { name: 'Usuń' })).not.toBeInTheDocument();
    await wpisz(/^Używane do/, '2026-12-01');
    await zapisz();
    await waitFor(() => expect(api.zmienAuto.mock.calls[0]?.slice(0, 2)).toEqual(['a', { aktywne_do: '2026-12-01' }]));
  });
});
