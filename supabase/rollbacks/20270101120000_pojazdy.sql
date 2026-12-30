-- Cofa 20270101120000_pojazdy.sql (#288).
-- KASUJE DANE: auta i tankowania w schemacie pojazdy. Transakcji w budzet nie dotyka.
-- Przed ręcznym rollbackiem na produkcji:
--   1. zrób kopię (`supabase db dump --data-only --schema pojazdy`),
--   2. usuń `pojazdy` z „Exposed schemas” (Project Settings → Data API), inaczej PostgREST
--      zgłosi błąd brakującego schematu.
-- Bez CASCADE: gdy późniejsza migracja doda coś do schematu pojazdy, rollback ma się zatrzymać.
DROP VIEW IF EXISTS pojazdy.v_miesieczne;
DROP VIEW IF EXISTS pojazdy.v_tankowania;
DROP TABLE IF EXISTS pojazdy.tankowania;
DROP TABLE IF EXISTS pojazdy.auta;
DROP SCHEMA IF EXISTS pojazdy;
