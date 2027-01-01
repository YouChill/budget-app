-- Po rollbacku #300: schemat media znika, wydatki i zobowiązania zostają, import działa jak dawniej.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'media'), 'schemat media usunięty';
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'budzet' AND table_name = 'zobowiazania' AND column_name = 'czeka_na_bank'), 'kolumna usunięta';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'budzet'::regnamespace
                      AND (proname IN ('import_wydatek_czekajacy', 'import_potwierdz_wydatek', 'kategorie_straznik') OR prosrc ~ 'czeka_na_bank|czekajacy|potwierdz_wydatek')), 'funkcje przywrócone';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('kategorie_straznik', 'zobowiazania_faktura_media')), 'triggery usunięte';
  ASSERT (SELECT count(*) > 10 FROM budzet.transakcje WHERE data >= '2032-01-01'), 'wydatki zostały';
  ASSERT EXISTS (SELECT 1 FROM budzet.zobowiazania WHERE kontrahent = 'gazownia'), 'zobowiązania zostały';
  ASSERT has_function_privilege('authenticated', 'budzet.kolejka_zatwierdz(jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'budzet.kolejka_zatwierdz(jsonb)', 'EXECUTE'), 'granty';
END $$;
-- Zwykły import po rollbacku.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$ BEGIN
  ASSERT (budzet.importuj_transakcje('{"pozycje": [{"transakcja": {"data": "2034-01-01", "typ": "Wydatek", "kwota": 1, "kategoria": "Inne", "osoba": "A"}}]}') ->> 'dodane')::int = 1, 'import działa';
END $$;
RESET ROLE;
\echo 'OK: rollback schematu media'
