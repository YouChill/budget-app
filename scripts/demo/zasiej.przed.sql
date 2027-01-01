-- Gospodarstwo demo jak na produkcji: dwie osoby, limity ze starszego roku i miesiąc wypełniony własnymi wydatkami.
INSERT INTO auth.users (id, email) VALUES ('de000000-0000-0000-0000-0000000000aa', 'demo@test') ON CONFLICT DO NOTHING;
DO $$ BEGIN
  DELETE FROM public.profiles WHERE id = 'de000000-0000-0000-0000-0000000000aa';
  INSERT INTO public.households (id, name) VALUES ('a0000000-de00-de00-de00-000000000001', 'Rodzina Demo');
  INSERT INTO public.profiles (id, household_id, display_name) VALUES ('de000000-0000-0000-0000-0000000000aa', 'a0000000-de00-de00-de00-000000000001', 'Demo');
END $$;
INSERT INTO budzet.osoby (household_id, nazwa) VALUES ('a0000000-de00-de00-de00-000000000001', 'Anna'), ('a0000000-de00-de00-de00-000000000001', 'Marek');
INSERT INTO budzet.budzety (household_id, kategoria, limit_kwota, rok, zakres) VALUES ('a0000000-de00-de00-de00-000000000001', 'Jedzenie', 1200, 2020, 'monthly');
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, osoba)
VALUES ('12340000-0000-0000-0000-000000000001', 'a0000000-de00-de00-de00-000000000001', date_trunc('month', now() - interval '3 months')::date, 'Wydatek', 11, 'Jedzenie', 'Anna');
INSERT INTO budzet.transakcje (household_id, data, typ, kwota, kategoria, osoba)
SELECT 'a0000000-de00-de00-de00-000000000001', date_trunc('month', now() - interval '3 months')::date + nr, 'Wydatek', 10 + nr, 'Jedzenie', 'Anna' FROM generate_series(1, 9) nr;
-- Pojedynczy wpis w innym miesiącu nie może go wyłączyć.
INSERT INTO budzet.transakcje (household_id, data, typ, kwota, kategoria, osoba, komentarz)
VALUES ('a0000000-de00-de00-de00-000000000001', date_trunc('month', now() - interval '6 months')::date, 'Wydatek', 7, 'Jedzenie', 'Anna', 'Pojedynczy');

-- Cudze gospodarstwo. run_sql_tests.sh wypełnia je wariantem skryptu z innym id, nazwą i przedrostkiem id.
INSERT INTO public.households (id, name) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Cudze');
INSERT INTO budzet.osoby (household_id, nazwa) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Anna'), ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Marek');
INSERT INTO budzet.budzety (household_id, kategoria, limit_kwota, rok, zakres) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Jedzenie', 900, 2020, 'monthly');
-- Wpisy z przedrostkiem demo: sam przedrostek nie może wystarczyć do usunięcia.
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, osoba)
VALUES ('de000000-1111-1111-1111-111111111111', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '2019-01-01', 'Wydatek', 1, 'X', 'X');
INSERT INTO budzet.zobowiazania (id, household_id, kontrahent, dokument) VALUES ('de000000-2222-2222-2222-222222222222', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'x', 'x');
INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', '2019-01-01', 1);

CREATE SCHEMA test_demo;
-- Skrót zawartości każdej tabeli aplikacji: osobno wiersze demo i wszystkie pozostałe.
CREATE FUNCTION test_demo.skroty() RETURNS TABLE (tabela text, demo boolean, skrot text) LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT n.nspname, c.relname, EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped) AS ma_hh
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname IN ('public', 'budzet', 'energia', 'pojazdy', 'media') LOOP
    RETURN QUERY EXECUTE format('SELECT %L, %s AS d, md5(string_agg(t::text, E''\n'' ORDER BY t::text)) FROM %I.%I t GROUP BY 2', r.nspname || '.' || r.relname,
      CASE WHEN r.ma_hh THEN '(t.household_id IS NOT DISTINCT FROM ''a0000000-de00-de00-de00-000000000001'')' ELSE 'false' END, r.nspname, r.relname);
  END LOOP;
END $$;
