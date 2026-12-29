-- Przed migracją #164: usuwa atrapę, której nie ma na produkcji, dodaje dane A i B
-- do każdej tabeli i zapisuje obraz katalogu oraz odcisk danych. Porównują się
-- z nimi …contract.test.sql i …contract.rollback.test.sql.
\set ON_ERROR_STOP on

-- Jednoargumentowa match_category_rules z 016_revoke.test.sql (tylko CI).
DROP FUNCTION public.match_category_rules(uuid);
DROP FUNCTION budzet.match_category_rules(uuid);

-- Każda tabela obu schematów ma mieć wiersz A i wiersz B.
INSERT INTO budzet.transakcje_dowody (household_id, zrodlo, zrodlo_id, data, kwota_pelna)
  SELECT id, 'csv', 'c164-' || name, '2026-11-01', -1 FROM public.households WHERE name IN ('A', 'B');
INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument)
  SELECT id, 'c164', name FROM public.households WHERE name IN ('A', 'B');
INSERT INTO budzet.kontrahenci_aliasy (household_id, wzorzec, typ_wzorca, kontrahent)
  SELECT id, 'C164', 'opis', 'c164' FROM public.households WHERE name IN ('A', 'B');
INSERT INTO budzet.reguly_rozpoznawania (household_id, keyword, kategoria)
  SELECT id, 'c164', 'Inne' FROM public.households WHERE name IN ('A', 'B');
INSERT INTO budzet.budzety (household_id, kategoria, rok)
  SELECT id, 'C164', 2026 FROM public.households WHERE name IN ('A', 'B');
INSERT INTO budzet.osoby (household_id, nazwa)
  SELECT id, 'c164' FROM public.households WHERE name IN ('A', 'B');
INSERT INTO budzet.category_rules (household_id, description, kategoria)
  SELECT id, 'c164', 'Inne' FROM public.households WHERE name IN ('A', 'B');
INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh, zrodlo)
  SELECT id, '2031-01-01 00:00+01', 1, 0, 1, 0, 'elicznik_csv'
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, cwu_kwh, chlodzenie_kwh, temp_zewn_c)
  SELECT id, '2031-01-01', 10, 2, 0, -1.5
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.pogoda_dzienna (household_id, data, temp_sr_c, temp_min_c, temp_max_c, naslonecznienie_kwh_m2)
  SELECT id, '2031-01-01', 0, -5, 5, 1
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto)
  SELECT id, '2031-01-01', '2031-12-31', 'G11', 1
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.faktury (household_id, numer, data_wystawienia, okres_od, okres_do, kwota_brutto, zuzycie_kwh, typ)
  SELECT id, 'TEST/C164', '2031-02-01', '2031-01-01', '2031-01-31', 100, 100, 'rozliczeniowa'
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.inwestycja (household_id, koszt_netto, rok_bazowy)
  SELECT id, 1, 2030
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.ceny_wegla (household_id, rok, cena_t_brutto, zrodlo)
  SELECT id, 2031, 1, 'prognoza'
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.instalacja (household_id, od, typ, moc_kw, opis)
  SELECT id, '2031-01-01', 'pv', 1, 'test'
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.zmiany_ustawien (household_id, od, kategoria, opis, parametry)
  SELECT id, '2031-01-01 12:00+01', 'obnizenie', 'test', '{"obnizenie_k":1}'
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;
INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh)
  SELECT id, '2031-01-01', 1
  FROM public.households WHERE name IN ('A', 'B') ON CONFLICT DO NOTHING;

CREATE SCHEMA test_164;

-- Odcisk danych każdej tabeli wszystkich trzech schematów.
CREATE FUNCTION test_164.odciski() RETURNS TABLE (tabela text, wierszy bigint, md5 text) LANGUAGE plpgsql AS $$
BEGIN
  FOR tabela IN SELECT oid::regclass::text FROM pg_class
                 WHERE relkind = 'r' AND relnamespace::regnamespace::text IN ('public', 'budzet', 'energia') LOOP
    EXECUTE format('SELECT count(*), md5(string_agg(t::text, E''\n'' ORDER BY t::text)) FROM %s t', tabela) INTO wierszy, md5;
    RETURN NEXT;
  END LOOP;
END $$;
CREATE TABLE test_164.dane AS SELECT * FROM test_164.odciski();
CREATE FUNCTION test_164.zmienione_dane() RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(DISTINCT COALESCE(a.tabela, b.tabela), ', '), '')
    FROM test_164.dane a FULL JOIN test_164.odciski() b USING (tabela, wierszy, md5)
   WHERE a.md5 IS NULL OR b.md5 IS NULL $$;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM test_164.dane WHERE wierszy < 2) = 0, 'każda tabela ma dane, inaczej ich utrata przeszłaby niezauważona';
END $$;

-- Wszystko, co katalog wie o public, budzet i energia, tekstem zamiast OID-ów.
CREATE VIEW test_164.katalog AS
WITH s AS (SELECT oid, nspname, nspowner, nspacl FROM pg_namespace WHERE nspname IN ('public', 'budzet', 'energia')),
r AS (SELECT c.* FROM pg_class c JOIN s ON s.oid = c.relnamespace),
f AS (SELECT p.* FROM pg_proc p JOIN s ON s.oid = p.pronamespace)
SELECT 'schemat' AS co, nspname::text AS nazwa,
       jsonb_build_array(nspowner::regrole, (SELECT array_agg(x::text ORDER BY x::text) FROM unnest(nspacl) x),
                         obj_description(oid, 'pg_namespace')) AS opis FROM s
