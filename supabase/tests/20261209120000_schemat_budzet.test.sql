-- Testy schematu budzet (#162). Uruchamiane przez migration/tests/run_sql_tests.sh
-- po migracjach 014+ (z ich danymi testowymi) i po tej migracji.
\set ON_ERROR_STOP on

-- ── 1. Tabele: budzet vs public ─────────────────────────────────────────────
DO $$
DECLARE
  v_frontu text[] := ARRAY['budzety', 'category_rules', 'kategorie', 'kontrahenci_aliasy', 'osoby',
                           'reguly_rozpoznawania', 'transakcje', 'transakcje_dowody', 'zobowiazania'];
  t text;
BEGIN
  FOREACH t IN ARRAY v_frontu LOOP
    ASSERT (SELECT relkind FROM pg_class WHERE oid = to_regclass('budzet.' || t)) = 'r', 'budzet.' || t || ' to tabela';
    ASSERT (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.' || t)) = 'v', 'public.' || t || ' to widok';
    ASSERT (SELECT reloptions @> ARRAY['security_invoker=true'] FROM pg_class WHERE oid = to_regclass('public.' || t)),
      'public.' || t || ': security_invoker (inaczej widok omija RLS)';
    ASSERT (SELECT is_updatable = 'YES' AND is_insertable_into = 'YES' FROM information_schema.views
             WHERE table_schema = 'public' AND table_name = t), 'public.' || t || ' aktualizowalny';
  END LOOP;
  ASSERT (SELECT array_agg(tablename::text ORDER BY tablename) FROM pg_tables WHERE schemaname = 'public')
    = ARRAY['households', 'profiles'], 'w public zostały tylko profiles i households';
  ASSERT (SELECT array_agg(viewname::text ORDER BY viewname) FROM pg_views WHERE schemaname = 'public') = v_frontu,
    'w public tylko widoki zgodności';
  ASSERT (SELECT count(*) FROM pg_tables WHERE schemaname = 'budzet' AND tablename NOT LIKE 'transakcje\_backup\_%') = 9,
    '9 tabel modułu w budzet (kopie transakcje_backup_* pomijane — w CI ich nie ma)';
END $$;

-- ── 2. RLS i polityki ───────────────────────────────────────────────────────
-- Liczby polityk jak w atrapie (supabase_stub.sql + 014 + reguły), bez kopii
-- transakcje_backup_* (na produkcji 0 polityk); migracja sama
-- porównuje je ze stanem sprzed przeniesienia i przerywa się przy różnicy.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t, c.relrowsecurity FROM pg_class c
            WHERE c.relnamespace = 'budzet'::regnamespace AND c.relkind = 'r' LOOP
    ASSERT r.relrowsecurity, r.t || ': RLS włączone';
  END LOOP;
  ASSERT (SELECT jsonb_object_agg(c.relname, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid))
            FROM pg_class c WHERE c.relnamespace = 'budzet'::regnamespace AND c.relkind = 'r'
             AND c.relname NOT LIKE 'transakcje\_backup\_%')
    = '{"transakcje":1,"transakcje_dowody":4,"zobowiazania":4,"kontrahenci_aliasy":4,"reguly_rozpoznawania":4,
        "kategorie":4,"budzety":4,"osoby":4,"category_rules":3}'::jsonb, 'polityki przeszły z tabelami';
  ASSERT (SELECT count(*) FROM pg_policy WHERE polrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'v')) = 0,
    'widoki bez własnych polityk (RLS liczy się na tabeli bazowej)';
END $$;

-- ── 3. Funkcje ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_funkcje text[] := ARRAY['dowody_straznik', 'import_wstaw_transakcje', 'import_zamknij_zobowiazanie',
                            'importuj_transakcje', 'istniejace_odciski', 'kolejka_dodaj', 'kolejka_zatwierdz',
                            'match_category_rules', 'zobowiazania_touch'];
  r record;
