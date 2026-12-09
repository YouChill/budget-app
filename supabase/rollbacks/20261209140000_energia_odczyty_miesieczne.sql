-- Cofa 20261209140000_energia_odczyty_miesieczne.sql (#166).
-- KASUJE DANE: miesięczne odczyty 2019 – 03.2022. Przed rollbackiem na produkcji
-- zrób kopię (`supabase db dump --data-only --table energia.odczyty_miesieczne`).
-- Reszta schematu energia (i funkcja ustaw_zaktualizowano) zostaje.
-- Indeks faktur bez numeru to tylko ograniczenie — faktury zostają.
DROP INDEX IF EXISTS energia.faktury_bez_numeru_uniq;
DROP TABLE IF EXISTS energia.odczyty_miesieczne;
