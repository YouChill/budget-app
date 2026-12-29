-- Testy usunięcia warstwy zgodności (#164), na danych syntetycznych gospodarstw
-- A i B z migration/tests/014_seed.sql. Obraz katalogu: …contract.przed.sql.
\set ON_ERROR_STOP on
\set migracja ../migrations/20261230120000_schemat_budzet_contract.sql
\set cofniecie ../rollbacks/20261230120000_schemat_budzet_contract.sql

-- ── 1. W public tylko część wspólna, reszta katalogu bez zmian ──────────────
DO $$
BEGIN
  ASSERT (SELECT array_agg(relname::text || ' ' || relkind::text ORDER BY relname) FROM pg_class
           WHERE relnamespace = 'public'::regnamespace AND relkind NOT IN ('i', 'I'))
    = ARRAY['households r', 'profiles r'], 'relacje w public: tylko households i profiles';
  ASSERT (SELECT array_agg(oid::regprocedure::text ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
    = ARRAY['handle_new_user()', 'profiles_lock_household()'], 'funkcje w public: tylko część wspólna';
  ASSERT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'profiles_lock_household'),
    'blokada gospodarstwa na profiles zostaje';
END $$;

CREATE TABLE test_164.po AS SELECT * FROM test_164.obraz();
DO $$
DECLARE v text;
BEGIN
  ASSERT NOT EXISTS (SELECT wiersz FROM test_164.po EXCEPT ALL SELECT wiersz FROM test_164.przed), 'migracja nic nie dodaje ani nie zmienia';
  SELECT string_agg(wiersz, E'\n') INTO v
    FROM (SELECT wiersz FROM test_164.przed EXCEPT ALL SELECT wiersz FROM test_164.po) x
   WHERE wiersz !~ ('^(relacja|kolumna|reguła|funkcja|zależność) \| (rule _RETURN on |column \w+ of )?(view |function )?(public\.)?'
     || '(transakcje|transakcje_dowody|budzety|kategorie|osoby|category_rules|reguly_rozpoznawania|kontrahenci_aliasy|zobowiazania|'
     || 'importuj_transakcje|import_wstaw_transakcje|import_zamknij_zobowiazanie|istniejace_odciski|kolejka_dodaj|kolejka_zatwierdz|match_category_rules)\M');
  ASSERT v IS NULL, E'migracja usunęła coś spoza listy:\n' || v;
END $$;

DO $$ BEGIN
  ASSERT test_164.zmienione_dane() = '', 'migracja zmieniła dane: ' || test_164.zmienione_dane();
END $$;

-- ── 2. budzet i energia dla zalogowanej osoby, bez cudzego gospodarstwa ─────
\set sciezka 'budzet, public'
\ir 20261209120000_schemat_budzet.scenariusz.sql

BEGIN;
CREATE FUNCTION pg_temp.sprawdz(moje uuid, cudze uuid) RETURNS int LANGUAGE plpgsql AS $$
DECLARE r record; n_moje bigint; n_cudze bigint; n bigint; ile int := 0;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t, c.relkind FROM pg_class c
            WHERE c.relnamespace IN ('budzet'::regnamespace, 'energia'::regnamespace) AND c.relkind IN ('r', 'v')
              AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'household_id') LOOP
    EXECUTE format('SELECT count(*) FILTER (WHERE household_id = $1), count(*) FILTER (WHERE household_id IS DISTINCT FROM $1) FROM %s', r.t)
      INTO n_moje, n_cudze USING moje;
    ASSERT n_cudze = 0, r.t || ': widać cudze wiersze';
    CONTINUE WHEN r.relkind = 'v';
    ASSERT n_moje > 0, r.t || ': widać własne wiersze';
    EXECUTE format('UPDATE %s SET household_id = household_id WHERE household_id = $1', r.t) USING cudze;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, r.t || ': cudzych nie da się zmienić';
    EXECUTE format('DELETE FROM %s WHERE household_id = $1', r.t) USING cudze;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, r.t || ': cudzych nie da się usunąć';
    ile := ile + 1;
  END LOOP;
  BEGIN
    INSERT INTO budzet.osoby (household_id, nazwa) VALUES (cudze, 'obcy');
    ASSERT false, 'zapis do cudzego gospodarstwa odrzucony';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- RPC modułu Prąd: działają i liczą tylko własne gospodarstwo.
  PERFORM * FROM energia.model_zwrotu(10);
  PERFORM * FROM energia.model_zwrotu_podsumowanie(10);
  PERFORM * FROM energia.zmiany_efekt(14);
  RETURN ile;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sprawdz(uuid, uuid) TO authenticated;

-- Wzorzec: tyle tabel z household_id musi zostać sprawdzonych.
SELECT count(*) AS tabel FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
 WHERE c.relnamespace IN ('budzet'::regnamespace, 'energia'::regnamespace) AND c.relkind = 'r' AND a.attname = 'household_id' \gset
SELECT set_config('test.tabel', :'tabel', true) \g /dev/null
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true) \g /dev/null
DO $$ BEGIN
  ASSERT pg_temp.sprawdz('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222')
    = current_setting('test.tabel')::int, 'A: wszystkie tabele sprawdzone';