BEGIN
  ASSERT (SELECT array_agg(DISTINCT proname::text ORDER BY proname::text) FROM pg_proc WHERE pronamespace = 'budzet'::regnamespace)
    = v_funkcje, 'wszystkie funkcje w budzet';
  ASSERT to_regprocedure('public.handle_new_user()') IS NOT NULL, 'handle_new_user zostaje w public';
  ASSERT to_regprocedure('public.profiles_lock_household()') IS NOT NULL, 'profiles_lock_household zostaje w public';
  ASSERT to_regprocedure('public.dowody_straznik()') IS NULL AND to_regprocedure('public.zobowiazania_touch()') IS NULL,
    'funkcje triggerów bez wrapperów';

  FOR r IN SELECT p.oid, p.proname, p.proconfig, p.prosrc, p.prosecdef FROM pg_proc p WHERE p.pronamespace = 'budzet'::regnamespace LOOP
    ASSERT r.proconfig[1] LIKE 'search_path=budzet, public%', r.oid::regprocedure || ': search_path = budzet, public';
    ASSERT r.prosrc !~ '\mpublic\.(?!profiles\M)', r.oid::regprocedure || ': odwołania tylko do public.profiles';
  END LOOP;
  ASSERT (SELECT proconfig FROM pg_proc WHERE oid = to_regprocedure('budzet.importuj_transakcje(jsonb)'))
    = ARRAY['search_path=budzet, public'], 'importuj_transakcje: search_path';
  ASSERT (SELECT proconfig FROM pg_proc WHERE proname = 'match_category_rules' AND pronamespace = 'budzet'::regnamespace AND pronargs = 4)
    = ARRAY['search_path=budzet, public, extensions'], 'match_category_rules: search_path z extensions';
  ASSERT (SELECT prosecdef FROM pg_proc WHERE proname = 'match_category_rules' AND pronamespace = 'budzet'::regnamespace AND pronargs = 4),
    'match_category_rules nadal SECURITY DEFINER (bez zmian zachowania)';
  ASSERT NOT (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('budzet.kolejka_zatwierdz(jsonb)')), 'kolejka_zatwierdz SECURITY INVOKER';

  -- wrappery
  FOR r IN SELECT p.oid, p.proname, p.prosecdef, p.proconfig, p.provolatile, p.proacl FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_funkcje) LOOP
    ASSERT NOT r.prosecdef, r.oid::regprocedure || ': wrapper SECURITY INVOKER';
    ASSERT r.proconfig = ARRAY['search_path=""'], r.oid::regprocedure || ': wrapper z pustym search_path';
    ASSERT (SELECT array_agg(x::text ORDER BY x::text) FROM unnest(r.proacl) x)
         = (SELECT array_agg(x::text ORDER BY x::text) FROM pg_proc b, unnest(b.proacl) x
             WHERE b.pronamespace = 'budzet'::regnamespace AND b.proname = r.proname
               AND pg_get_function_identity_arguments(b.oid) = pg_get_function_identity_arguments(r.oid)),
      r.oid::regprocedure || ': wrapper z tymi samymi grantami co budzet';
    ASSERT r.provolatile = (SELECT b.provolatile FROM pg_proc b WHERE b.pronamespace = 'budzet'::regnamespace AND b.proname = r.proname
                              AND pg_get_function_identity_arguments(b.oid) = pg_get_function_identity_arguments(r.oid)),
      r.oid::regprocedure || ': ta sama zmienność';
  END LOOP;
  ASSERT (SELECT count(DISTINCT proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY (v_funkcje)) = 7,
    '7 wrapperów RPC';

  -- triggery wskazują funkcje w budzet
  ASSERT (SELECT tgfoid FROM pg_trigger WHERE tgrelid = 'budzet.transakcje_dowody'::regclass AND tgname = 'dowody_straznik')
    = 'budzet.dowody_straznik()'::regprocedure, 'trigger dowody_straznik → budzet';
  ASSERT (SELECT tgfoid FROM pg_trigger WHERE tgrelid = 'budzet.zobowiazania'::regclass AND tgname = 'zobowiazania_touch')
    = 'budzet.zobowiazania_touch()'::regprocedure, 'trigger zobowiazania_touch → budzet';
END $$;

-- ── 4. Uprawnienia ──────────────────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  ASSERT has_schema_privilege('authenticated', 'budzet', 'USAGE'), 'authenticated: USAGE budzet';
  ASSERT has_schema_privilege('service_role', 'budzet', 'USAGE'), 'service_role: USAGE budzet';
  ASSERT NOT has_schema_privilege('anon', 'budzet', 'USAGE'), 'anon bez USAGE budzet';
  FOREACH t IN ARRAY ARRAY['transakcje', 'transakcje_dowody', 'budzety', 'kategorie', 'osoby', 'category_rules',
                           'reguly_rozpoznawania', 'kontrahenci_aliasy', 'zobowiazania'] LOOP
    ASSERT has_table_privilege('authenticated', 'budzet.' || t, 'SELECT, INSERT, UPDATE, DELETE'), 'authenticated: budzet.' || t;
    ASSERT has_table_privilege('authenticated', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE'), 'authenticated: public.' || t;
    ASSERT has_table_privilege('service_role', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE'), 'service_role: public.' || t;
    ASSERT NOT has_table_privilege('anon', 'public.' || t, 'SELECT'), 'anon bez widoku public.' || t;
  END LOOP;
  ASSERT NOT has_function_privilege('anon', 'public.kolejka_zatwierdz(jsonb)', 'EXECUTE'), 'anon bez wrappera kolejka_zatwierdz';
  ASSERT NOT has_function_privilege('anon', 'budzet.kolejka_zatwierdz(jsonb)', 'EXECUTE'), 'anon bez budzet.kolejka_zatwierdz';
  ASSERT NOT has_function_privilege('anon', 'public.importuj_transakcje(jsonb)', 'EXECUTE'), 'anon bez wrappera importuj_transakcje';
  ASSERT has_function_privilege('authenticated', 'public.importuj_transakcje(jsonb)', 'EXECUTE'), 'authenticated: wrapper';
  ASSERT has_function_privilege('authenticated', 'budzet.importuj_transakcje(jsonb)', 'EXECUTE'), 'authenticated: budzet';
  ASSERT NOT has_function_privilege('authenticated', 'budzet.dowody_straznik()', 'EXECUTE'), 'funkcja triggera bez EXECUTE';
END $$;

-- anon: żadnych uprawnień w budzet (decyzja właściciela 2026-12-09). Atrapa,
-- jak produkcja, daje anon pełne granty na tabelach — migracja musi je odebrać.
DO $$
DECLARE r record;
BEGIN
  ASSERT NOT has_schema_privilege('anon', 'budzet', 'USAGE') AND NOT has_schema_privilege('anon', 'budzet', 'CREATE'),
    'anon bez uprawnień do schematu';
  FOR r IN SELECT c.oid, c.relkind FROM pg_class c
            WHERE c.relnamespace = 'budzet'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') LOOP
    ASSERT NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = r.oid AND a.grantee IN (0, 'anon'::regrole)),
      r.oid::regclass || ': ACL bez anon i PUBLIC';
    IF r.relkind = 'S' THEN
      ASSERT NOT has_sequence_privilege('anon', r.oid, 'USAGE, SELECT, UPDATE'), r.oid::regclass || ': anon bez sekwencji';
    ELSE
      ASSERT NOT has_table_privilege('anon', r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
        r.oid::regclass || ': anon bez uprawnień tabeli';
      ASSERT NOT has_any_column_privilege('anon', r.oid, 'SELECT, INSERT, UPDATE, REFERENCES'), r.oid::regclass || ': anon bez kolumn';
    END IF;
  END LOOP;
  FOR r IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'budzet'::regnamespace LOOP
    ASSERT NOT has_function_privilege('anon', r.oid, 'EXECUTE'), r.oid::regprocedure || ': anon bez EXECUTE (także przez PUBLIC)';
  END LOOP;
END $$;

-- ── 5. Izolacja gospodarstw: budzet.<tabela> i widok w public ───────────────
BEGIN;
INSERT INTO budzet.transakcje_dowody (household_id, zrodlo, zrodlo_id, data, kwota_pelna) VALUES
  ('11111111-1111-1111-1111-111111111111', 'csv', 'iz-a', '2026-11-01', -1),
  ('22222222-2222-2222-2222-222222222222', 'csv', 'iz-b', '2026-11-01', -1);
INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument) VALUES
  ('11111111-1111-1111-1111-111111111111', 'iz', 'A/1'), ('22222222-2222-2222-2222-222222222222', 'iz', 'B/1');
INSERT INTO budzet.kontrahenci_aliasy (household_id, wzorzec, typ_wzorca, kontrahent) VALUES
  ('11111111-1111-1111-1111-111111111111', 'IZ A', 'opis', 'iz'), ('22222222-2222-2222-2222-222222222222', 'IZ B', 'opis', 'iz');
INSERT INTO budzet.reguly_rozpoznawania (household_id, keyword, kategoria) VALUES
  ('11111111-1111-1111-1111-111111111111', 'izolacja', 'Inne'), ('22222222-2222-2222-2222-222222222222', 'izolacja', 'Inne');
INSERT INTO budzet.budzety (household_id, kategoria, rok) VALUES
  ('11111111-1111-1111-1111-111111111111', 'Inne', 2026), ('22222222-2222-2222-2222-222222222222', 'Inne', 2026);
INSERT INTO budzet.osoby (household_id, nazwa) VALUES
  ('11111111-1111-1111-1111-111111111111', 'A'), ('22222222-2222-2222-2222-222222222222', 'B');
INSERT INTO budzet.category_rules (household_id, description, kategoria) VALUES
  ('11111111-1111-1111-1111-111111111111', 'iz', 'Inne'), ('22222222-2222-2222-2222-222222222222', 'iz', 'Inne');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true);
DO $$
DECLARE
  t text; s text; n_a int; n_b int;
BEGIN
  FOREACH t IN ARRAY ARRAY['transakcje', 'transakcje_dowody', 'zobowiazania', 'kontrahenci_aliasy', 'reguly_rozpoznawania',
                           'kategorie', 'budzety', 'osoby', 'category_rules'] LOOP
    FOREACH s IN ARRAY ARRAY['budzet', 'public'] LOOP
      EXECUTE format('SELECT count(*) FILTER (WHERE household_id = %L), count(*) FILTER (WHERE household_id <> %L) FROM %I.%I',
                     '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', s, t) INTO n_a, n_b;
      ASSERT n_a > 0, format('A widzi swoje wiersze w %s.%s', s, t);
      ASSERT n_b = 0, format('A nie widzi wierszy B w %s.%s', s, t);
    END LOOP;
  END LOOP;
  -- zapis do cudzego gospodarstwa przez widok i tabelę — odrzucony przez RLS
  FOREACH s IN ARRAY ARRAY['budzet', 'public'] LOOP
    BEGIN
      EXECUTE format('INSERT INTO %I.osoby (household_id, nazwa) VALUES (%L, %L)', s, '22222222-2222-2222-2222-222222222222', 'X');
      ASSERT false, s || '.osoby: insert do gospodarstwa B powinien być odrzucony';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    EXECUTE format('UPDATE %I.osoby SET nazwa = %L WHERE household_id = %L', s, 'X', '22222222-2222-2222-2222-222222222222');
    EXECUTE format('DELETE FROM %I.budzety WHERE household_id = %L', s, '22222222-2222-2222-2222-222222222222');
  END LOOP;
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT nazwa FROM budzet.osoby WHERE household_id = '22222222-2222-2222-2222-222222222222') = 'B', 'A nie zmienił osoby B';
  ASSERT (SELECT count(*) FROM budzet.budzety WHERE household_id = '22222222-2222-2222-2222-222222222222') = 1, 'A nie usunął budżetu B';
END $$;
ROLLBACK;

-- anon: brak dostępu przez widok
BEGIN;
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM 1 FROM public.transakcje;
  ASSERT false, 'anon nie powinien czytać public.transakcje';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
ROLLBACK;

-- ── 6. Scenariusze kolejki/importu (jak w testach 2026-10-25) po przeniesieniu ─
-- Ten sam scenariusz dwa razy: bezpośrednio na budzet.* i przez warstwę zgodności
-- w public (obecny front). Każdy przebieg w transakcji wycofywanej na końcu.
\set sciezka 'budzet, public'
\ir 20261209120000_schemat_budzet.scenariusz.sql
\set sciezka 'public'
\ir 20261209120000_schemat_budzet.scenariusz.sql

\echo 'OK: wszystkie testy schematu budzet przeszły'
