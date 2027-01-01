import { vi } from 'vitest';

/** Schemat → tabele i RPC, które wolno wołać z frontu. `public` = część wspólna. */
export const OBIEKTY = {
  public: { tabele: ['profiles', 'households'], rpc: [] },
  budzet: {
    tabele: [
      'transakcje', 'transakcje_dowody', 'budzety', 'kategorie', 'osoby',
      'category_rules', 'reguly_rozpoznawania', 'kontrahenci_aliasy', 'zobowiazania',
      'konta_oszczednosci', 'salda_oszczednosci', 'v_oszczednosci_miesieczne',
    ],
    rpc: [
      'importuj_transakcje', 'istniejace_odciski', 'kolejka_dodaj',
      'kolejka_zatwierdz', 'match_category_rules',
    ],
  },
  energia: {
    tabele: ['v_dzienne', 'v_miesieczne', 'v_wydajnosc', 'v_sezony', 'v_profil_godzinowy', 'v_zmiany_efekt',
      'inwestycja', 'instalacja', 'taryfy', 'zmiany_ustawien', 'faktury', 'licznik_godzinowy', 'pompa_dzienna', 'pogoda_dzienna'],
    rpc: ['model_zwrotu', 'model_zwrotu_podsumowanie'],
  },
  pojazdy: { tabele: ['auta', 'tankowania', 'v_tankowania', 'v_miesieczne'], rpc: [] },
  media: {
    tabele: ['odczyty', 'v_faktury', 'v_zuzycie_miesieczne', 'v_koszty_miesieczne'],
    rpc: ['kandydaci_wydatku', 'zapisz_fakture', 'rozlacz_fakture', 'usun_fakture'],
  },
};

/**
 * Atrapa modułu src/lib/supabase.js ({ supabase, db }) znająca schematy.
 * Tabela albo RPC wołane przez zły schemat rzuca błąd — atrapa nie może
 * przepuścić `supabase.from('transakcje')`, bo na produkcji to 404 (#164).
 *
 *   vi.mock('../../lib/supabase', async () =>
 *     (await import('../../test/mocks/supabase')).mockSupabase({ from: … }));
 *
 * `from(tabela, schemat)` i `rpc(nazwa, argumenty, schemat)` dostają schemat.
 */
export function mockSupabase({ from = () => ({}), rpc = async () => ({ data: null, error: null }), getSession } = {}) {
  const klient = (schemat) => ({
    from: vi.fn((tabela) => {
      if (!OBIEKTY[schemat]?.tabele.includes(tabela)) throw new Error(`Tabela ${tabela} wołana przez schemat ${schemat}`);
      return from(tabela, schemat);
    }),
    rpc: vi.fn((nazwa, argumenty) => {
      if (!OBIEKTY[schemat]?.rpc.includes(nazwa)) throw new Error(`RPC ${nazwa} wołane przez schemat ${schemat}`);
      return rpc(nazwa, argumenty, schemat);
    }),
  });
  return {
    supabase: {
      ...klient('public'),
      auth: { getSession: getSession ?? vi.fn(async () => ({ data: { session: null }, error: null })) },
    },
    db: { budzet: klient('budzet'), energia: klient('energia'), pojazdy: klient('pojazdy'), media: klient('media') },
  };
}
