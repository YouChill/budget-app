import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../lib/supabase', () => ({ supabase: {}, db: {} }));
vi.mock('../../../services/paliwo', () => ({
  getPaliwo: vi.fn(), dodajAuto: vi.fn(), zmienAuto: vi.fn(), usunAuto: vi.fn(), dodajTankowanie: vi.fn(), zmienTankowanie: vi.fn(), usunTankowanie: vi.fn(),
  getWydatkiOkresu: vi.fn(), polaczZWydatkiem: vi.fn(), rozlaczWydatek: vi.fn(),
}));

import * as api from '../../../services/paliwo';
import { ToastProvider } from '../../../contexts/ToastContext';
import { poZmianie } from '../../../lib/zmianyDanych';
import { widokTankowan } from '../../../test/atrapaPaliwa';
import Paliwo from '../Paliwo';
import { doPolaczenia, przesunDni, wedlugTrafnosci } from '../laczenie';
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
const ustaw = (inne = {}) => api.getPaliwo.mockResolvedValue({ auta: [A], tankowania: TANKOWANIA, miesiace: MIESIACE, osoby: ['Osoba A', 'Osoba B'], wydatki: [], ...inne });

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

const wydatek = (id, data, kwota, inne = {}) => ({ id, data, kwota, kwota_pelna: null, kategoria: 'Transport', podkategoria: 'Paliwo', komentarz: null, ...inne });

describe('dopasowanie tankowań i wydatków', () => {
  const tank = (id, data, kwota_paragonu, transakcja_id = null) => ({ ...t(id, data, 10, null), kwota_paragonu, transakcja_id });
  const wynik = (tankowania, wydatki) => {
    const d = doPolaczenia(tankowania, wydatki);
    return { pary: d.pary.map(p => `${p.tankowanie.id}-${p.wydatek.id}`), tankowania: d.tankowania.map(x => x.tankowanie.id + x.kandydaci.length), wydatki: d.wydatki.map(w => w.id) };
  };

  it('kwota co do grosza i okno od dnia przed do 5 dni po, także przez granicę roku', () => {
    const para = (data, kwota, inne) => wynik([tank('1', '2026-12-30', 120.1)], [wydatek('a', data, kwota, inne)]).pary.length;
    expect([para('2026-12-28', 120.1), para('2026-12-29', 120.1), para('2027-01-04', 120.1), para('2027-01-05', 120.1)]).toEqual([0, 1, 1, 0]);
    expect(wynik([tank('1', '2026-12-30', 0.3)], [wydatek('a', '2026-12-30', 0.1 + 0.2)]).pary).toHaveLength(1);
    expect([para('2026-12-30', 120.11), para('2026-12-30', 60.05, { kwota_pelna: 120.1 })]).toEqual([0, 1]);
    expect(przesunDni('2026-12-30', 5)).toBe('2027-01-04');
  });

  it('dwa wydatki albo dwa tankowania o tej samej kwocie: nic pewnego', () => {
    expect(wynik([tank('1', '2026-12-10', 100)], [wydatek('a', '2026-12-10', 100), wydatek('b', '2026-12-11', 100)]))
      .toEqual({ pary: [], tankowania: ['12'], wydatki: ['a', 'b'] });
    expect(wynik([tank('2', '2026-12-11', 100), tank('1', '2026-12-10', 100)], [wydatek('a', '2026-12-11', 100)]))
      .toEqual({ pary: [], tankowania: ['21', '11'], wydatki: ['a'] });
  });

  it('połączone wypadają po obu stronach, tankowanie bez kwoty nie ma kandydatów, stare wydatki się nie liczą', () => {
    expect(wynik(
      [tank('3', '2026-12-10', 100), tank('2', '2026-12-09', null), tank('1', '2026-12-01', 100, 'x')],
      [wydatek('a', '2026-12-10', 100), wydatek('b', '2026-12-09', 50), wydatek('x', '2026-12-09', 100), wydatek('d', '2026-11-30', 70), wydatek('c', '2026-11-29', 70)],
    )).toEqual({ pary: ['3-a'], tankowania: ['20'], wydatki: ['b', 'd'] });
    expect(wynik([], [wydatek('a', '2026-12-10', 100)])).toEqual({ pary: [], tankowania: [], wydatki: [] });
  });

  it('ręczny wybór: najpierw paliwo, potem najbliższa kwota', () => {
    const lista = [wydatek('a', '2026-12-10', 100, { podkategoria: 'Parking' }), wydatek('b', '2026-12-10', 180), wydatek('c', '2026-12-12', 130)];
    expect(wedlugTrafnosci(lista, tank('1', '2026-12-10', 100)).map(w => w.id)).toEqual(['c', 'b', 'a']);
    const podzielony = [wydatek('p', '2026-12-10', 95), wydatek('q', '2026-12-13', 50, { kwota_pelna: 100 }), wydatek('r', '2026-12-11', 100)];
    expect(wedlugTrafnosci(podzielony, tank('1', '2026-12-10', 100)).map(w => w.id)).toEqual(['r', 'q', 'p']);
  });
});

