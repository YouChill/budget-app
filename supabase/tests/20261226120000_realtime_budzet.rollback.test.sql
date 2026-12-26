-- Po rollbacku #188: tabele budzet.* poza publikacją, reszta bez zmian.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT (SELECT array_agg(schemaname || '.' || tablename) FROM pg_publication_tables
           WHERE pubname = 'supabase_realtime') = ARRAY['public.households'], 'rollback zdejmuje tylko budzet.*';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_class WHERE relreplident = 'f'), 'REPLICA IDENTITY znów domyślna';
END $$;
ALTER PUBLICATION supabase_realtime DROP TABLE public.households;
\echo 'OK: rollback publikacji realtime'
