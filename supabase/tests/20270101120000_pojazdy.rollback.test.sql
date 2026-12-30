-- Po rollbacku #288: schemat pojazdy i jego obiekty zniknęły, transakcje w budzet nietknięte.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'pojazdy'), 'rollback usuwa schemat pojazdy';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'pojazdy'), 'rollback usuwa polityki pojazdy';
  ASSERT to_regclass('budzet.transakcje') IS NOT NULL, 'budzet.transakcje nietknięte';
  ASSERT (SELECT count(*) FROM public.households) >= 2, 'households nietknięte';
END $$;
\echo 'OK: rollback schematu pojazdy'
