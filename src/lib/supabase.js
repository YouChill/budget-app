import { createClient } from '@supabase/supabase-js';
import { fetchSupabase } from './fetchSupabase';
import { przygotujStart, usunBladZLinku } from './odswiezanieTokenu';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Brak konfiguracji Supabase!\n' +
    'Utwórz plik .env.local z:\n' +
    'VITE_SUPABASE_URL=https://twoj-projekt.supabase.co\n' +
    'VITE_SUPABASE_ANON_KEY=twoj-anon-key'
  );
}

usunBladZLinku();
// Jeden klient = jedna sesja auth. Domyślny schemat (public) to tylko część
// wspólna: `profiles` i `households`.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: fetchSupabase },
});
przygotujStart(supabase.auth);

// Tabele i RPC modułów — ten sam klient (i sesja), inny schemat (#163).
// Pilnuje tego src/__tests__/schematy.guard.test.js.
export const db = {
  budzet: supabase.schema('budzet'),
  energia: supabase.schema('energia'),
  pojazdy: supabase.schema('pojazdy'),
  media: supabase.schema('media'),
};