END $$;
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', true) \g /dev/null
DO $$ BEGIN
  ASSERT pg_temp.sprawdz('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111')
    = current_setting('test.tabel')::int, 'B: wszystkie tabele sprawdzone';
  -- część wspólna
  ASSERT (SELECT array_agg(household_id::text) FROM public.profiles) = ARRAY['22222222-2222-2222-2222-222222222222'], 'B widzi swój profil';
  BEGIN
    UPDATE public.profiles SET household_id = '11111111-1111-1111-1111-111111111111';
    ASSERT false, 'zmiana gospodarstwa odrzucona';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
ROLLBACK;

-- ── 3. Rejestracja: prawdziwa handle_new_user z migration/007 ───────────────
BEGIN;
ALTER TABLE auth.users ADD COLUMN raw_user_meta_data jsonb;
\ir ../../migration/007_auto_create_household.sql
INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES ('eeeeeeee-0000-0000-0000-00000000000e', 'e@test', '{"display_name":"E"}');
DO $$ BEGIN
  ASSERT (SELECT p.display_name = 'E' AND h.name = 'E' FROM public.profiles p JOIN public.households h ON h.id = p.household_id
           WHERE p.id = 'eeeeeeee-0000-0000-0000-00000000000e'), 'nowe konto dostaje profil i gospodarstwo';
END $$;
ROLLBACK;

-- ── 4. migracja → rollback → migracja ───────────────────────────────────────
\ir :cofniecie
DO $$ BEGIN
  ASSERT test_164.zmienione_dane() = '', 'rollback zmienił dane: ' || test_164.zmienione_dane();
  ASSERT test_164.roznice('test_164.przed') = '', E'rollback: katalog inny niż przed migracją:\n' || test_164.roznice('test_164.przed');
END $$;

-- Produkcja: właściciel obiektów nie jest superuserem. Uruchamia ktoś inny, też
-- bez superusera, a właściciel ma po rollbacku zostać ten sam.
BEGIN;
CREATE ROLE test_164_wlasciciel;
CREATE ROLE test_164_wykonawca IN ROLE test_164_wlasciciel;
GRANT USAGE, CREATE ON SCHEMA public, budzet TO test_164_wlasciciel;
GRANT USAGE ON SCHEMA extensions TO test_164_wlasciciel;
SELECT format('ALTER TABLE %s OWNER TO test_164_wlasciciel', oid::regclass) FROM pg_class
 WHERE relnamespace IN ('public'::regnamespace, 'budzet'::regnamespace) AND relkind IN ('r', 'v') \gexec
SELECT format('ALTER FUNCTION %s OWNER TO test_164_wlasciciel', oid::regprocedure) FROM pg_proc
 WHERE pronamespace IN ('public'::regnamespace, 'budzet'::regnamespace) \gexec
