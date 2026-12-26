-- Cofa 20261230120000_schemat_budzet_contract.sql (#164): odtwarza w public
-- 9 widoków i 7 wrapperów RPC zgodności tak, jak utworzyła je
-- 20261209120000_schemat_budzet.sql (definicje, security_invoker, komentarze,
-- granty). Właściciel jak u obiektu docelowego w budzet. Danych nie dotyka.
--
-- Uruchamiany ręcznie (SQL Editor); db push czyta tylko supabase/migrations/.
-- Potem wpis o migracji musi zniknąć z historii (repair --status reverted),
-- a plik migracji z main, inaczej najbliższy merge usunie warstwę ponownie.

DO $$
DECLARE
  v_tabele constant text[] := ARRAY[
    'transakcje', 'transakcje_dowody', 'budzety', 'kategorie', 'osoby',
    'category_rules', 'reguly_rozpoznawania', 'kontrahenci_aliasy', 'zobowiazania'];
  t text;
  f record;
  g record;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  -- ── Widoki ────────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY v_tabele LOOP
    EXECUTE format('CREATE VIEW public.%I WITH (security_invoker = true) AS SELECT * FROM budzet.%I', t, t);
    EXECUTE format('ALTER VIEW public.%I OWNER TO %s', t,
      (SELECT relowner::regrole FROM pg_class WHERE oid = format('budzet.%I', t)::regclass));
    EXECUTE format('COMMENT ON VIEW public.%I IS %L', t,
      'Zgodność wstecz (#162): widok na budzet.' || t || '. Do usunięcia w #164.');
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', t);
  END LOOP;

  -- ── Wrappery RPC ──────────────────────────────────────────────────────────
  CREATE FUNCTION public.importuj_transakcje(p jsonb) RETURNS jsonb
    LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
    AS 'SELECT budzet.importuj_transakcje($1)';
  CREATE FUNCTION public.import_wstaw_transakcje(p_tx jsonb) RETURNS uuid
    LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
    AS 'SELECT budzet.import_wstaw_transakcje($1)';
  CREATE FUNCTION public.import_zamknij_zobowiazanie(p_zobowiazanie_id uuid, p_transakcja_id uuid) RETURNS boolean
    LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
    AS 'SELECT budzet.import_zamknij_zobowiazanie($1, $2)';
  CREATE FUNCTION public.istniejace_odciski(p_zrodlo text, p_ids text[])
    RETURNS TABLE(zrodlo_id text, transakcja_id uuid)
    LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
    AS 'SELECT * FROM budzet.istniejace_odciski($1, $2)';
  CREATE FUNCTION public.kolejka_dodaj(p jsonb) RETURNS jsonb
    LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
    AS 'SELECT budzet.kolejka_dodaj($1)';
  CREATE FUNCTION public.kolejka_zatwierdz(p jsonb) RETURNS jsonb
    LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
    AS 'SELECT budzet.kolejka_zatwierdz($1)';
  CREATE FUNCTION public.match_category_rules(
      query_embedding extensions.vector, match_threshold double precision, match_count integer, p_household_id uuid)
    RETURNS TABLE(id uuid, description text, kategoria text, podkategoria text, similarity double precision)
    LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
    AS 'SELECT * FROM budzet.match_category_rules($1, $2, $3, $4)';

  -- Granty kopiowane z budzet.<rpc>, jak w 20261209120000 (na produkcji mogą
  -- obejmować inne role niż w testach).
  FOR f IN
    SELECT w.oid::regprocedure AS wrapper, b.proname, b.proowner, b.proacl
      FROM pg_proc b
      JOIN pg_proc w ON w.proname = b.proname AND w.proargtypes = b.proargtypes
                    AND w.pronamespace = 'public'::regnamespace
     WHERE b.pronamespace = 'budzet'::regnamespace
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO %s', f.wrapper, f.proowner::regrole);
    EXECUTE format('COMMENT ON FUNCTION %s IS %L', f.wrapper,
      'Zgodność wstecz (#162): wywołuje budzet.' || f.proname || '. Do usunięcia w #164.');
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.wrapper);
    FOR g IN
      SELECT a.grantee FROM aclexplode(COALESCE(f.proacl, acldefault('f', f.proowner))) a
       WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> f.proowner
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', f.wrapper,
                     CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE g.grantee::regrole::text END);
    END LOOP;
  END LOOP;
END $$;
