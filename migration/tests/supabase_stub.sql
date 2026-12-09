-- Minimalna atrapa Supabase do lokalnych testów migracji (NIE uruchamiać w Supabase).
-- Odtwarza tylko to, czego używają migracje: role, auth.uid(), households,
-- profiles i transakcje w kształcie z produkcji (stan 2026-10-11).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;

-- Supabase trzyma rozszerzenia w schemacie extensions (nie public).
CREATE SCHEMA extensions;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;

CREATE TABLE public.households (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, created_at timestamptz DEFAULT now());
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
  household_id uuid REFERENCES public.households ON DELETE SET NULL,
  display_name text NOT NULL, email text,
  updated_at timestamptz DEFAULT now());
CREATE TABLE public.transakcje (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id),
  data date NOT NULL,
  typ text NOT NULL CHECK (typ = ANY (ARRAY['Wydatek','Przychód'])),
  kwota numeric NOT NULL, kategoria text NOT NULL, podkategoria text,
  osoba text NOT NULL, komentarz text,
  created_by uuid REFERENCES auth.users(id), created_at timestamptz DEFAULT now());
CREATE TABLE public.kategorie (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id),
  typ text NOT NULL CHECK (typ = ANY (ARRAY['Wydatek','Przychód'])),
  kategoria text NOT NULL, podkategoria text);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_select_own ON public.profiles FOR SELECT USING (auth.uid() = id);
-- Jak w 003: update własnego profilu (wszystkie kolumny — to łata 015 zawęża).
CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
ALTER TABLE public.transakcje ENABLE ROW LEVEL SECURITY;
CREATE POLICY transakcje_all ON public.transakcje FOR ALL
  USING (household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid()))
  WITH CHECK (household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid()));

-- W Supabase domyślne uprawnienia dają rolom API dostęp do nowych tabel w public.
GRANT USAGE ON SCHEMA public TO authenticated, anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;

-- ── Tabele budżetowe spoza 014+ (stan produkcji 2026-12-09) — potrzebne do
-- testów przeniesienia do schematu budzet (#162). pgvector nie ma w obrazie
-- postgres:16, więc extensions.vector to domena na float8[] z operatorem <=>.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE DOMAIN extensions.vector AS float8[];
CREATE FUNCTION extensions.atrapa_cosine_distance(float8[], float8[]) RETURNS float8
  LANGUAGE sql IMMUTABLE AS $$ SELECT 0.0::float8 $$;
CREATE OPERATOR extensions.<=> (LEFTARG = float8[], RIGHTARG = float8[], FUNCTION = extensions.atrapa_cosine_distance);
GRANT USAGE ON SCHEMA extensions TO authenticated, anon;

CREATE TABLE public.budzety (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id),
  kategoria text NOT NULL,
  limit_kwota numeric NOT NULL DEFAULT 0,
  miesiac integer CHECK (miesiac IS NULL OR (miesiac >= 1 AND miesiac <= 12)),
  rok integer NOT NULL,
  osoba text,
  zakres text NOT NULL DEFAULT 'monthly' CHECK (zakres = ANY (ARRAY['monthly','yearly'])),
  notatki text,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT budzety_unique_budget UNIQUE NULLS NOT DISTINCT (household_id, kategoria, osoba, zakres, rok, miesiac));
CREATE TABLE public.osoby (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id),
  nazwa text NOT NULL);
CREATE TABLE public.category_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  description text NOT NULL,
  embedding extensions.vector,
  kategoria text NOT NULL,
  podkategoria text,
  source text NOT NULL DEFAULT 'manual' CHECK (source = ANY (ARRAY['manual','import','keyword'])),
  created_at timestamptz NOT NULL DEFAULT now());

DO $$
DECLARE
  t text;
  hh text := 'household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid())';
BEGIN
  FOREACH t IN ARRAY ARRAY['kategorie', 'budzety', 'osoby'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (%s)', t || '_select_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (%s)', t || '_insert_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t || '_update_household', t, hh, hh);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (%s)', t || '_delete_household', t, hh);
  END LOOP;
  ALTER TABLE public.category_rules ENABLE ROW LEVEL SECURITY;
  EXECUTE format('CREATE POLICY "Members can select their household category_rules" ON public.category_rules FOR SELECT USING (%s)', hh);
  EXECUTE format('CREATE POLICY "Members can insert category_rules for their household" ON public.category_rules FOR INSERT WITH CHECK (%s)', hh);
  EXECUTE format('CREATE POLICY "Members can delete their household category_rules" ON public.category_rules FOR DELETE USING (%s)', hh);
END $$;
GRANT ALL ON public.budzety, public.osoby, public.category_rules TO authenticated;

-- Jak na produkcji (004 + 009): SECURITY DEFINER z kontrolą gospodarstwa.
CREATE FUNCTION public.match_category_rules(query_embedding extensions.vector, match_threshold double precision,
                                            match_count integer, p_household_id uuid)
RETURNS TABLE(id uuid, description text, kategoria text, podkategoria text, similarity double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions' AS $function$
  select cr.id, cr.description, cr.kategoria, cr.podkategoria,
         1 - (cr.embedding <=> query_embedding) as similarity
  from public.category_rules cr
  where cr.household_id = p_household_id
    and p_household_id in (select household_id from public.profiles where id = auth.uid())
    and 1 - (cr.embedding <=> query_embedding) > match_threshold
  order by cr.embedding <=> query_embedding
  limit match_count;
$function$;

-- Jak na produkcji (domyślne uprawnienia Supabase): anon ma pełne granty na
-- tabelach w public — RLS odcina wiersze. #162 odbiera je w schemacie budzet.
-- Tylko tabele atrapy: nowe tabele z migracji sprawdzamy bez tego (jak dla
-- authenticated w run_sql_tests.sh).
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon;