describe('łączenie z wydatkami', () => {
  it('pewna para: połączenie jednym kliknięciem, dopiero po nim; błąd zostaje na ekranie', async () => {
    ustaw({ wydatki: [wydatek('x', '2026-12-07', 121, { komentarz: 'Stacja' })] });
    renderuj();
    const przycisk = await screen.findByRole('button', { name: /^Połącz: 05\.12\.2026/ });
    expect(tekst(przycisk.closest('li'))).toContain('Wydatek: 07.12.2026, 121,00 zł, Stacja');
    expect(api.polaczZWydatkiem).not.toHaveBeenCalled();
    api.polaczZWydatkiem.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '23505' }));
    await user.click(przycisk);
    expect(await screen.findByText('Ten wydatek jest już połączony z innym tankowaniem.')).toBeInTheDocument();
    const przedtem = api.getPaliwo.mock.calls.length;
    await user.click(przycisk);
    expect(await screen.findByText('Tankowanie połączone z wydatkiem')).toBeInTheDocument();
    expect(api.getPaliwo.mock.calls.length).toBe(przedtem + 1);
    expect(screen.getByRole('group', { name: 'Połącz z wydatkami' })).toHaveFocus();
    expect(api.polaczZWydatkiem.mock.calls.map(c => c.slice(0, 2))).toEqual([['4', 'x'], ['4', 'x']]);
    await waitFor(() => expect(przycisk).toBeEnabled());
  });

  it('w trakcie łączenia przyciski są zablokowane', async () => {
    let dokoncz;
    api.polaczZWydatkiem.mockReturnValue(new Promise(r => { dokoncz = r; }));
    ustaw({ wydatki: [wydatek('x', '2026-12-07', 121)] });
    renderuj();
    const przycisk = await screen.findByRole('button', { name: /^Połącz: 05\.12\.2026/ });
    await user.click(przycisk);
    expect(przycisk).toBeDisabled();
    await act(async () => dokoncz());
    api.polaczZWydatkiem.mockReturnValue(new Promise(() => {}));
    api.getWydatkiOkresu.mockResolvedValue([wydatek('y', '2026-12-06', 150)]);
    await user.click(screen.getByRole('button', { name: /^Wybierz inny wydatek: 05\.12\.2026/ }));
    await user.click(await okno().findByRole('radio'));
    await user.click(okno().getByRole('button', { name: 'Połącz' }));
    expect(okno().getByRole('button', { name: 'Zapisywanie…' })).toBeDisabled();
  });

  it('połączenie kończące się przy otwartym oknie nie zabiera mu fokusu', async () => {
    let dokoncz;
    api.polaczZWydatkiem.mockReturnValue(new Promise(r => { dokoncz = r; }));
    ustaw({ wydatki: [wydatek('x', '2026-12-07', 121)] });
    renderuj();
    await user.click(await screen.findByRole('button', { name: /^Połącz:/ }));
    await user.click(screen.getByRole('button', { name: 'Dodaj tankowanie' }));
    const litry = okno().getByLabelText('Litry');
    await user.type(litry, '4');
    await act(async () => dokoncz());
    expect(litry).toHaveFocus();
  });

  it('po połączeniu ostatniej pary fokus nie ginie razem z kartą', async () => {
    ustaw({ tankowania: [TANKOWANIA[0]], wydatki: [wydatek('x', '2026-12-07', 121)] });
    renderuj();
    const przycisk = await screen.findByRole('button', { name: /^Połącz:/ });
    ustaw({ tankowania: [{ ...TANKOWANIA[0], transakcja_id: 'x' }], wydatki: [] });
    await user.click(przycisk);
    await waitFor(() => expect(screen.queryByText('Połącz z wydatkami')).not.toBeInTheDocument());
    expect(document.body).not.toHaveFocus();
  });

  it('ręczny wybór czyści błąd poprzedniej próby', async () => {
    ustaw({ wydatki: [wydatek('x', '2026-12-07', 121)] });
    api.getWydatkiOkresu.mockResolvedValue([]);
    renderuj();
    api.polaczZWydatkiem.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '23505' }));
    await user.click(await screen.findByRole('button', { name: /^Połącz:/ }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: /^Wybierz inny wydatek/ }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('błąd zostaje, gdy po odświeżeniu nie ma już czego łączyć', async () => {
    ustaw({ tankowania: [TANKOWANIA[0]], wydatki: [wydatek('x', '2026-12-07', 121)] });
    renderuj();
    const przycisk = await screen.findByRole('button', { name: /^Połącz:/ });
    api.polaczZWydatkiem.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ZMIENIONY_OBOK' }));
    ustaw({ tankowania: [{ ...TANKOWANIA[0], transakcja_id: 'z' }], wydatki: [] });
    await user.click(przycisk);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Połącz:/ })).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('To tankowanie ma już inny wydatek');
  });

  it('rachunek podzielony pokazuje kwotę sprzed podziału', async () => {
    ustaw({ wydatki: [wydatek('x', '2026-12-07', 60.5, { kwota_pelna: 121 })] });
    renderuj();
    const przycisk = await screen.findByRole('button', { name: /^Połącz:/ });
    expect(tekst(przycisk.closest('li'))).toContain('60,50 zł (przed podziałem 121,00 zł)');
  });

  const wybierzDla = async (data) => {
    renderuj();
    await user.click(await screen.findByText('Tankowania bez wydatku (2)'));
    await user.click(screen.getByRole('button', { name: new RegExp(`^Wybierz wydatek: ${data}`) }));
  };

  it('wydatek zajęty w międzyczasie znika razem z wyborem', async () => {
    api.getWydatkiOkresu.mockResolvedValue([wydatek('y', '2026-12-06', 150), wydatek('q', '2026-12-06', 90)]);
    await wybierzDla('05\\.12');
    await user.click((await okno().findAllByRole('radio'))[0]);
    api.polaczZWydatkiem.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '23505' }));
    ustaw({ tankowania: TANKOWANIA.map(x => (x.id === '3' ? { ...x, transakcja_id: 'y' } : x)) });
    await user.click(okno().getByRole('button', { name: 'Połącz' }));
    await waitFor(() => expect(okno().getAllByRole('radio')).toHaveLength(1));
    expect(okno().getByRole('alert')).toHaveTextContent('już połączony z innym tankowaniem');
    expect(okno().getByRole('button', { name: 'Połącz' })).toBeDisabled();
    expect(okno().getByRole('status')).toBeEmptyDOMElement();
  });

  it('tankowanie bez kwoty: uprzedza, że policzy cały wydatek', async () => {
    ustaw({ tankowania: TANKOWANIA.map(x => (x.id === '4' ? { ...x, kwota_paragonu: null } : x)) });
    api.getWydatkiOkresu.mockResolvedValue([wydatek('y', '2026-12-06', 150)]);
    await wybierzDla('05\\.12');
    await user.click(await okno().findByRole('radio'));
    expect(okno().getByRole('status')).toHaveTextContent('policzymy cały wydatek');
  });

  it('ręcznie: wydatek z zakupami, bez już połączonych, z informacją o różnicy kwot', async () => {
    api.getWydatkiOkresu.mockResolvedValue([wydatek('w360', '2026-12-05', 360), wydatek('y', '2026-12-06', 150), wydatek('z', '2026-12-06', 121, { kategoria: 'Jedzenie', podkategoria: 'Zakupy domowe' })]);
    renderuj();
    await user.click(await screen.findByText('Tankowania bez wydatku (2)'));
    await user.click(screen.getByRole('button', { name: /^Wybierz wydatek: 05\.12\.2026/ }));
    const radia = await okno().findAllByRole('radio');
    expect(api.getWydatkiOkresu).toHaveBeenCalledWith('2026-11-28', '2026-12-19');
    expect(radia).toHaveLength(2);
    expect(okno().getByRole('button', { name: 'Połącz' })).toBeDisabled();
    await user.click(radia[0]);
    expect(tekst(okno().getByRole('status'))).toContain('policzymy 121,00 zł z tankowania, a w sumach wydatków zostanie 150,00 zł');
    expect(okno().queryByText(/w innej kategorii/)).not.toBeInTheDocument();
    await user.click(radia[1]);
    expect(okno().getByText(/w innej kategorii/)).toBeInTheDocument();
    await user.click(radia[0]);
    await user.click(okno().getByRole('button', { name: 'Połącz' }));
    await zamkniete();
    expect(api.polaczZWydatkiem.mock.calls[0].slice(0, 2)).toEqual(['4', 'y']);
  });

  it('brak i błąd wydatków do wyboru', async () => {
    api.getWydatkiOkresu.mockRejectedValueOnce(new Error('500')).mockResolvedValue([]);
    renderuj();
    await user.click(await screen.findByText('Tankowania bez wydatku (2)'));
    await user.click(screen.getByRole('button', { name: /^Wybierz wydatek: 05\.12\.2026/ }));
    expect(await okno().findByText('Nie udało się wczytać wydatków.')).toBeInTheDocument();
    await user.click(okno().getByRole('button', { name: 'Spróbuj ponownie' }));
    expect(await okno().findByText('W tych dniach nie ma wydatku do połączenia.')).toBeInTheDocument();
  });

  it('rozłączenie z listy', async () => {
    renderuj();
    await user.click(await screen.findByRole('button', { name: /^Połączony wydatek: tankowanie z 01\.11\.2026/ }));
    expect(tekst(screen.getByRole('dialog'))).toContain('Rozłączenie nie usuwa ani wydatku, ani tankowania.');
    await user.click(okno().getByRole('button', { name: 'Rozłącz' }));
    await zamkniete();
    expect(api.rozlaczWydatek.mock.calls[0].slice(0, 2)).toEqual(['2', 'w360']);
  });

  it('wszystko połączone: karty nie ma', async () => {
    ustaw({ tankowania: TANKOWANIA.filter(x => x.transakcja_id) });
    renderuj();
    await screen.findByText('Tankowania');
    expect(screen.queryByText('Połącz z wydatkami')).not.toBeInTheDocument();
  });
});
