// Prawdziwy klient supabase-js, podstawiony tylko fetch: sprawdzamy, do którego
// schematu żądanie faktycznie wychodzi (Accept-Profile / Content-Profile) i że
// db.budzet niesie token tej samej sesji co domyślny klient.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { OBIEKTY } from '../../test/mocks/supabase';

const TOKEN = 'token-sesji-testowej';
const zadania = [];
let api, ai, oszczednosci, modul;

const odpowiedz = (dane) => new Response(JSON.stringify(dane), {
  status: 200, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
});

beforeAll(async () => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-testowy');
  vi.stubEnv('VITE_AI_ENABLED', 'true');
  vi.stubGlobal('fetch', vi.fn(async (wejscie, opcje = {}) => {
    const url = String(wejscie?.url ?? wejscie);
    if (url === '/api/embeddings') return odpowiedz({ embeddings: [[0.1]] });
    const { pathname } = new URL(url);
    const h = new Headers(opcje.headers);
    const metoda = opcje.method ?? 'GET';
    const [, rpc, nazwa] = pathname.match(/^\/rest\/v1\/(rpc\/)?(\w+)$/) ?? [];
    zadania.push({
      nazwa, rpc: Boolean(rpc), metoda,
      schemat: h.get(['GET', 'HEAD'].includes(metoda) ? 'Accept-Profile' : 'Content-Profile') ?? 'public',
      token: h.get('Authorization'),
    });
    if (metoda === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Range': '*/0' } });
    if (nazwa === 'profiles') return odpowiedz({ id: 'u1', household_id: 'h1' });
    if (metoda === 'PATCH') return odpowiedz([{ id: 't1' }]);
    return odpowiedz(rpc && /importuj|kolejka/.test(nazwa) ? {} : []);
  }));
  modul = await import('../../lib/supabase');
  vi.spyOn(modul.supabase.auth, 'getSession').mockResolvedValue({
    data: { session: { access_token: TOKEN, user: { id: 'u1' } } }, error: null,
  });
  api = await import('../api');
  ai = await import('../categoryAI');
  oszczednosci = await import('../oszczednosci');
});

beforeEach(() => {
  zadania.length = 0;
  sessionStorage.clear();
  api.clearProfileCache();
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const tx = { data: '2026-01-02', typ: 'Wydatek', kwota: 1, kategoria: 'K', osoba: 'O' };
const budzet = { kategoria: 'K', limit: 1, rok: 2026, miesiac: 1, zakres: 'monthly' };
const wiersz = { ...tx, zrodlo: 'csv', zrodlo_id: 'z1', kwota_pelna: 1 };

const PRZYPADKI = {
  getTransakcje: () => api.getTransakcje(1, 2026),
  getTransakcjeForYear: () => api.getTransakcjeForYear(2026),
  getAvailableYears: () => api.getAvailableYears(),
  addTransakcja: () => api.addTransakcja(tx),
  addTransakcjeBatch: () => api.addTransakcjeBatch([tx]),
  updateTransakcja: () => api.updateTransakcja('t1', tx),
  deleteTransakcja: () => api.deleteTransakcja('t1'),
  importujTransakcje: () => api.importujTransakcje([wiersz]),
  sprawdzOdciski: () => api.sprawdzOdciski('csv', ['z1']),
  getKontekstParowania: () => api.getKontekstParowania('2026-01-01', '2026-01-31'),
  dodajDoKolejki: () => api.dodajDoKolejki([{}]),
  getKolejka: () => api.getKolejka(),
  getLicznikKolejki: () => api.getLicznikKolejki(),
  zatwierdzKolejke: () => api.zatwierdzKolejke([{}]),
  ustawStatusKolejki: () => api.ustawStatusKolejki(['d1'], 'wykluczony'),
  getAliasyKontrahentow: () => api.getAliasyKontrahentow(),
  getReguly: () => api.getReguly(),
  addRegula: () => api.addRegula({ keyword: 'x', kategoria: 'K' }),
  deleteRegula: () => api.deleteRegula('r1'),
  getKategorie: () => api.getKategorie(),
  seedDefaultKategorie: () => api.seedDefaultKategorie(),
  addKategoria: () => api.addKategoria('Wydatek', 'K'),
  deleteKategoria: () => api.deleteKategoria('Wydatek', 'K'),
  getOsoby: () => api.getOsoby(),
  addOsoba: () => api.addOsoba('O'),
  deleteOsoba: () => api.deleteOsoba('O'),
  getBudgets: () => api.getBudgets(1, 2026),
  getAllBudgetsForYear: () => api.getAllBudgetsForYear(2026),
  setBudget: () => api.setBudget(budzet),
  deleteBudget: () => api.deleteBudget(budzet),
  getOszczednosci: () => oszczednosci.getOszczednosci(),
  zapiszSalda: () => oszczednosci.zapiszSalda([{ konto_id: 'k1', miesiac: '2026-01-01', saldo: 1, mozliwe: [null] }]).catch(e => { if (e.code !== 'KONTO_NIEDOSTEPNE') throw e; }),
  dodajKonto: () => oszczednosci.dodajKonto('k1', { nazwa: 'K' }, [{ miesiac: '2026-01-01', saldo: 1 }]),
  zmienKonto: () => oszczednosci.zmienKonto('k1', { nazwa: 'K' }),
  usunKonto: () => oszczednosci.usunKonto('k1'),
  saveCategoryRule: () => ai.saveCategoryRule('opis', 'K'),
  saveCategoryRulesBatch: () => ai.saveCategoryRulesBatch([{ opis: 'opis', kategoria: 'K' }]),
  categorizeWithAI: () => ai.categorizeWithAI(['opis']),
};
const uzyte = new Set();

describe('żądania do Data API — schemat i sesja', () => {
  it.each(Object.entries(PRZYPADKI))('%s', async (_nazwa, wywolaj) => {
    await wywolaj();
    const profil = zadania.filter((z) => z.nazwa === 'profiles');
    const reszta = zadania.filter((z) => z.nazwa !== 'profiles');
    for (const z of profil) expect(z.schemat).toBe('public');
    expect(reszta.length).toBeGreaterThan(0);
    for (const z of reszta) {
      expect(z).toMatchObject({ schemat: 'budzet' });
      uzyte.add(z.nazwa);
    }
    for (const z of zadania) expect(z.token).toBe(`Bearer ${TOKEN}`);
  });

  it('przypadki obejmują wszystkie tabele i RPC budżetu', () => {
    expect([...uzyte].sort()).toEqual([...OBIEKTY.budzet.tabele, ...OBIEKTY.budzet.rpc].sort());
  });

  it('db.energia trafia do schematu energia z tą samą sesją', async () => {
    await modul.db.energia.from('odczyty_miesieczne').select('*');
    expect(zadania).toMatchObject([{ schemat: 'energia', token: `Bearer ${TOKEN}` }]);
  });

  it('db.media trafia do schematu media z tą samą sesją', async () => {
    await modul.db.media.from('odczyty').select('*');
    expect(zadania).toMatchObject([{ schemat: 'media', token: `Bearer ${TOKEN}` }]);
  });

  it('db.pojazdy trafia do schematu pojazdy z tą samą sesją', async () => {
    await modul.db.pojazdy.from('auta').select('*');
    expect(zadania).toMatchObject([{ schemat: 'pojazdy', token: `Bearer ${TOKEN}` }]);
  });
});
