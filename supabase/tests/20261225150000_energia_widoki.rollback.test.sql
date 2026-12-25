-- Po rollbacku #168: widoki i funkcja zniknęły, tabele i dane zostały.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'energia'), 'rollback usuwa widoki energia';
  ASSERT to_regprocedure('energia.zmiany_efekt(int)') IS NULL, 'rollback usuwa energia.zmiany_efekt';
  ASSERT (SELECT count(*) FROM pg_tables WHERE schemaname = 'energia') = 10, 'tabele energia nietknięte';
  ASSERT to_regprocedure('energia.ustaw_zaktualizowano()') IS NOT NULL, 'funkcja triggera zostaje';
END $$;
\echo 'OK: rollback widoków energia'
