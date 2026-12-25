-- Cofa 20261225150000_energia_widoki.sql (#168). Nie kasuje danych — same widoki
-- i funkcja; tabele energia zostają. Bez CASCADE: jeśli coś późniejszego (#169)
-- zależy od widoków, rollback ma się zatrzymać, a nie usunąć to po cichu.
DROP VIEW IF EXISTS energia.v_wydajnosc;
DROP VIEW IF EXISTS energia.v_zmiany_efekt;
DROP FUNCTION IF EXISTS energia.zmiany_efekt(int);
DROP VIEW IF EXISTS energia.v_profil_godzinowy;
DROP VIEW IF EXISTS energia.v_sezony;
DROP VIEW IF EXISTS energia.v_miesieczne;
DROP VIEW IF EXISTS energia.v_dzienne;
