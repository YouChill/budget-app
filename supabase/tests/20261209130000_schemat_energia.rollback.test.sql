-- Po rollbacku #165: schemat energia i jego obiekty zniknęły.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'energia'), 'rollback usuwa schemat energia';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ustaw_zaktualizowano'), 'rollback usuwa funkcję triggera';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'energia'), 'rollback usuwa polityki';
  -- dane wspólne nietknięte
  ASSERT (SELECT count(*) FROM public.households) >= 2, 'households nietknięte';
END $$;
\echo 'OK: rollback schematu energia'
