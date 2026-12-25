-- Po rollbacku #169: funkcje modelu zniknęły, tabele energia zostały.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'energia'::regnamespace
                     AND proname LIKE 'model\_zwrotu%'), 'rollback usuwa funkcje modelu zwrotu';
  ASSERT to_regclass('energia.inwestycja') IS NOT NULL AND to_regclass('energia.licznik_godzinowy') IS NOT NULL
     AND to_regclass('energia.odczyty_miesieczne') IS NOT NULL, 'tabele energia nietknięte';
  ASSERT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ustaw_zaktualizowano'
                 AND pronamespace = 'energia'::regnamespace), 'funkcja triggera zostaje';
END $$;
\echo 'OK: rollback modelu zwrotu'