UNION ALL
SELECT 'relacja', oid::regclass::text,
       jsonb_build_array(relkind, relowner::regrole, relpersistence, relrowsecurity, relforcerowsecurity, relreplident,
                         reloptions, (SELECT array_agg(x::text ORDER BY x::text) FROM unnest(relacl) x),
                         obj_description(oid, 'pg_class'),
                         CASE WHEN relkind IN ('v', 'm') THEN pg_get_viewdef(oid) END) FROM r
UNION ALL
SELECT 'kolumna', format('%s.%s', a.attrelid::regclass, a.attname),
       jsonb_build_array(a.attnum, format_type(a.atttypid, a.atttypmod), a.attcollation::regcollation, a.attnotnull,
                         a.attidentity, a.attgenerated, (SELECT array_agg(x::text ORDER BY x::text) FROM unnest(a.attacl) x),
                         pg_get_expr(d.adbin, d.adrelid), col_description(a.attrelid, a.attnum))
  FROM pg_attribute a JOIN r ON r.oid = a.attrelid
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
 WHERE a.attnum > 0 AND NOT a.attisdropped
UNION ALL
SELECT 'funkcja', oid::regprocedure::text,
       jsonb_build_array(proowner::regrole, (SELECT array_agg(x::text ORDER BY x::text) FROM unnest(proacl) x),
                         obj_description(oid, 'pg_proc'), pg_get_functiondef(oid)) FROM f
UNION ALL
SELECT 'reguła', format('%s.%s', w.ev_class::regclass, w.rulename), to_jsonb(pg_get_ruledef(w.oid))
  FROM pg_rewrite w JOIN r ON r.oid = w.ev_class
UNION ALL
SELECT 'trigger', format('%s.%s', t.tgrelid::regclass, t.tgname), jsonb_build_array(pg_get_triggerdef(t.oid), t.tgenabled)
  FROM pg_trigger t WHERE NOT t.tgisinternal
UNION ALL
SELECT 'polityka', format('%s.%s', p.polrelid::regclass, p.polname),
       jsonb_build_array(p.polcmd, p.polpermissive, p.polroles::regrole[]::text[],
                         pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
  FROM pg_policy p JOIN r ON r.oid = p.polrelid
UNION ALL
SELECT 'ograniczenie', format('%s.%s', c.conrelid::regclass, c.conname), to_jsonb(pg_get_constraintdef(c.oid))
  FROM pg_constraint c JOIN s ON s.oid = c.connamespace WHERE c.conrelid <> 0
UNION ALL
SELECT 'indeks', i.indexrelid::regclass::text, to_jsonb(pg_get_indexdef(i.indexrelid))
  FROM pg_index i JOIN r ON r.oid = i.indexrelid
UNION ALL
SELECT 'zależność', pg_describe_object(d.classid, d.objid, d.objsubid),
       jsonb_build_array(pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid), d.deptype)
  FROM pg_depend d
 WHERE (d.classid = 'pg_class'::regclass AND d.objid IN (SELECT oid FROM r))
    OR (d.classid = 'pg_proc'::regclass AND d.objid IN (SELECT oid FROM f))
    OR (d.classid = 'pg_rewrite'::regclass AND d.objid IN (SELECT w.oid FROM pg_rewrite w JOIN r ON r.oid = w.ev_class))
UNION ALL
SELECT 'publikacja', pubname::text, to_jsonb(schemaname || '.' || tablename) FROM pg_publication_tables
UNION ALL
SELECT 'domyślne uprawnienia', format('%s %s', defaclnamespace::regnamespace, defaclobjtype), to_jsonb(defaclacl::text[])
  FROM pg_default_acl;

CREATE FUNCTION test_164.obraz() RETURNS TABLE (wiersz text) LANGUAGE sql
  SET search_path = pg_catalog AS $$ SELECT co || ' | ' || nazwa || ' | ' || opis::text FROM test_164.katalog $$;
CREATE TABLE test_164.przed AS SELECT * FROM test_164.obraz();

-- Różnice w obie strony, z powtórzeniami. Pusty wynik = katalog identyczny.
CREATE FUNCTION test_164.roznice(tabela regclass) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  EXECUTE format($q$SELECT string_agg(x, E'\n') FROM (
      (SELECT 'brakuje: ' || wiersz FROM (SELECT wiersz FROM %1$s EXCEPT ALL SELECT wiersz FROM test_164.obraz()) a)
      UNION ALL
      (SELECT 'nowe:    ' || wiersz FROM (SELECT wiersz FROM test_164.obraz() EXCEPT ALL SELECT wiersz FROM %1$s) b)) y(x)$q$, tabela)
    INTO v;
  RETURN COALESCE(v, '');
END $$;

DO $$ BEGIN
  ASSERT (SELECT count(*) FROM test_164.przed WHERE wiersz LIKE 'relacja | public.% | ["v"%') = 9, 'obraz: 9 widoków';
  ASSERT (SELECT count(*) FROM test_164.przed WHERE wiersz LIKE 'funkcja | public.%' AND wiersz LIKE '%Do usunięcia w #164.%') = 7,
    'obraz: 7 wrapperów z komentarzem';
END $$;
