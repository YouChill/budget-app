-- Po rollbacku #164: katalog identyczny jak przed migracją, a obecny scenariusz
-- kolejki i importu działa przez warstwę zgodności (jak u starej aplikacji).
\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT test_164.zmienione_dane() = '', 'rollback zmienił dane: ' || test_164.zmienione_dane();
  ASSERT test_164.roznice('test_164.przed') = '', E'katalog inny niż przed migracją:\n' || test_164.roznice('test_164.przed');
END $$;
\set sciezka 'public'
\ir 20261209120000_schemat_budzet.scenariusz.sql
DROP SCHEMA test_164 CASCADE;
\echo 'OK: rollback warstwy zgodności odtwarza katalog 1:1'
