-- Po rollbacku #166: tabela odczyty_miesieczne zniknęła, reszta energia została.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT to_regclass('energia.odczyty_miesieczne') IS NULL, 'rollback usuwa energia.odczyty_miesieczne';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'energia' AND tablename = 'odczyty_miesieczne'), 'rollback usuwa polityki';
  ASSERT to_regclass('energia.licznik_godzinowy') IS NOT NULL, 'pozostałe tabele energia nietknięte';
  ASSERT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ustaw_zaktualizowano'
                 AND pronamespace = 'energia'::regnamespace), 'funkcja triggera zostaje (należy do #165)';
  ASSERT to_regclass('energia.faktury_bez_numeru_uniq') IS NULL, 'rollback usuwa indeks faktur bez numeru';
  ASSERT to_regclass('energia.faktury') IS NOT NULL, 'faktury zostają';
  ASSERT (SELECT count(*) FROM public.households) >= 2, 'households nietknięte';
END $$;
\echo 'OK: rollback odczytów miesięcznych'
