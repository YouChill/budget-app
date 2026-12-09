-- Testy schematu budzet (#162). Uruchamiane przez migration/tests/run_sql_tests.sh
-- po migracjach 014+ (z ich danymi testowymi) i po tej migracji.
--
-- 1. asercje po zwykłym wdrożeniu (schemat tworzony przez migrację),
-- 2. bezpiecznik: migracja na NIEPUSTYM schemacie budzet przerywa się,
-- 3. wariant produkcji 2026-12-09: rollback → pusty schemat budzet utworzony
--    ręcznie z USAGE → migracja → te same asercje.
\set ON_ERROR_STOP on

\ir 20261209120000_schemat_budzet.asercje.sql

\ir ../rollbacks/20261209120000_schemat_budzet.sql

-- ── bezpiecznik ────────────────────────────────────────────────────────────
-- db push wykonuje plik w jednej transakcji — symulujemy to BEGIN … ROLLBACK.
CREATE TABLE budzet.__obcy (id int);
\set ON_ERROR_STOP off
BEGIN;
\ir ../migrations/20261209120000_schemat_budzet.sql
-- Blok DO z bezpiecznikiem jest ostatnią instrukcją migracji, więc LAST_ERROR to
-- jego RAISE. Gdyby po nim doszły kolejne instrukcje, zobaczymy 25P02 i test
-- zrobi się czerwony (bezpieczna strona).
\set guard_sqlstate :LAST_ERROR_SQLSTATE
\set guard_msg :LAST_ERROR_MESSAGE
ROLLBACK;
\set ON_ERROR_STOP on
SELECT :'guard_sqlstate' = 'P0001' AND :'guard_msg' LIKE 'Schemat budzet istnieje i nie jest pusty%' AS guard_ok \gset
\if :guard_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'migracja na niepustym schemacie budzet powinna się przerwać'; END $$;
\endif
DO $$ BEGIN ASSERT (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.transakcje')) = 'r',
  'po przerwanej migracji transakcje zostają w public'; END $$;
DROP TABLE budzet.__obcy;

-- ── wariant produkcji: pusty schemat utworzony ręcznie ───────────────────
DROP SCHEMA budzet;
CREATE SCHEMA budzet;
GRANT USAGE ON SCHEMA budzet TO authenticated, service_role;
\ir ../migrations/20261209120000_schemat_budzet.sql
\ir 20261209120000_schemat_budzet.asercje.sql
