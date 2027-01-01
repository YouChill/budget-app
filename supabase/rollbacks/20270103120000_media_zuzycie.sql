-- Cofa 20270103120000_media_zuzycie.sql (#286, #297). Widoki, funkcje i zakres dat, danych nie dotyka.
-- Najpierw wycofaj front, który z nich czyta (#287, #298).
DROP VIEW IF EXISTS media.v_zuzycie_miesieczne;
DROP FUNCTION IF EXISTS media.zuzycie_dobowe();
DROP VIEW IF EXISTS media.v_faktury;
DROP FUNCTION IF EXISTS media.pelna_kwota(numeric, numeric, text);
ALTER TABLE media.odczyty DROP CONSTRAINT IF EXISTS odczyty_zakres_dat;
ALTER TABLE media.faktury DROP CONSTRAINT IF EXISTS faktury_zakres_dat;
