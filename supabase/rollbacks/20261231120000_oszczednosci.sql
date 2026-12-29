-- Cofa 20261231120000_oszczednosci.sql (#291).
-- KASUJE DANE: konta i salda oszczędności. Przed rollbackiem na produkcji zrób kopię
-- (`supabase db dump --data-only --schema budzet`). Transakcji i reszty budzet nie dotyka.
-- Bez CASCADE: gdy coś późniejszego zależy od tych obiektów, rollback ma się zatrzymać.
DROP VIEW IF EXISTS budzet.v_oszczednosci_miesieczne;
DROP VIEW IF EXISTS budzet.v_oszczednosci_konta;
DROP TABLE IF EXISTS budzet.salda_oszczednosci;
DROP TABLE IF EXISTS budzet.konta_oszczednosci;
