-- Po rollbacku #291: nie ma obiektów oszczędności, reszta budzet została.
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'budzet'::regnamespace AND relname ~ 'oszczednosci'), 'rollback usuwa tabele, widoki i indeksy';
  ASSERT to_regclass('budzet.transakcje') IS NOT NULL AND to_regclass('budzet.budzety') IS NOT NULL, 'pozostałe tabele nietknięte';
  ASSERT (SELECT count(*) FROM public.households) >= 2, 'households nietknięte';
END $$;
\echo 'OK: rollback oszczędności'
