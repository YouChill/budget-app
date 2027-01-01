-- Cofa 20270103120000_media_zuzycie.sql (#286, #297). Same widoki i funkcja, danych nie dotyka.
-- Najpierw wycofaj front, który z nich czyta (#287, #298).
DROP VIEW IF EXISTS media.v_zuzycie_miesieczne;
DROP VIEW IF EXISTS media.v_faktury;
DROP FUNCTION IF EXISTS media.pelna_kwota(numeric, numeric, text);
