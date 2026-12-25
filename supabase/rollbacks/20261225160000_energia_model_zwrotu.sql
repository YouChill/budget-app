-- Cofa 20261225160000_energia_model_zwrotu.sql (#169). Same funkcje — dane zostają.
DROP FUNCTION IF EXISTS energia.model_zwrotu_podsumowanie(int);
DROP FUNCTION IF EXISTS energia.model_zwrotu(int);
DROP FUNCTION IF EXISTS energia.model_zwrotu_ceny_pradu();
DROP FUNCTION IF EXISTS energia.model_zwrotu_dane_roczne();
DROP FUNCTION IF EXISTS energia.model_zwrotu_podsumowanie_rdzen(jsonb, numeric, date, int);
DROP FUNCTION IF EXISTS energia.model_zwrotu_rdzen(jsonb, int, int, numeric, numeric, int, int, numeric, numeric, numeric, numeric);
