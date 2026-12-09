-- Cofa 20261209120000_schemat_budzet.sql (#162): usuwa warstwę zgodności
-- (widoki i wrappery w public), przenosi tabele i funkcje z powrotem do public,
-- przywraca ciała funkcji (budzet.<obiekt> → public.<obiekt>) i search_path,
-- zostawia PUSTY schemat budzet (z USAGE). Danych nie kasuje.
-- Schematu nie usuwamy: budzet jest w Exposed schemas na produkcji, a usunięcie
-- wystawionego schematu psuje przeładowanie schema cache PostgREST (całe API).
--
-- Działa tylko przed krokiem CONTRACT (#164) i przed przełączeniem frontu (#163)
-- — po #163 front czyta z schema('budzet') i po rollbacku przestanie działać.
-- Exposed schemas na produkcji zostaw — pusty schemat w API nic nie psuje.

DO $$
DECLARE
  v_tabele  text[];
  v_funkcje text[];
  v_nazwy   text;
  v_def     text;
  v_sciezka text;
  t         text;
  f         record;
BEGIN
  PERFORM set_config('search_path', 'pg_catalog', true);

  SELECT array_agg(c.relname ORDER BY c.relname) INTO v_tabele
    FROM pg_class c WHERE c.relnamespace = 'budzet'::regnamespace AND c.relkind IN ('r', 'p');
  SELECT array_agg(DISTINCT p.proname) INTO v_funkcje
    FROM pg_proc p WHERE p.pronamespace = 'budzet'::regnamespace;

  -- ── 1. Warstwa zgodności ──────────────────────────────────────────────────
  FOR f IN
    SELECT c.relname FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v' AND c.relname = ANY (v_tabele)
  LOOP
    EXECUTE format('DROP VIEW public.%I', f.relname);
  END LOOP;

  FOR f IN
    SELECT p.oid FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_funkcje)
       AND p.prosrc ~ '\mbudzet\.'
  LOOP
    EXECUTE format('DROP FUNCTION %s', f.oid::regprocedure);
  END LOOP;

  -- ── 2. Tabele ─────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY COALESCE(v_tabele, '{}') LOOP
    EXECUTE format('ALTER TABLE budzet.%I SET SCHEMA public', t);
  END LOOP;

  -- ── 3. Funkcje ────────────────────────────────────────────────────────────
  v_nazwy := array_to_string(COALESCE(v_tabele, '{}') || COALESCE(v_funkcje, '{}'), '|');
  FOR f IN SELECT p.oid, p.proconfig FROM pg_proc p WHERE p.pronamespace = 'budzet'::regnamespace LOOP
    EXECUTE format('ALTER FUNCTION %s SET SCHEMA public', f.oid::regprocedure);
    v_def := regexp_replace(pg_get_functiondef(f.oid), '\mbudzet\.(' || v_nazwy || ')\M', 'public.\1', 'g');
    EXECUTE v_def;

    SELECT substr(c, length('search_path=') + 1) INTO v_sciezka
      FROM unnest(f.proconfig) c WHERE c LIKE 'search\_path=%';
    -- Założenie: każda przenoszona funkcja miała przed migracją search_path
    -- (na produkcji 2026-12-09 — wszystkie 9). Funkcja bez search_path dostała
    -- w migracji 'budzet, public' i wraca tu z 'public' — nie 1:1. Dotyczy tylko
    -- atrapy match_category_rules(uuid) z migration/tests/016_revoke.test.sql w CI.
    v_sciezka := regexp_replace(COALESCE(v_sciezka, 'public'), '^budzet,\s*', '');
    EXECUTE format('ALTER FUNCTION %s SET search_path = %s', f.oid::regprocedure, v_sciezka);
  END LOOP;

  -- ── 4. Uprawnienia anon odebrane przez migrację ───────────────────────────
  -- Stan produkcji z 2026-12-09 (aclexplode przed migracją): anon miał pełne
  -- uprawnienia tabeli (domyślne Supabase) na wszystkich przenoszonych tabelach
  -- poza transakcje_backup_20261011, a zobowiazania_touch() — EXECUTE dla
  -- PUBLIC i anon. Sekwencji w schemacie nie było.
  FOREACH t IN ARRAY COALESCE(v_tabele, '{}') LOOP
    CONTINUE WHEN t = 'transakcje_backup_20261011';
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER%s ON public.%I TO anon',
                   CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ', MAINTAIN' ELSE '' END, t);
  END LOOP;
  IF to_regprocedure('public.zobowiazania_touch()') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.zobowiazania_touch() TO PUBLIC, anon;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'budzet'::regnamespace)
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'budzet'::regnamespace)
     OR EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = 'budzet'::regnamespace) THEN
    RAISE EXCEPTION 'Rollback: w schemacie budzet zostały obiekty — sprawdź przed kontynuacją';
  END IF;
END $$;
COMMENT ON SCHEMA budzet IS NULL;
