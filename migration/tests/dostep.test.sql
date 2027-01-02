-- Testy samego sprawdzenia dostępu (#282). Wszystko w jednej transakcji, na końcu cofnięte.
\set ON_ERROR_STOP on
BEGIN;
-- Migracja `sql` po przygotowaniu `przed`: ile problemów pasuje do wzorca i ile jest wszystkich.
CREATE FUNCTION pg_temp.sprawdz(nazwa text, przed text, migracja text, wzorzec text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_problemy text[];
BEGIN
  CREATE SCHEMA modul;
  GRANT USAGE ON SCHEMA modul TO authenticated;
  EXECUTE przed;
  PERFORM test_dostep.migawka();
  EXECUTE migracja;
  SELECT coalesce(array_agg(problem), '{}') INTO v_problemy FROM test_dostep.problemy(migracja);
  IF wzorzec IS NULL THEN
    ASSERT v_problemy = '{}', nazwa || ': fałszywy alarm: ' || array_to_string(v_problemy, ' | ');
  ELSE
    ASSERT cardinality(v_problemy) = 1 AND v_problemy[1] ~ wzorzec,
      nazwa || ': oczekiwano jednego problemu „' || wzorzec || '”, jest: ' || array_to_string(v_problemy, ' | ');
  END IF;
  DROP SCHEMA modul CASCADE;
  DROP TABLE IF EXISTS public.test_modulu;
  DROP SCHEMA IF EXISTS nowy CASCADE;
END $$;

\set tabela 'CREATE TABLE modul.t (id int, v int); '
\set pelna 'ALTER TABLE modul.t ENABLE ROW LEVEL SECURITY; GRANT SELECT, INSERT, UPDATE, DELETE ON modul.t TO authenticated; '
\set widok 'CREATE VIEW modul.w WITH (security_invoker = true) AS SELECT 1 AS x; '
\set rls 'ALTER TABLE modul.t ENABLE ROW LEVEL SECURITY; '

\o /dev/null
SELECT pg_temp.sprawdz('pełna tabela i widok', '', :'tabela' || :'pelna' || :'widok' || 'GRANT SELECT ON modul.w TO authenticated');
SELECT pg_temp.sprawdz('tabela bez GRANT', '', :'tabela' || :'rls', '^modul\.t: brak odczytu');
SELECT pg_temp.sprawdz('widok odtworzony bez GRANT', :'widok' || 'GRANT SELECT ON modul.w TO authenticated', 'DROP VIEW modul.w; ' || :'widok', '^modul\.w: brak odczytu');
SELECT pg_temp.sprawdz('widok odtworzony z GRANT', :'widok' || 'GRANT SELECT ON modul.w TO authenticated', 'DROP VIEW modul.w; ' || :'widok' || 'GRANT SELECT ON modul.w TO authenticated');
SELECT pg_temp.sprawdz('CREATE OR REPLACE zachowuje dostęp', :'widok' || 'GRANT SELECT ON modul.w TO authenticated', 'CREATE OR REPLACE VIEW modul.w WITH (security_invoker = true) AS SELECT 2 AS x');
SELECT pg_temp.sprawdz('odebrany dostęp', :'tabela' || :'pelna', 'REVOKE ALL ON modul.t FROM authenticated', '^modul\.t: brak odczytu');
SELECT pg_temp.sprawdz('odebrany schemat', :'tabela' || :'pelna', 'REVOKE USAGE ON SCHEMA modul FROM authenticated', '^modul\.t: brak odczytu');
SELECT pg_temp.sprawdz('tabela bez RLS', '', :'tabela' || 'GRANT SELECT, INSERT, UPDATE, DELETE ON modul.t TO authenticated', '^modul\.t: tabela bez RLS');
SELECT pg_temp.sprawdz('wyłączone RLS', :'tabela' || :'pelna', 'ALTER TABLE modul.t DISABLE ROW LEVEL SECURITY', '^modul\.t: tabela bez RLS');
SELECT pg_temp.sprawdz('tabela z samym SELECT', '', :'tabela' || :'rls' || 'GRANT SELECT ON modul.t TO authenticated', '^modul\.t: authenticated nie może dodawać');
SELECT pg_temp.sprawdz('GRANT na kolumny', '', :'tabela' || :'rls' || 'GRANT SELECT (id, v), INSERT (v), UPDATE (v), DELETE ON modul.t TO authenticated');
SELECT pg_temp.sprawdz('partycje', '', 'CREATE TABLE modul.t (id int, v int) PARTITION BY RANGE (id); CREATE TABLE modul.t_1 PARTITION OF modul.t FOR VALUES FROM (0) TO (9); ' || :'pelna');
SELECT pg_temp.sprawdz('partycja wystawiona wprost', '', 'CREATE TABLE modul.t (id int, v int) PARTITION BY RANGE (id); CREATE TABLE modul.t_1 PARTITION OF modul.t FOR VALUES FROM (0) TO (9); ' || :'pelna' || 'GRANT SELECT ON modul.t_1 TO authenticated', '^modul\.t_1: tabela bez RLS');
SELECT pg_temp.sprawdz('nazwa modułu w public', :'tabela' || :'pelna' || 'ALTER TABLE modul.t RENAME TO test_modulu',
  'CREATE TABLE public.test_modulu (id int); ALTER TABLE public.test_modulu ENABLE ROW LEVEL SECURITY; GRANT ALL ON public.test_modulu TO authenticated', '^public\.test_modulu: nazwa należy do modułu');
SELECT pg_temp.sprawdz('nowy schemat bez USAGE', '', 'CREATE SCHEMA nowy; CREATE VIEW nowy.w WITH (security_invoker = true) AS SELECT 1 AS x; GRANT SELECT ON nowy.w TO authenticated', '^nowy\.w: brak odczytu');
SELECT pg_temp.sprawdz('stary brak nie jest winą migracji', :'tabela', 'SELECT 1');
SELECT pg_temp.sprawdz('wyjątki', '', E'-- BEZ_DATA_API: modul.w\n--TYLKO_ODCZYT: modul.t \n-- BEZ_RLS: modul.t\n' || :'tabela' || :'widok' || 'GRANT SELECT ON modul.t TO authenticated');
SELECT pg_temp.sprawdz('wyjątek innej relacji', '', E'-- BEZ_DATA_API: modul.w2\n' || :'widok', '^modul\.w: brak odczytu');
SELECT pg_temp.sprawdz('BEZ_DATA_API nie ukrywa wystawionej tabeli', '', E'-- BEZ_DATA_API: modul.t\n' || :'tabela' || 'GRANT SELECT, INSERT, UPDATE, DELETE ON modul.t TO authenticated', '^modul\.t: tabela bez RLS');
SELECT pg_temp.sprawdz('BEZ_DATA_API bez dostępu', '', E'-- BEZ_DATA_API: modul.t\n' || :'tabela');
SELECT pg_temp.sprawdz('stara tabela bez RLS wystawiona dopiero teraz', :'tabela', 'GRANT SELECT, INSERT, UPDATE, DELETE ON modul.t TO authenticated', '^modul\.t: tabela bez RLS');
SELECT pg_temp.sprawdz('widok bez security_invoker', '', 'CREATE VIEW modul.w AS SELECT 1 AS x; GRANT SELECT ON modul.w TO authenticated', '^modul\.w: widok bez security_invoker');
SELECT pg_temp.sprawdz('zgubiony security_invoker', :'widok' || 'GRANT SELECT ON modul.w TO authenticated', 'ALTER VIEW modul.w RESET (security_invoker)', '^modul\.w: widok bez security_invoker');
SELECT pg_temp.sprawdz('widok celowo omijający RLS', '', E'-- OMIJA_RLS: modul.w\nCREATE VIEW modul.w AS SELECT 1 AS x; GRANT SELECT ON modul.w TO authenticated');
SELECT pg_temp.sprawdz('tabela modułu przeniesiona do public', 'CREATE TABLE modul.test_modulu (id int); ALTER TABLE modul.test_modulu ENABLE ROW LEVEL SECURITY; GRANT ALL ON modul.test_modulu TO authenticated',
  'ALTER TABLE modul.test_modulu SET SCHEMA public', '^public\.test_modulu: tabela modułu przeniesiona');
\o
ROLLBACK;
