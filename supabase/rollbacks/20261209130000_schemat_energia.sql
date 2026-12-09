-- Cofa 20261209130000_schemat_energia.sql (#165).
-- KASUJE DANE: wszystkie tabele modułu Prąd (licznik, pompa, pogoda, taryfy,
-- faktury, inwestycja…). Przed rollbackiem na produkcji zrób kopię
-- (`supabase db dump --data-only --schema energia`) i usuń `energia`
-- z „Exposed schemas”, inaczej PostgREST zgłasza błąd brakującego schematu.
-- btree_gist zostaje — rozszerzenie jest wspólne i nie przechowuje danych.
DROP SCHEMA IF EXISTS energia CASCADE;
