-- Schemat budzet — krok EXPAND (#162, epik #172).
--
-- Dane modułu wydatków przechodzą z public do budzet. W public zostaje część
-- wspólna (profiles, households) oraz — na czas przejścia — warstwa zgodności,
-- dzięki której obecny front, /api/v1 i skrypty działają bez zmian:
--
--   * public.<tabela>  — widok WITH (security_invoker = true) na budzet.<tabela>
--                        (prosty widok = automatycznie aktualizowalny; RLS liczy
--                        się na tabeli bazowej z uprawnieniami wołającego)
--   * public.<rpc>(…)  — cienki wrapper SECURITY INVOKER na budzet.<rpc>(…)
--                        z tymi samymi grantami co funkcja docelowa
--
-- Warstwę zgodności usuwa krok CONTRACT (#164), po przełączeniu frontu (#163).
--
-- Przeniesienie (ALTER … SET SCHEMA) zachowuje OID, dane, granty, polityki RLS,
-- indeksy, ograniczenia i triggery. Ciała funkcji przepisujemy z public.<obiekt>
-- na budzet.<obiekt> (poza public.profiles), a search_path dostaje budzet na
-- początku. Migracja sama sprawdza wynik i przerywa się (cała transakcja), gdy
-- coś się nie zgadza.
--
-- Krok ręczny na produkcji: Project Settings → Data API → Exposed schemas —
-- budzet wystawiony 2026-12-09, energia po #165 (README → „Schematy budzet i energia”).
-- Rollback: supabase/rollbacks/20261209120000_schemat_budzet.sql.

-- IF NOT EXISTS: na produkcji pusty schemat budzet (z USAGE dla authenticated,
-- service_role) utworzono ręcznie i wystawiono w Exposed schemas przed wdrożeniem
-- (2026-12-09), żeby API nie miało przerwy. Bezpiecznik niżej wymaga, żeby był pusty.
CREATE SCHEMA IF NOT EXISTS budzet;
COMMENT ON SCHEMA budzet IS 'Moduł wydatków (budżet domowy). Część wspólna (profiles, households) zostaje w public.';
GRANT USAGE ON SCHEMA budzet TO authenticated, service_role;

DO $$
DECLARE
  -- Tabele używane przez front / api/ — dostają widok zgodności w public.
  v_tabele_frontu text[] := ARRAY[
    'transakcje', 'transakcje_dowody', 'budzety', 'kategorie', 'osoby',
    'category_rules', 'reguly_rozpoznawania', 'kontrahenci_aliasy', 'zobowiazania'];
  -- Pozostałe tabele budżetowe (pg_tables na produkcji 2026-12-09): kopie
  -- zapasowe transakcji. Front ich nie używa → bez widoku. Opcjonalne (w CI ich nie ma).
  v_tabele_inne text[];
  v_tabele   text[];
  v_funkcje  text[] := ARRAY[
    'importuj_transakcje', 'import_wstaw_transakcje', 'import_zamknij_zobowiazanie',
    'istniejace_odciski', 'kolejka_dodaj', 'kolejka_zatwierdz', 'match_category_rules',
    'dowody_straznik', 'zobowiazania_touch'];
  v_nazwy    text;
  v_polityki jsonb;
  v_brak     text;
  v_def      text;
  v_sciezka  text;
  t          text;
  f          record;
  g          record;
BEGIN
  -- Pełna kwalifikacja w tekstach generowanych z katalogu (regprocedure,
  -- pg_get_functiondef). Ustawienie lokalne dla transakcji migracji.
  PERFORM set_config('search_path', 'pg_catalog', true);

  -- Bezpiecznik: schemat utworzony wcześniej (ręcznie) musi być pusty.
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'budzet'::regnamespace)
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'budzet'::regnamespace)
     OR EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = 'budzet'::regnamespace) THEN
    RAISE EXCEPTION 'Schemat budzet istnieje i nie jest pusty — migracja przerwana';
  END IF;

  SELECT array_agg(tablename ORDER BY tablename) INTO v_tabele_inne
    FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'transakcje\_backup\_%';
  v_tabele := v_tabele_frontu || COALESCE(v_tabele_inne, '{}');

  SELECT string_agg(x, ', ') INTO v_brak
    FROM unnest(v_tabele_frontu) x WHERE to_regclass('public.' || quote_ident(x)) IS NULL;
  IF v_brak IS NOT NULL THEN
    RAISE EXCEPTION 'Brak tabel w public: %', v_brak;
  END IF;
  SELECT string_agg(x, ', ') INTO v_brak
    FROM unnest(v_funkcje) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x);
  IF v_brak IS NOT NULL THEN
    RAISE EXCEPTION 'Brak funkcji w public: %', v_brak;
  END IF;

  -- ── 1. Tabele ──────────────────────────────────────────────────────────────
  SELECT jsonb_object_agg(c.relname, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid))
    INTO v_polityki
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (v_tabele);

  FOREACH t IN ARRAY v_tabele LOOP
    EXECUTE format('ALTER TABLE public.%I SET SCHEMA budzet', t);
  END LOOP;

  FOREACH t IN ARRAY v_tabele LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('budzet.%I', t)::regclass) THEN
      RAISE EXCEPTION 'budzet.%: RLS wyłączone', t;
    END IF;
    IF (SELECT count(*) FROM pg_policy WHERE polrelid = format('budzet.%I', t)::regclass) <> (v_polityki ->> t)::int THEN
      RAISE EXCEPTION 'budzet.%: liczba polityk RLS inna niż przed przeniesieniem', t;
    END IF;
  END LOOP;

  SELECT string_agg(tablename, ', ') INTO v_brak
    FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('profiles', 'households');
  IF v_brak IS NOT NULL THEN
    RAISE EXCEPTION 'W public zostały tabele spoza części wspólnej: % — dopisz je do migracji albo do wyjątków', v_brak;
  END IF;

  -- Zakres jak dotąd (granty przeszły z tabelą — to tylko jawny zapis).
  -- Kopie zapasowe celowo pominięte: nie poszerzamy ich grantów.
  FOREACH t IN ARRAY v_tabele_frontu LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON budzet.%I TO authenticated, service_role', t);
  END LOOP;

  -- ── 2. Funkcje ─────────────────────────────────────────────────────────────
  FOR f IN
    SELECT p.oid FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_funkcje)
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET SCHEMA budzet', f.oid::regprocedure);
  END LOOP;

  -- public.<tabela|funkcja> → budzet.<…>; public.profiles zostaje.
  v_nazwy := array_to_string(v_tabele || v_funkcje, '|');
  FOR f IN
    SELECT p.oid, p.proconfig FROM pg_proc p WHERE p.pronamespace = 'budzet'::regnamespace
  LOOP
    v_def := regexp_replace(pg_get_functiondef(f.oid), '\mpublic\.(' || v_nazwy || ')\M', 'budzet.\1', 'g');
    EXECUTE v_def;   -- CREATE OR REPLACE: zachowuje OID, właściciela i granty

    SELECT substr(c, length('search_path=') + 1) INTO v_sciezka
      FROM unnest(f.proconfig) c WHERE c LIKE 'search\_path=%';
    v_sciezka := 'budzet, ' || COALESCE(v_sciezka, 'public');
    EXECUTE format('ALTER FUNCTION %s SET search_path = %s', f.oid::regprocedure, v_sciezka);
  END LOOP;

  SELECT string_agg(p.proname, ', ') INTO v_brak
    FROM pg_proc p
   WHERE p.pronamespace = 'budzet'::regnamespace
     AND p.prosrc ~ ('\mpublic\.(' || v_nazwy || ')\M');
  IF v_brak IS NOT NULL THEN
    RAISE EXCEPTION 'Funkcje w budzet nadal odwołują się do public.<tabela>: %', v_brak;
  END IF;

  -- ── 2a. anon bez żadnych uprawnień w budzet (decyzja właściciela 2026-12-09) ─
  -- Tabele odziedziczyły z public pełne granty anon (domyślne uprawnienia
  -- Supabase), a zobowiazania_touch — EXECUTE dla PUBLIC i anon. Funkcje
  -- triggerów nie potrzebują EXECUTE (sprawdzane tylko przy CREATE TRIGGER).
  -- Rollback przywraca stan sprzed migracji.
  REVOKE ALL ON ALL TABLES IN SCHEMA budzet FROM anon;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA budzet FROM anon;
  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA budzet FROM PUBLIC, anon;

  -- ── 3. Warstwa zgodności w public (usuwa ją #164) ─────────────────────────
  FOREACH t IN ARRAY v_tabele_frontu LOOP
    EXECUTE format('CREATE VIEW public.%I WITH (security_invoker = true) AS SELECT * FROM budzet.%I', t, t);
    EXECUTE format('COMMENT ON VIEW public.%I IS %L', t,
      'Zgodność wstecz (#162): widok na budzet.' || t || '. Do usunięcia w #164.');
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', t);
  END LOOP;

  -- Wrappery RPC: ta sama sygnatura, zmienność i granty co budzet.<rpc>.
  -- Funkcje triggerów nie dostają wrapperów.
  FOR f IN
    SELECT p.oid, p.proname, p.proretset, p.provolatile, p.pronargs, p.proowner, p.proacl, p.provariadic
      FROM pg_proc p
     WHERE p.pronamespace = 'budzet'::regnamespace AND p.prorettype <> 'trigger'::regtype
  LOOP
    IF f.provariadic <> 0 THEN
      RAISE EXCEPTION 'budzet.%: funkcje VARIADIC nieobsługiwane przez wrapper', f.proname;
    END IF;
    v_def := (SELECT string_agg('$' || i, ', ') FROM generate_series(1, f.pronargs) i);
    EXECUTE format(
      'CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE sql %s SECURITY INVOKER SET search_path = '''' AS %L',
      f.proname, pg_get_function_arguments(f.oid), pg_get_function_result(f.oid),
      CASE f.provolatile WHEN 'i' THEN 'IMMUTABLE' WHEN 's' THEN 'STABLE' ELSE 'VOLATILE' END,
      CASE WHEN f.proretset
        THEN format('SELECT * FROM budzet.%I(%s)', f.proname, COALESCE(v_def, ''))
        ELSE format('SELECT budzet.%I(%s)', f.proname, COALESCE(v_def, ''))
      END);
    v_def := format('public.%I(%s)', f.proname, pg_get_function_identity_arguments(f.oid));
    EXECUTE format('COMMENT ON FUNCTION %s IS %L', v_def,
      'Zgodność wstecz (#162): wywołuje budzet.' || f.proname || '. Do usunięcia w #164.');
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_def);
    FOR g IN
      SELECT a.grantee FROM aclexplode(COALESCE(f.proacl, acldefault('f', f.proowner))) a
       WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> f.proowner
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', v_def,
                     CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.grantee::regrole::text) END);
    END LOOP;
  END LOOP;
END $$;

-- Weryfikacja na produkcji po wdrożeniu:
--   SELECT tablename FROM pg_tables WHERE schemaname = 'public';             -- profiles, households
--   SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'budzet'::regnamespace AND relkind = 'r';
--   SELECT viewname FROM pg_views WHERE schemaname = 'public';               -- 9 widoków zgodności