CREATE TABLE test_164.inny_wlasciciel AS SELECT * FROM test_164.obraz();
SET LOCAL ROLE test_164_wykonawca;
\ir :migracja
\ir :cofniecie
RESET ROLE;
DO $$ BEGIN
  ASSERT test_164.roznice('test_164.inny_wlasciciel') = '',
    E'rollback bez superusera: katalog inny niż przed migracją:\n' || test_164.roznice('test_164.inny_wlasciciel');
END $$;
ROLLBACK;

-- Migracja nie czeka na blokadę bez końca (ustawienie żyje do końca transakcji).
BEGIN;
SET LOCAL lock_timeout = 0;
\ir :migracja
DO $$ BEGIN
  ASSERT current_setting('lock_timeout') = '5s', 'migracja: lock_timeout ' || current_setting('lock_timeout');
END $$;
ROLLBACK;
BEGIN;
\ir :migracja
SET LOCAL lock_timeout = 0;
\ir :cofniecie
DO $$ BEGIN
  ASSERT current_setting('lock_timeout') = '5s', 'rollback: lock_timeout ' || current_setting('lock_timeout');
END $$;
ROLLBACK;

-- ── 5. Nieznana zależność zatrzymuje migrację i nic nie znika ───────────────
-- Każdy przypadek w transakcji wycofywanej na końcu; \ir z błędem przerwałby
-- test, więc ON_ERROR_STOP jest na chwilę wyłączone.
\echo '(niżej pięć oczekiwanych ERROR)'
\set VERBOSITY terse
\set ON_ERROR_STOP off
BEGIN;
CREATE VIEW energia.obcy AS SELECT id FROM public.transakcje;
\ir :migracja
\set stan1 :LAST_ERROR_SQLSTATE
ROLLBACK;
BEGIN;
CREATE FUNCTION energia.obca() RETURNS bigint LANGUAGE plpgsql AS 'BEGIN RETURN (SELECT count(*) FROM public.osoby); END';
\ir :migracja
\set stan2 :LAST_ERROR_SQLSTATE
ROLLBACK;
BEGIN;
CREATE FUNCTION public.obca() RETURNS bigint LANGUAGE sql SET search_path = public AS 'SELECT count(*) FROM osoby';
\ir :migracja
\set stan3 :LAST_ERROR_SQLSTATE
ROLLBACK;
BEGIN;
CREATE FUNCTION public.obca(j jsonb) RETURNS jsonb LANGUAGE plpgsql AS 'BEGIN RETURN kolejka_dodaj(j); END';
\ir :migracja
\set stan4 :LAST_ERROR_SQLSTATE
ROLLBACK;
BEGIN;
CREATE POLICY obca ON energia.taryfy FOR SELECT USING (household_id IN (SELECT household_id FROM public.osoby));
\ir :migracja
\set stan5 :LAST_ERROR_SQLSTATE
ROLLBACK;
\set ON_ERROR_STOP on
\set VERBOSITY default
SELECT set_config('test.stany', concat_ws(' ', :'stan1', :'stan2', :'stan3', :'stan4', :'stan5'), false) \g /dev/null
DO $$ BEGIN
  ASSERT current_setting('test.stany') = '2BP01 P0001 P0001 P0001 2BP01', 'zależności zatrzymują migrację: ' || current_setting('test.stany');
  ASSERT test_164.roznice('test_164.przed') = '', 'przerwana migracja nic nie usuwa';
END $$;

\ir :migracja
DO $$ BEGIN
  ASSERT test_164.zmienione_dane() = '', 'druga migracja zmieniła dane: ' || test_164.zmienione_dane();
  ASSERT test_164.roznice('test_164.po') = '', E'druga migracja: inny wynik niż pierwsza:\n' || test_164.roznice('test_164.po');
END $$;
\echo 'OK: warstwa zgodności usunięta, budzet i energia działają'
