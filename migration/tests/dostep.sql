-- Sprawdzenie dostępu po każdej migracji (run_sql_tests.sh, #282). Tylko do testów.
--
-- test_dostep.migawka() przed migracją, test_dostep.problemy(tresc_migracji) po niej.
-- Sprawdzane są relacje utworzone przez migrację (także usunięte i utworzone na
-- nowo: nazwa ta sama, oid inny) oraz te, do których dostęp właśnie zniknął.
-- Celowe wyjątki: komentarz w migracji, po jednym na relację:
--   -- BEZ_DATA_API: schemat.nazwa   niewidoczna dla API (dla public wystarczy nazwa)
--   -- TYLKO_ODCZYT: schemat.nazwa   tabela bez zapisu z aplikacji
--   -- BEZ_RLS: schemat.nazwa        tabela bez polityk, np. słownik wspólny dla wszystkich
--   -- OMIJA_RLS: schemat.nazwa      widok, który celowo czyta z uprawnieniami właściciela
-- BEZ_DATA_API działa tylko, gdy relacja naprawdę nie ma żadnego dostępu.
CREATE SCHEMA test_dostep;

-- auth i extensions należą do Supabase. Dostęp do pojedynczych kolumn też jest dostępem.
CREATE VIEW test_dostep.relacje AS
SELECT c.oid, n.nspname AS schemat, c.relname AS nazwa, n.nspname || '.' || c.relname AS pelna,
       c.relkind IN ('r', 'p') AS tabela,
       c.relkind = 'v' AND NOT coalesce(c.reloptions::text[] && ARRAY['security_invoker=true', 'security_invoker=on', 'security_invoker=1'], false) AS omija_rls,
       c.relispartition AS partycja, c.relrowsecurity AS rls,
       u.jest AND has_any_column_privilege('authenticated', c.oid, 'SELECT') AS odczyt,
       u.jest AND has_any_column_privilege('authenticated', c.oid, 'INSERT')
              AND has_any_column_privilege('authenticated', c.oid, 'UPDATE')
              AND has_table_privilege('authenticated', c.oid, 'DELETE') AS zapis,
       u.jest AND (has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE')
              OR has_table_privilege('authenticated', c.oid, 'DELETE')) AS cokolwiek
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 CROSS JOIN LATERAL (SELECT has_schema_privilege('authenticated', n.oid, 'USAGE') AS jest) u
 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
   AND n.nspname !~ '^(pg_|information_schema$|auth$|extensions$|test_)';

CREATE TABLE test_dostep.przed AS SELECT * FROM test_dostep.relacje WITH NO DATA;

CREATE FUNCTION test_dostep.migawka() RETURNS void LANGUAGE sql AS $$
  DELETE FROM test_dostep.przed;
  INSERT INTO test_dostep.przed SELECT * FROM test_dostep.relacje;
$$;

CREATE FUNCTION test_dostep.wyjatek(tresc text, znacznik text, pelna text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM regexp_matches(tresc, '^--[ \t]*' || znacznik || ':[ \t]*([^ \t\r\n]+)[ \t\r]*$', 'gn') m
     WHERE pelna IN (m[1], 'public.' || m[1]));
$$;

-- `moduly_w_public`: czy tabela modułu może się pojawić w public (do #164 tak).
CREATE FUNCTION test_dostep.problemy(tresc text, moduly_w_public boolean DEFAULT false)
RETURNS TABLE (problem text) LANGUAGE sql AS $$
  WITH r AS (
    SELECT r.*, p.oid IS NULL AS nowa,
           coalesce(p.odczyt, true) AND NOT r.odczyt AS brak_odczytu,
           r.tabela AND coalesce(p.zapis, true) AND NOT r.zapis AS brak_zapisu,
           -- Także tabela dawno utworzona, a wystawiona dopiero teraz.
           r.tabela AND NOT r.rls AND (coalesce(p.rls, true) OR (r.cokolwiek AND NOT p.cokolwiek)) AS brak_rls,
           r.omija_rls AND r.cokolwiek AND (p.oid IS NULL OR NOT p.omija_rls OR NOT p.cokolwiek) AS nowe_omijanie,
           r.schemat = 'public' AND p.schemat <> 'public' AS przeniesiona
      FROM test_dostep.relacje r LEFT JOIN test_dostep.przed p USING (oid)
     WHERE (r.cokolwiek OR NOT test_dostep.wyjatek(tresc, 'BEZ_DATA_API', r.pelna))
       -- Partycję czyta się przez tabelę nadrzędną; sama liczy się, gdy wystawiono ją wprost.
       AND (NOT r.partycja OR r.cokolwiek))
  SELECT pelna || ': brak odczytu dla authenticated, Data API zwróci „permission denied”. Dodaj '
         || CASE WHEN tabela THEN 'GRANT SELECT, INSERT, UPDATE, DELETE ON ' ELSE 'GRANT SELECT ON ' END || pelna
         || ' TO authenticated, service_role; (w nowym schemacie także GRANT USAGE ON SCHEMA ' || schemat
         || ' TO authenticated, service_role;) albo -- BEZ_DATA_API: ' || pelna
    FROM r WHERE brak_odczytu AND NOT partycja
  UNION ALL
  SELECT pelna || ': authenticated nie może dodawać, zmieniać i usuwać. Dodaj GRANT INSERT, UPDATE, DELETE albo -- TYLKO_ODCZYT: ' || pelna
    FROM r WHERE brak_zapisu AND NOT brak_odczytu AND NOT partycja AND NOT test_dostep.wyjatek(tresc, 'TYLKO_ODCZYT', pelna)
  UNION ALL
  SELECT pelna || ': tabela bez RLS, każdy zalogowany widziałby dane innych gospodarstw. Dodaj ALTER TABLE '
         || pelna || ' ENABLE ROW LEVEL SECURITY; i polityki albo -- BEZ_RLS: ' || pelna
    FROM r WHERE brak_rls AND NOT test_dostep.wyjatek(tresc, 'BEZ_RLS', pelna)
  UNION ALL
  SELECT pelna || ': widok bez security_invoker omija RLS, więc każdy zalogowany widziałby dane innych gospodarstw. Dodaj WITH (security_invoker = true) albo -- OMIJA_RLS: ' || pelna
    FROM r WHERE nowe_omijanie AND NOT test_dostep.wyjatek(tresc, 'OMIJA_RLS', pelna)
  UNION ALL
  SELECT pelna || ': tabela modułu przeniesiona do public, a tam jest tylko część wspólna'
    FROM r WHERE przeniesiona AND NOT moduly_w_public
  UNION ALL
  SELECT r.pelna || ': nazwa należy do modułu (' || m.pelna || '), a w public jest tylko część wspólna'
    FROM r JOIN test_dostep.relacje m USING (nazwa)
   WHERE r.nowa AND r.schemat = 'public' AND m.schemat <> 'public' AND NOT moduly_w_public;
$$;
