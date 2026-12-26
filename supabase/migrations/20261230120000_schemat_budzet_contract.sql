-- Schemat budzet — krok CONTRACT (#164, epik #172).
--
-- Usuwa z public warstwę zgodności utworzoną w 20261209120000_schemat_budzet.sql:
-- 9 widoków i 7 wrapperów RPC. W public zostaje część wspólna: households,
-- profiles, handle_new_user() (rejestracja) i profiles_lock_household().
-- Danych nie dotyka: tabele i właściwe funkcje są w budzet.
--
-- Zatrzymuje się w całości (jeden blok DO, więc nic nie znika częściowo), gdy:
--   * obiektu z listy nie ma albo public.<nazwa> jest tabelą, a nie widokiem,
--   * coś od niego zależy (DROP bez CASCADE: widok, polityka, trigger…),
--   * ciało jakiejś funkcji wymienia starą nazwę. Tego DROP nie wykryje, bo
--     Postgres nie zapisuje zależności z tekstu funkcji.
--
-- Stara aplikacja sprzed #163 i skrypty wołające public.<tabela> przestają
-- działać. Rollback: supabase/rollbacks/20261230120000_schemat_budzet_contract.sql.

DO $$
DECLARE
  v_tabele constant text := 'transakcje|transakcje_dowody|budzety|kategorie|osoby|category_rules|'
    'reguly_rozpoznawania|kontrahenci_aliasy|zobowiazania';
  v_rpc constant text := 'importuj_transakcje|import_wstaw_transakcje|import_zamknij_zobowiazanie|'
    'istniejace_odciski|kolejka_dodaj|kolejka_zatwierdz|match_category_rules';
  v_uzywaja text;
BEGIN
  -- Zajęty widok ma przerwać migrację, a nie ustawić za sobą kolejkę zapytań.
  PERFORM set_config('lock_timeout', '5s', true);

  -- Stara nazwa ze schematem albo bez niego. Funkcje ze ścieżką zaczynającą się
  -- od budzet trafiają bez schematu w budzet, więc u nich liczy się tylko „public.”.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_uzywaja
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND NOT (n.nspname = 'public' AND p.proname ~ ('^(' || v_rpc || ')$'))
     AND (p.prosrc ~* ('\mpublic"?\s*\.\s*"?(' || v_tabele || '|' || v_rpc || ')\M')
       OR (COALESCE(array_to_string(p.proconfig, ' '), '') !~ 'search_path="?budzet\M'
           AND (p.prosrc ~* ('\m(from|join|into|update|only|table)\s+"?(' || v_tabele || ')\M(?!"?\s*\.)')
             OR p.prosrc ~* ('(^|[^.\w"])"?(' || v_rpc || ')"?\s*\('))));
  IF v_uzywaja IS NOT NULL THEN
    RAISE EXCEPTION 'Funkcje nadal używają warstwy zgodności w public: %', v_uzywaja;
  END IF;

  DROP VIEW public.transakcje;
  DROP VIEW public.transakcje_dowody;
  DROP VIEW public.budzety;
  DROP VIEW public.kategorie;
  DROP VIEW public.osoby;
  DROP VIEW public.category_rules;
  DROP VIEW public.reguly_rozpoznawania;
  DROP VIEW public.kontrahenci_aliasy;
  DROP VIEW public.zobowiazania;

  DROP FUNCTION public.importuj_transakcje(jsonb);
  DROP FUNCTION public.import_wstaw_transakcje(jsonb);
  DROP FUNCTION public.import_zamknij_zobowiazanie(uuid, uuid);
  DROP FUNCTION public.istniejace_odciski(text, text[]);
  DROP FUNCTION public.kolejka_dodaj(jsonb);
  DROP FUNCTION public.kolejka_zatwierdz(jsonb);
  DROP FUNCTION public.match_category_rules(extensions.vector, double precision, integer, uuid);
END $$;

-- Weryfikacja na produkcji po wdrożeniu:
--   SELECT relname, relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'v', 'm', 'p');
--     -- households r, profiles r
--   SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'public'::regnamespace;
--     -- handle_new_user(), profiles_lock_household()
