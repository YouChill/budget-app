-- Testy rollbacku schematu budzet (#162). Uruchamiane przez
-- migration/tests/run_sql_tests.sh po supabase/rollbacks/20261209120000_schemat_budzet.sql,
-- przed ponownym wdrożeniem migracji.
\set ON_ERROR_STOP on

DO $$
DECLARE
  v_tabele  text[] := ARRAY['budzety', 'category_rules', 'kategorie', 'kontrahenci_aliasy', 'osoby',
                            'reguly_rozpoznawania', 'transakcje', 'transakcje_dowody', 'zobowiazania'];
  v_funkcje text[] := ARRAY['dowody_straznik', 'import_wstaw_transakcje', 'import_zamknij_zobowiazanie',
                            'importuj_transakcje', 'istniejace_odciski', 'kolejka_dodaj', 'kolejka_zatwierdz',
                            'match_category_rules', 'zobowiazania_touch'];
  r record;
  t text;
BEGIN
  -- schemat i warstwa zgodności zniknęły
  -- schemat zostaje, ale pusty (Exposed schemas na produkcji), z USAGE dla API bez anon
  ASSERT to_regnamespace('budzet') IS NOT NULL, 'schemat budzet zostaje';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'budzet'::regnamespace), 'budzet bez relacji';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'budzet'::regnamespace), 'budzet bez funkcji';
  ASSERT has_schema_privilege('authenticated', 'budzet', 'USAGE'), 'authenticated ma USAGE na budzet';
  ASSERT NOT has_schema_privilege('anon', 'budzet', 'USAGE'), 'anon bez USAGE na budzet';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'public'), 'brak widoków zgodności w public';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ~ '\mbudzet\.'),
    'brak wrapperów i odwołań do budzet w funkcjach public';

  -- tabele z powrotem w public, z RLS i politykami
  FOREACH t IN ARRAY v_tabele LOOP
    ASSERT (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.' || t)) = 'r', 'public.' || t || ' to znowu tabela';
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)), 'public.' || t || ': RLS';
  END LOOP;
  ASSERT (SELECT jsonb_object_agg(c.relname, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid))
            FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (v_tabele))
    = '{"transakcje":1,"transakcje_dowody":4,"zobowiazania":4,"kontrahenci_aliasy":4,"reguly_rozpoznawania":4,
        "kategorie":4,"budzety":4,"osoby":4,"category_rules":3}'::jsonb, 'polityki wróciły z tabelami';

  -- funkcje z powrotem w public: ciała i search_path jak przed migracją
  ASSERT (SELECT array_agg(DISTINCT proname::text ORDER BY proname::text) FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace AND proname = ANY (v_funkcje)) = v_funkcje, 'wszystkie funkcje w public';
  FOR r IN SELECT p.oid, p.proname, p.proconfig, p.pronargs FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_funkcje) LOOP
    IF r.proname = 'match_category_rules' AND r.pronargs <> 4 THEN
      -- Atrapa z 016_revoke.test.sql (tylko CI): przed migracją bez search_path,
      -- rollback nadaje 'public' (założenie opisane w rollbacku) — nie liczymy jej
      -- jako dowodu odtworzenia 1:1, sprawdzamy tylko brak budzet.
      ASSERT array_to_string(r.proconfig, ',') !~ 'budzet', r.oid::regprocedure || ': search_path bez budzet';
    ELSIF r.proname = 'match_category_rules' THEN
      ASSERT r.proconfig = ARRAY['search_path=public, extensions'], r.oid::regprocedure || ': search_path = public, extensions';
    ELSE
      ASSERT r.proconfig = ARRAY['search_path=public'], r.oid::regprocedure || ': search_path = public';
    END IF;
  END LOOP;
  -- ciała 1:1: md5(prosrc) jak w migracjach 014/kolejki — i jak na produkcji 2026-12-09
  FOR r IN SELECT * FROM (VALUES
      ('dowody_straznik()',                         'eb4de02071b7c3c9fb4a5f3bb8f2b84d'),
      ('import_wstaw_transakcje(jsonb)',            '791f302aa1bd2ec5615b56c4033880f8'),
      ('import_zamknij_zobowiazanie(uuid,uuid)',    'e244a7916da9a72a0e1a0b7f38daa76b'),
      ('importuj_transakcje(jsonb)',                '44df951b2f27d98bf587bb84e4ea3cae'),
      ('istniejace_odciski(text,text[])',           '62554f6787a3b225f34ee26d2337f1df'),
      ('kolejka_dodaj(jsonb)',                      '3930332381b54a179f6f656bcb4ab267'),
      ('kolejka_zatwierdz(jsonb)',                  'ab2428ebabf2f2f10b5adc823171aaa3'),
      ('zobowiazania_touch()',                      'c28bbd99ced3dfcd7ff6c2a1298a90e1')) v(f, md5) LOOP
    ASSERT (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.' || r.f)) = r.md5,
      'public.' || r.f || ': ciało identyczne jak przed migracją';
  END LOOP;
  ASSERT (SELECT prosrc ~ '\mpublic\.category_rules\M' FROM pg_proc
           WHERE proname = 'match_category_rules' AND pronamespace = 'public'::regnamespace AND pronargs = 4),
    'match_category_rules: znowu public.category_rules';
  ASSERT (SELECT tgfoid FROM pg_trigger WHERE tgrelid = 'public.transakcje_dowody'::regclass AND tgname = 'dowody_straznik')
    = 'public.dowody_straznik()'::regprocedure, 'trigger dowody_straznik → public';
  ASSERT (SELECT tgfoid FROM pg_trigger WHERE tgrelid = 'public.zobowiazania'::regclass AND tgname = 'zobowiazania_touch')
    = 'public.zobowiazania_touch()'::regprocedure, 'trigger zobowiazania_touch → public';

  -- granty: RPC jak przed migracją, anon przywrócony (stan produkcji 2026-12-09)
  ASSERT has_function_privilege('authenticated', 'public.kolejka_zatwierdz(jsonb)', 'EXECUTE'), 'authenticated: kolejka_zatwierdz';
  ASSERT NOT has_function_privilege('anon', 'public.kolejka_zatwierdz(jsonb)', 'EXECUTE'), 'anon bez kolejka_zatwierdz';
  ASSERT NOT has_function_privilege('anon', 'public.dowody_straznik()', 'EXECUTE'), 'anon bez dowody_straznik';
  ASSERT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                 WHERE p.oid = 'public.zobowiazania_touch()'::regprocedure AND a.grantee = 0)
     AND EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                 WHERE p.oid = 'public.zobowiazania_touch()'::regprocedure AND a.grantee = 'anon'::regrole),
    'zobowiazania_touch: EXECUTE dla PUBLIC i anon';
  IF to_regclass('public.transakcje_backup_20261011') IS NOT NULL THEN
    ASSERT NOT has_table_privilege('anon', 'public.transakcje_backup_20261011', 'SELECT'), 'backup_20261011: anon bez grantów (jak przed)';
  END IF;
  FOREACH t IN ARRAY v_tabele LOOP
    ASSERT has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
      'anon: granty przywrócone na public.' || t;
    ASSERT has_table_privilege('authenticated', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE'), 'authenticated: public.' || t;
  END LOOP;
END $$;

\echo 'OK: rollback schematu budzet przywrócił stan sprzed migracji'
