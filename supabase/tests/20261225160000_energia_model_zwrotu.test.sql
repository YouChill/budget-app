-- Testy modelu zwrotu (#169). Wartości wyłącznie syntetyczne, liczone ręcznie.
-- Całość w transakcji cofanej na końcu — nie zostawia danych następnym testom.
\set ON_ERROR_STOP on
BEGIN;

-- ── uprawnienia i bezpieczeństwo ────────────────────────────────────────────
DO $$
DECLARE f record; n int := 0;
BEGIN
  FOR f IN SELECT p.oid, p.oid::regprocedure::text AS nazwa, p.prosecdef, p.proconfig, p.provolatile
           FROM pg_proc p WHERE p.pronamespace = 'energia'::regnamespace AND p.proname LIKE 'model\_zwrotu%' LOOP
    n := n + 1;
    ASSERT NOT f.prosecdef, 'SECURITY INVOKER: ' || f.nazwa;
    ASSERT 'search_path=""' = ANY (f.proconfig), 'search_path pusty: ' || f.nazwa;
    ASSERT f.nazwa LIKE '%rdzen%' OR 'jit=off' = ANY (f.proconfig), 'bez JIT (2 s kompilacji): ' || f.nazwa;
    ASSERT f.provolatile = 's', 'STABLE: ' || f.nazwa;
    ASSERT has_function_privilege('authenticated', f.oid, 'EXECUTE'), 'authenticated EXECUTE: ' || f.nazwa;
    ASSERT has_function_privilege('service_role', f.oid, 'EXECUTE'), 'service_role EXECUTE: ' || f.nazwa;
    ASSERT NOT has_function_privilege('anon', f.oid, 'EXECUTE'), 'anon bez EXECUTE: ' || f.nazwa;
  END LOOP;
  ASSERT n = 6, 'sześć funkcji modelu, jest ' || n;
END $$;

-- ── rdzeń: wzory na wartościach rocznych ────────────────────────────────────
-- 2001 bez pompy i bez produkcji, 2002 bez pompy, 2003 z pompą, dalej prognoza
-- ze średniej z 2 lat (2002–2003), prąd +10%, węgiel +20% rocznie.
CREATE TEMP TABLE t_rdzen AS
SELECT * FROM energia.model_zwrotu_rdzen(
  '[{"rok":2003,"pobor":8000,"produkcja":6000,"oddanie":4500,"cena_kwh":1.0,"cena_wegla":1000},
    {"rok":2001,"pobor":4000,"produkcja":null,"oddanie":1000,"cena_kwh":0.5,"cena_wegla":700},
    {"rok":2002,"pobor":3000,"produkcja":5000,"oddanie":4000,"cena_kwh":0.5,"cena_wegla":800}]',
  p_rok_od => 2001, p_horyzont => 2005, p_koszt_netto => 8000, p_wspolczynnik => 0.8, p_lata_sredniej => 2,
  p_rok_pompy => 2003, p_zuzycie_bazowe => 4000, p_wegiel_t_rok => 3, p_wzrost_cen_pradu => 10, p_wzrost_cen_wegla => 20);

DO $$
DECLARE r record; s record;
BEGIN
  ASSERT (SELECT array_agg(rok ORDER BY rok) FROM t_rdzen) = ARRAY[2001,2002,2003,2004,2005], 'lata od uruchomienia do horyzontu';
  ASSERT (SELECT array_agg(czy_prognoza ORDER BY rok) FROM t_rdzen) = ARRAY[false,false,false,true,true], 'dane / prognoza';
  ASSERT (SELECT array_agg(z_pompa ORDER BY rok) FROM t_rdzen) = ARRAY[false,false,true,true,true], 'lata z pompą';

  SELECT * INTO r FROM t_rdzen WHERE rok = 2001;
  ASSERT r.autokonsumpcja IS NULL AND r.zuzycie IS NULL, 'brak produkcji → autokonsumpcja i zużycie puste';
  ASSERT r.rachunek = 1600, 'rachunek: (4000 − 0,8 × 1000) × 0,5';
  ASSERT r.rachunek_bez = 2000, 'bez pompy i bez produkcji: pobór × cena';
  ASSERT r.wegiel = 0, 'rok bez pompy: bez węgla';
  ASSERT r.oszczednosc = 400 AND r.skumulowana = 400 AND r.pozostalo = 7600, '2001: oszczędność';

  SELECT * INTO r FROM t_rdzen WHERE rok = 2002;
  ASSERT r.autokonsumpcja = 1000 AND r.zuzycie = 4000, 'autokonsumpcja = produkcja − oddanie';
  ASSERT r.rachunek = 0, 'nadwyżka oddania nie daje ujemnego rachunku';
  ASSERT r.rachunek_bez = 2000, 'rok bez pompy: zużycie całkowite × cena';
  ASSERT r.skumulowana = 2400, '2002: narastająco';

  SELECT * INTO r FROM t_rdzen WHERE rok = 2003;
  ASSERT r.rachunek = 4400 AND r.rachunek_bez = 4000 AND r.wegiel = 3000, 'rok z pompą: zużycie bazowe i węgiel';
  ASSERT r.oszczednosc = 2600 AND r.skumulowana = 5000, '2003: strata na prądzie odejmuje się od węgla';

  SELECT * INTO r FROM t_rdzen WHERE rok = 2004;
  ASSERT r.pobor = 5500 AND r.produkcja = 5500 AND r.oddanie = 4250, 'prognoza = średnia z 2 ostatnich pełnych lat';
  ASSERT r.cena_kwh = 1.1 AND r.cena_wegla = 1200, 'wzrost cen w procentach';
  ASSERT r.rachunek = 2310 AND r.rachunek_bez = 4400 AND r.wegiel = 3600 AND r.oszczednosc = 5690, '2004: prognoza';
  SELECT * INTO r FROM t_rdzen WHERE rok = 2005;
  ASSERT r.cena_kwh = 1.21 AND r.cena_wegla = 1440, 'wzrost składany';
  ASSERT r.skumulowana = 17309 AND r.pozostalo = -9309, '2005: narastająco';

  -- podsumowanie: zwrot w 2004, (8000 − 5000) / 5690 = 0,527 × 365 = 192 dni od 1 stycznia
  SELECT * INTO s FROM energia.model_zwrotu_podsumowanie_rdzen(
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.rok DESC) FROM t_rdzen m), 8000, '2001-03-01', 2);
  ASSERT s.data_zwrotu = '2004-07-11', 'dzień zwrotu: ' || s.data_zwrotu;
  ASSERT s.okres_zwrotu_lat = 3.36, 'okres od uruchomienia: ' || s.okres_zwrotu_lat;
  ASSERT s.ostatni_rok_danych = 2003 AND s.zaoszczedzone = 5000 AND s.pozostalo = 3000, 'stan na koniec ostatniego roku danych';
  ASSERT s.oszczednosc_roczna = 2300, 'średnia oszczędność z 2 ostatnich lat danych';
  ASSERT round(s.krotnosc, 6) = 2.163625, 'krotność do horyzontu';
  ASSERT s.przeplywy = ARRAY[-8000, 400, 2000, 2600, 5690, 6619]::numeric[], 'przepływy do IRR';

  -- zwrot dokładnie na koniec roku → 365 dni od 1 stycznia; brak zwrotu → NULL
  SELECT * INTO s FROM energia.model_zwrotu_podsumowanie_rdzen(
    (SELECT jsonb_agg(to_jsonb(m)) FROM t_rdzen m), 5000, '2001-01-01', 2);
  ASSERT s.data_zwrotu = '2004-01-01' AND s.okres_zwrotu_lat = 3, 'zwrot na koniec roku';
  ASSERT (SELECT p.data_zwrotu FROM energia.model_zwrotu_podsumowanie_rdzen(
    (SELECT jsonb_agg(to_jsonb(m)) FROM t_rdzen m), 17309, '2001-01-01', 2) p) = '2006-01-01', 'zwrot dokładnie na horyzoncie';
  SELECT * INTO s FROM energia.model_zwrotu_podsumowanie_rdzen(
    (SELECT jsonb_agg(to_jsonb(m)) FROM t_rdzen m), 20000, '2001-01-01', 2);
  ASSERT s.data_zwrotu IS NULL AND s.okres_zwrotu_lat IS NULL AND s.zaoszczedzone = 5000, 'brak zwrotu do horyzontu';
END $$;

-- luka w cenach: suma od tego roku pusta, a nie zaniżona; wzrost NULL = 0
DO $$
DECLARE m record;
BEGIN
  SELECT array_agg(x.cena_kwh ORDER BY rok) AS ceny, array_agg(x.skumulowana ORDER BY rok) AS suma INTO m
  FROM energia.model_zwrotu_rdzen(
    '[{"rok":2001,"pobor":100,"oddanie":0,"cena_kwh":1},{"rok":2002,"pobor":100,"oddanie":0},
      {"rok":2003,"pobor":100,"oddanie":0,"cena_kwh":2}]',
    2001, 2004, 10, 0.8, 3, NULL, NULL, NULL, NULL, NULL) x;
  ASSERT m.ceny = ARRAY[1, NULL, 2, 2]::numeric[], 'luka w cenach zostaje pusta, dalej ostatnia cena';
  ASSERT (SELECT x.czy_prognoza AND x.pobor = 100 AND x.oddanie = 10 FROM energia.model_zwrotu_rdzen(
    '[{"rok":2001,"pobor":100,"oddanie":10,"cena_kwh":1},{"rok":2002,"pobor":900}]',
    2001, 2002, 10, 0.8, 3, NULL, NULL, NULL, NULL, NULL) x WHERE x.rok = 2002), 'rok bez oddania to prognoza';
  -- bez żadnego pełnego roku: puste wyniki, nie rachunek 0 zł i fikcyjny zwrot
  ASSERT (SELECT count(*) = 3 AND count(x.rachunek) = 0 AND count(x.oszczednosc) = 0 AND count(x.skumulowana) = 0
                 AND count(x.pozostalo) = 0
          FROM energia.model_zwrotu_rdzen('[{"rok":2001,"cena_kwh":1,"cena_wegla":1000}]',
                                          2001, 2003, 10, 0.8, 3, 2001, 4000, 3, 0, 0) x), 'brak danych: wszystko puste';
  ASSERT (SELECT p.data_zwrotu IS NULL AND p.zaoszczedzone IS NULL FROM energia.model_zwrotu_podsumowanie_rdzen(
    (SELECT jsonb_agg(to_jsonb(x)) FROM energia.model_zwrotu_rdzen('[{"rok":2001,"cena_kwh":1,"cena_wegla":1000}]',
                                          2001, 2003, 10, 0.8, 3, 2001, 4000, 3, 0, 0) x), 10, '2001-01-01', 3) p), 'brak danych: brak zwrotu';
  ASSERT (SELECT max(x.rok) FROM energia.model_zwrotu_rdzen('[]', 2095, 99999, 1, 0.8, 3, NULL, 1, 1, 0, 0) x) = 2100, 'horyzont najwyżej 2100';
  ASSERT (SELECT max(x.rok) FROM energia.model_zwrotu_rdzen('[]', 2030, NULL, 1, 0.8, 3, NULL, 1, 1, 0, 0) x) = 2035, 'horyzont NULL = 2035';
  -- zwrot w roku uruchomienia nie wypada przed uruchomieniem; prognoza w środku historii
  ASSERT (SELECT p.data_zwrotu = '2001-10-01' AND p.okres_zwrotu_lat = 0 AND p.lat_prognozy_w_historii = 1
          FROM energia.model_zwrotu_podsumowanie_rdzen(
            '[{"rok":2001,"czy_prognoza":false,"oszczednosc":100,"skumulowana":100},
              {"rok":2002,"czy_prognoza":true,"oszczednosc":100,"skumulowana":200},
              {"rok":2003,"czy_prognoza":false,"oszczednosc":100,"skumulowana":300},
              {"rok":2004,"czy_prognoza":true,"oszczednosc":100,"skumulowana":400}]', 50, '2001-10-01', 3) p), 'zwrot ≥ uruchomienie, 1 rok prognozy w historii';
  ASSERT m.suma = ARRAY[0, NULL, NULL, NULL]::numeric[], 'suma pusta od roku bez ceny';
END $$;

-- ── dane z bazy ─────────────────────────────────────────────────────────────
INSERT INTO auth.users VALUES ('cccccccc-0000-0000-0000-00000000000c', 'c@test');
INSERT INTO public.households (id, name) VALUES ('33333333-3333-3333-3333-333333333333', 'C');
INSERT INTO public.profiles (id, household_id, display_name)
VALUES ('cccccccc-0000-0000-0000-00000000000c', '33333333-3333-3333-3333-333333333333', 'C')
ON CONFLICT (id) DO UPDATE SET household_id = EXCLUDED.household_id;

INSERT INTO energia.inwestycja (household_id, koszt_netto, data_uruchomienia, zuzycie_bazowe_kwh, wegiel_t_rok,
                                lata_sredniej, wzrost_cen_pradu, wzrost_cen_wegla)
VALUES ('33333333-3333-3333-3333-333333333333', 10000, '2021-01-01', 6000, 2, 2, 10, 0);
INSERT INTO energia.instalacja (household_id, od, typ) VALUES
  ('33333333-3333-3333-3333-333333333333', '2021-01-01', 'pv'),
  ('33333333-3333-3333-3333-333333333333', '2022-07-01', 'pompa');
INSERT INTO energia.ceny_wegla (household_id, rok, cena_t_brutto)
VALUES ('33333333-3333-3333-3333-333333333333', 2020, 900), ('33333333-3333-3333-3333-333333333333', 2023, 1500);

-- 2020 (przed uruchomieniem) nie wchodzi do modelu ani średniej.
-- 2021: 200 kWh/mies. w I półroczu, 100 w II; od 2022-04 tylko produkcja
-- (pobór 9999 to pułapka: tych wartości model nie może użyć).
INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh, produkcja_kwh, oddanie_kwh)
SELECT '33333333-3333-3333-3333-333333333333', m::date,
       CASE WHEN m < '2021-01-01' THEN 5000 WHEN m < '2021-07-01' THEN 200 WHEN m < '2022-04-01' THEN 100 ELSE 9999 END,
       150,
       CASE WHEN m < '2022-04-01' THEN 50 ELSE 9999 END
FROM generate_series(timestamp '2020-01-01', '2023-12-01', '1 month') m;

-- Licznik 2022-03-19 – 2024-05-10: 1 kWh poboru i 0,5 kWh oddania na godzinę po
-- bilansowaniu. Marzec 2022 to pułapka (podwójne liczenie). Wartości surowe
-- celowo inne (7), a przez 51 dni puste; 2023 w części szacowany.
INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh, szacunek)
SELECT '33333333-3333-3333-3333-333333333333', g,
       CASE WHEN g BETWEEN '2023-07-01' AND '2023-08-20' THEN NULL ELSE 7 END, 7, 1, 0.5,
       g >= '2023-05-01 00:00 Europe/Warsaw' AND g < '2023-07-31 00:00 Europe/Warsaw'
FROM generate_series('2022-03-19 00:00 Europe/Warsaw'::timestamptz, '2024-05-10 23:00 Europe/Warsaw', '1 hour') g;
-- brakująca jesienna godzina
DELETE FROM energia.licznik_godzinowy WHERE household_id = '33333333-3333-3333-3333-333333333333' AND od = '2022-10-30 00:00Z';
-- pierwsze godziny 2023 i nowej taryfy od 1.07.2022 w Warszawie = 23:00 / 22:00 UTC dnia poprzedniego
UPDATE energia.licznik_godzinowy SET pobor_bil_kwh = 101
WHERE household_id = '33333333-3333-3333-3333-333333333333' AND od IN ('2022-12-31 23:00Z', '2022-06-30 22:00Z');

INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto, cena_ponad_limit_brutto, limit_kwh) VALUES
  ('33333333-3333-3333-3333-333333333333', '2021-01-01', '2021-06-15', 'G11', 0.5, NULL, NULL),
  ('33333333-3333-3333-3333-333333333333', '2021-06-16', '2022-06-30', 'G11', 0.6, NULL, NULL),
  ('33333333-3333-3333-3333-333333333333', '2022-07-01', '2022-12-31', 'G11', 0.8, NULL, NULL),
  ('33333333-3333-3333-3333-333333333333', '2023-01-01', '2023-12-31', 'G11', 0.7, 1.0, 3000),
  ('33333333-3333-3333-3333-333333333333', '2024-01-01', '2024-06-30', 'G11', 0.7, 1.0, 1500),
  ('33333333-3333-3333-3333-333333333333', '2024-07-01', '2024-12-31', 'G11', 0.9, NULL, NULL);

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-00000000000c', false) \g /dev/null

DO $$
DECLARE
  r record;
  -- 2022: 300 z odczytów + 275 dni × 24 h (jesienna godzina brakuje) + 100; 2023: 8760 + 100
  p22 constant numeric := 7000;
  p23 constant numeric := 8860;
  sr  constant numeric := (7000 + 8860) / 2.0;
BEGIN
  SELECT * INTO r FROM energia.model_zwrotu_dane_roczne() d WHERE d.rok = 2022;
  ASSERT r.pelny AND r.miesiecy_pelnych = 12, '2022: odczyty + licznik = rok pełny';
  ASSERT r.pobor = p22, '2022: bez podwójnego liczenia, jest ' || r.pobor;
  ASSERT r.oddanie = 150 + 3300, '2022: oddanie po bilansowaniu, jest ' || r.oddanie;
  ASSERT r.produkcja = 1800, '2022: produkcja z 12 miesięcy odczytów';
  ASSERT r.godzin_bez_odczytu = 1, '2022: brak jednej jesiennej godziny, jest ' || r.godzin_bez_odczytu;
  SELECT * INTO r FROM energia.model_zwrotu_dane_roczne() d WHERE d.rok = 2023;
  ASSERT r.pelny AND r.pobor = p23 AND r.godzin_bez_odczytu = 0, '2023: rok w strefie Warszawy, zmiana czasu bez luk';
  ASSERT r.godzin_szacunku = 91 * 24, '2023: szacunki się liczą';
  SELECT * INTO r FROM energia.model_zwrotu_dane_roczne() d WHERE d.rok = 2024;
  ASSERT NOT r.pelny AND r.miesiecy_pelnych = 4 AND r.produkcja IS NULL, '2024: maj w toku nie jest pełny';

  ASSERT (SELECT min(m.rok) = 2021 AND max(m.rok) = 2035 AND count(*) = 15 FROM energia.model_zwrotu() m), 'domyślny horyzont 2035';
  ASSERT (SELECT array_agg(m.rok ORDER BY m.rok) FROM energia.model_zwrotu() m WHERE NOT m.czy_prognoza) = ARRAY[2021,2022,2023], 'lata z danymi';
  ASSERT (SELECT array_agg(m.rok ORDER BY m.rok) FROM energia.model_zwrotu(2024) m WHERE m.z_pompa) = ARRAY[2023,2024], 'pompa od 1.07.2022 → pierwszy rok 2023';

  -- 2021: czerwiec dzieli się na dwie taryfy po 15 dni; waga = pobór, nie dni
  SELECT * INTO r FROM energia.model_zwrotu(2025) m WHERE m.rok = 2021;
  ASSERT round(r.cena_kwh, 9) = round((1100 * 0.5 + 700 * 0.6) / 1800, 9), '2021: cena ważona poborem, jest ' || r.cena_kwh;
  ASSERT r.pobor = 1800 AND r.zuzycie = 1800 + 1800 - 600, '2021: bez pompy zużycie całkowite';
  ASSERT r.cena_wegla IS NULL AND r.wegiel = 0, '2021: brak ceny węgla nie szkodzi bez pompy';

  SELECT * INTO r FROM energia.model_zwrotu(2025) m WHERE m.rok = 2022;
  ASSERT round(r.cena_kwh, 9) = round((2484 * 0.6 + 4516 * 0.8) / 7000, 9), '2022: cena z obu źródeł, doba w strefie Warszawy, jest ' || r.cena_kwh;

  -- 2023: „wariant B” — 6000 kWh domu bez instalacji: 3000 w limicie, 3000 po 1,00
  SELECT * INTO r FROM energia.model_zwrotu(2025) m WHERE m.rok = 2023;
  ASSERT round(r.cena_kwh, 9) = 0.85, '2023: limit mrożenia, jest ' || r.cena_kwh;
  ASSERT round(r.rachunek, 6) = round((8860 - 0.8 * 4380) * r.cena_kwh, 6), '2023: rachunek na sumach rocznych';
  ASSERT round(r.rachunek_bez, 6) = round(6000 * r.cena_kwh, 6) AND r.wegiel = 3000, '2023: zużycie bazowe i węgiel';

  -- 2024 (rok niepełny): średnia z 2022–2023; cena jak w 2023, półrocza po 3000 kWh (6/12, nie 182/366)
  SELECT * INTO r FROM energia.model_zwrotu(2025) m WHERE m.rok = 2024;
  ASSERT r.czy_prognoza AND r.pobor = sr, '2024: rok niepełny w całości z prognozy';
  ASSERT round(r.cena_kwh, 9) = round((1500 * 0.7 + 1500 * 1.0 + 3000 * 0.9) / 6000, 9), '2024: cena prognozy, jest ' || r.cena_kwh;
  ASSERT round((SELECT m.cena_kwh FROM energia.model_zwrotu(2025) m WHERE m.rok = 2025), 9) = round(r.cena_kwh * 1.1, 9),
    '2025: cena ostatniego roku × (1 + wzrost)';

  ASSERT (SELECT array_agg(c.metoda ORDER BY c.rok) FROM energia.model_zwrotu_ceny_pradu() c)
       = ARRAY['pobor','pobor','limit','limit'], 'metoda ważenia: limit w części roku obejmuje cały rok';
  ASSERT (SELECT sum(c.dni_bez_taryfy) FROM energia.model_zwrotu_ceny_pradu() c) = 0, 'pełne pokrycie taryfami';

  -- podsumowanie zgodne z modelem
  SELECT * INTO r FROM energia.model_zwrotu_podsumowanie();
  ASSERT r.koszt_netto = 10000 AND r.ostatni_rok_danych = 2023, 'podsumowanie: koszt i ostatni rok danych';
  ASSERT r.zaoszczedzone = (SELECT m.skumulowana FROM energia.model_zwrotu() m WHERE m.rok = 2023), 'podsumowanie: zaoszczędzone';
  ASSERT cardinality(r.przeplywy) = 16, 'podsumowanie: koszt i 15 lat';
  ASSERT r.data_zwrotu IS NOT NULL
     AND extract(year FROM r.data_zwrotu) = (SELECT min(m.rok) FROM energia.model_zwrotu() m WHERE m.pozostalo <= 0), 'podsumowanie: rok zwrotu';
  ASSERT cardinality((SELECT p.przeplywy FROM energia.model_zwrotu_podsumowanie(2025) p)) = 6, 'podsumowanie: horyzont z parametru';
END $$;

-- parametry działają od razu (brak cache)
DO $$
DECLARE przed record; po record;
BEGIN
  SELECT * INTO przed FROM energia.model_zwrotu(2025) m WHERE m.rok = 2025;
  ASSERT (SELECT round(p.oszczednosc_roczna, 6) FROM energia.model_zwrotu_podsumowanie() p)
       = (SELECT round(avg(m.oszczednosc), 6) FROM energia.model_zwrotu() m WHERE m.rok IN (2022, 2023)), 'oszczędność roczna z lata_sredniej = 2';
  ASSERT (SELECT max(m.rok) FROM energia.model_zwrotu(NULL) m) = 2035, 'p_horyzont NULL';
  UPDATE energia.inwestycja SET koszt_netto = koszt_netto + 1;
  SELECT * INTO po FROM energia.model_zwrotu(2025) m WHERE m.rok = 2025;
  ASSERT po.pozostalo = przed.pozostalo + 1, 'koszt_netto';
  UPDATE energia.inwestycja SET lata_sredniej = 1;
  SELECT * INTO po FROM energia.model_zwrotu(2025) m WHERE m.rok = 2025;
  ASSERT po.pobor = 8860, 'lata_sredniej';
  UPDATE energia.inwestycja SET lata_sredniej = 10;
  SELECT * INTO po FROM energia.model_zwrotu(2025) m WHERE m.rok = 2025;
  ASSERT round(po.pobor, 6) = round((1800 + 7000 + 8860) / 3.0, 6), 'rok sprzed uruchomienia nie wchodzi do średniej';
  UPDATE energia.inwestycja SET wzrost_cen_pradu = 0, wzrost_cen_wegla = 50;
  SELECT * INTO po FROM energia.model_zwrotu(2025) m WHERE m.rok = 2025;
  ASSERT po.cena_kwh = (SELECT m.cena_kwh FROM energia.model_zwrotu(2025) m WHERE m.rok = 2024), 'wzrost_cen_pradu';
  ASSERT po.cena_wegla = 1500 * 2.25, 'wzrost_cen_wegla';
  UPDATE energia.inwestycja SET koszt_netto = koszt_netto - 1, lata_sredniej = 2, wzrost_cen_pradu = 10, wzrost_cen_wegla = 0;
END $$;

-- kompletność: każda zmiana cofana wyjątkiem P0001
DO $$
DECLARE d record;
BEGIN
  BEGIN  -- 72 brakujące godziny w miesiącu: jeszcze pełny
    DELETE FROM energia.licznik_godzinowy WHERE od >= '2023-02-10 00:00Z' AND od < '2023-02-13 00:00Z';
    SELECT * INTO d FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023;
    ASSERT d.pelny AND d.godzin_bez_odczytu = 72, '72 h luki nie zamienia roku w prognozę';
    -- wiersz bez wartości po bilansowaniu = brak odczytu, choć surowe są
    UPDATE energia.licznik_godzinowy SET pobor_bil_kwh = NULL WHERE od = '2023-02-20 00:00Z';
    SELECT * INTO d FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023;
    ASSERT NOT d.pelny AND d.miesiecy_pelnych = 11, '73 h luki: miesiąc niepełny';
    ASSERT (SELECT m.czy_prognoza AND m.pobor = (1800 + 7000) / 2.0 FROM energia.model_zwrotu(2025) m WHERE m.rok = 2023), 'rok z niepełnym miesiącem: prognoza z lat pełnych';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- wiersz z pustym samym oddaniem też jest brakiem odczytu
    UPDATE energia.licznik_godzinowy SET oddanie_bil_kwh = NULL WHERE od = '2023-02-20 00:00Z';
    ASSERT (SELECT x.godzin_bez_odczytu FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023) = 1, 'puste oddanie = brak odczytu';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- limit roczny: 56 h w trzech miesiącach = 168 h, potem jedna więcej
    DELETE FROM energia.licznik_godzinowy l USING (VALUES ('2023-02-10 00:00Z'::timestamptz), ('2023-04-10 00:00Z'), ('2023-06-10 00:00Z')) v(o)
    WHERE l.od >= v.o AND l.od < v.o + interval '56 hours';
    ASSERT (SELECT x.pelny AND x.godzin_bez_odczytu = 168 FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023), '168 h w roku: jeszcze pełny';
    DELETE FROM energia.licznik_godzinowy WHERE od = '2023-10-10 00:00Z';
    ASSERT (SELECT NOT x.pelny AND x.miesiecy_pelnych = 12 FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023), '169 h w roku: niepełny';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- miesiąc bez żadnego wiersza (czerwiec 2022 = 720 h) liczy się do braków
    DELETE FROM energia.licznik_godzinowy WHERE od >= '2022-06-01 00:00 Europe/Warsaw' AND od < '2022-07-01 00:00 Europe/Warsaw';
    ASSERT (SELECT NOT x.pelny AND x.miesiecy_pelnych = 11 AND x.godzin_bez_odczytu = 721
            FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2022), 'miesiąc bez wierszy w godzinach bez odczytu';
    ASSERT (SELECT p.lat_prognozy_w_historii FROM energia.model_zwrotu_podsumowanie() p) = 1, '2022 to prognoza w środku historii';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- luki w taryfach: część roku i cały rok
    DELETE FROM energia.taryfy WHERE od IN ('2022-07-01', '2023-01-01');
    ASSERT (SELECT array_agg(c.dni_bez_taryfy ORDER BY c.rok) FROM energia.model_zwrotu_ceny_pradu() c) = ARRAY[0, 184, 365, 0], 'dni bez taryfy';
    ASSERT (SELECT c.cena_kwh IS NULL FROM energia.model_zwrotu_ceny_pradu() c WHERE c.rok = 2023), 'rok bez taryfy: cena pusta';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- druga pompa (wymiana) nie przesuwa pierwszego roku z pompą
    INSERT INTO energia.instalacja (household_id, od, typ) VALUES ('33333333-3333-3333-3333-333333333333', '2024-02-01', 'pompa');
    ASSERT (SELECT min(m.rok) FROM energia.model_zwrotu(2025) m WHERE m.z_pompa) = 2023, 'liczy się pierwsza pompa';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- dane urywają się godzinę przed końcem grudnia
    DELETE FROM energia.licznik_godzinowy WHERE od >= '2023-12-31 23:00 Europe/Warsaw';
    ASSERT (SELECT NOT x.pelny AND x.miesiecy_pelnych = 11 FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023), 'grudzień bez ostatniej godziny jest w toku';
    INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_bil_kwh, oddanie_bil_kwh)
    VALUES ('33333333-3333-3333-3333-333333333333', '2023-12-31 23:00 Europe/Warsaw', 1, 0.5);
    ASSERT (SELECT x.pelny FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2023), 'ostatnia godzina domyka rok';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- licznik zaczyna się godzinę po początku kwietnia 2022
    DELETE FROM energia.licznik_godzinowy WHERE od < '2022-04-01 01:00 Europe/Warsaw';
    ASSERT (SELECT NOT x.pelny FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2022), 'pierwszy miesiąc licznika zaczęty w trakcie';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- brak odczytu w 2021 i brak miesiąca produkcji w 2022
    UPDATE energia.odczyty_miesieczne SET oddanie_kwh = NULL WHERE miesiac = '2021-05-01';
    UPDATE energia.odczyty_miesieczne SET produkcja_kwh = NULL WHERE miesiac = '2022-11-01';
    ASSERT (SELECT NOT x.pelny FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2021), 'miesiąc bez oddania: rok niepełny';
    ASSERT (SELECT x.pelny AND x.produkcja IS NULL FROM energia.model_zwrotu_dane_roczne() x WHERE x.rok = 2022), '11 miesięcy produkcji: pusta, nie zaniżona';
    ASSERT (SELECT m.zuzycie IS NULL AND m.rachunek_bez = m.pobor * m.cena_kwh FROM energia.model_zwrotu(2025) m WHERE m.rok = 2022), 'bez produkcji: pobór × cena';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- pompa do 30.06 → rok montażu; limit na przełomie lat dzielony po miesiącach
    UPDATE energia.instalacja SET od = '2022-06-30' WHERE typ = 'pompa';
    ASSERT (SELECT m.z_pompa FROM energia.model_zwrotu(2025) m WHERE m.rok = 2022), 'pompa od 30.06.2022 → 2022 z pompą';
    DELETE FROM energia.taryfy WHERE od >= '2021-06-16';
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto, cena_ponad_limit_brutto, limit_kwh)
    VALUES ('33333333-3333-3333-3333-333333333333', '2022-01-01', '2023-12-31', 'G11', 0.5, 1.0, 7300);
    ASSERT (SELECT round(m.cena_kwh, 9) = round((3650 * 0.5 + 2350 * 1.0) / 6000, 9) FROM energia.model_zwrotu(2025) m WHERE m.rok = 2022), 'limit dzielony między lata';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- miesiąc częściowy wg dni: limit od 15.02 (14 z 28 dni lutego)
    DELETE FROM energia.taryfy WHERE od >= '2023-01-01';
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto, cena_ponad_limit_brutto, limit_kwh) VALUES
      ('33333333-3333-3333-3333-333333333333', '2023-01-01', '2023-02-14', 'G11', 0.5, NULL, NULL),
      ('33333333-3333-3333-3333-333333333333', '2023-02-15', '2023-12-31', 'G11', 0.7, 1.0, 3000),
      ('33333333-3333-3333-3333-333333333333', '2024-01-01', '2024-06-30', 'G11', 0.5, NULL, NULL),
      ('33333333-3333-3333-3333-333333333333', '2024-07-01', '2024-12-31', 'G11', 0.9, NULL, NULL);
    ASSERT (SELECT round(c.cena_kwh, 9) = round((750 * 0.5 + 3000 * 0.7 + 2250 * 1.0) / 6000, 9)
            FROM energia.model_zwrotu_ceny_pradu() c WHERE c.rok = 2023), 'limit: miesiąc częściowy';
    ASSERT (SELECT c.metoda = 'dni' AND round(c.cena_kwh, 9) = round((182 * 0.5 + 184 * 0.9) / 366, 9)
            FROM energia.model_zwrotu_ceny_pradu() c WHERE c.rok = 2024), 'prognoza bez limitu: waga = dni';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- taryfa bez daty końca: znana do końca bieżącego roku, potem wzrost
    INSERT INTO energia.taryfy (household_id, od, taryfa, cena_kwh_brutto, cena_ponad_limit_brutto, limit_kwh)
    VALUES ('33333333-3333-3333-3333-333333333333', '2025-01-01', 'G11', 0.8, 1.2, 1000);
    SELECT array_agg(round(m.cena_kwh, 6) ORDER BY m.rok) AS c INTO d
    FROM energia.model_zwrotu(extract(year FROM now() AT TIME ZONE 'Europe/Warsaw')::int + 1) m
    WHERE m.rok >= extract(year FROM now() AT TIME ZONE 'Europe/Warsaw')::int;
    ASSERT d.c[1] = round((1000 * 0.8 + 5000 * 1.2) / 6000, 6), 'bieżący rok: obowiązująca taryfa, pełny limit, jest ' || d.c[1];
    ASSERT abs(d.c[2] - d.c[1] * 1.1) < 0.00001, 'następny rok: wzrost';
    RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;

-- ── izolacja gospodarstw ────────────────────────────────────────────────────
-- A nie ma parametrów inwestycji → pusty stan, nie błąd
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM energia.model_zwrotu()), 'A bez parametrów: pusto';
  ASSERT NOT EXISTS (SELECT 1 FROM energia.model_zwrotu_podsumowanie()), 'A bez parametrów: puste podsumowanie';
  INSERT INTO energia.inwestycja (household_id) VALUES ('11111111-1111-1111-1111-111111111111');
  ASSERT NOT EXISTS (SELECT 1 FROM energia.model_zwrotu())
     AND NOT EXISTS (SELECT 1 FROM energia.model_zwrotu_podsumowanie()), 'A bez daty uruchomienia: pusto';
  ASSERT NOT EXISTS (SELECT 1 FROM energia.model_zwrotu_dane_roczne() d WHERE d.rok < 2029), 'A nie widzi danych C';
  DELETE FROM energia.taryfy;
  INSERT INTO energia.inwestycja (household_id, data_uruchomienia, koszt_netto)
  VALUES ('11111111-1111-1111-1111-111111111111', '2021-01-01', 1)
  ON CONFLICT (household_id) DO UPDATE SET data_uruchomienia = EXCLUDED.data_uruchomienia, koszt_netto = 1;
  ASSERT (SELECT count(*) = 5 AND count(m.pobor) = 0 AND count(m.cena_kwh) = 0 FROM energia.model_zwrotu(2025) m), 'A: lata bez danych C';
END $$;
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM energia.model_zwrotu()), 'bez auth.uid(): pusto';
END $$;
RESET ROLE;

-- rola omijająca RLS (jak service_role): filtr gospodarstwa jest w funkcjach
SELECT set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-00000000000c', false) \g /dev/null
INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh, produkcja_kwh, oddanie_kwh)
SELECT '22222222-2222-2222-2222-222222222222', m::date, 777, 777, 777
FROM generate_series(timestamp '2021-01-01', '2022-03-01', '1 month') m;
INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_bil_kwh, oddanie_bil_kwh)
SELECT '22222222-2222-2222-2222-222222222222', g, 50, 50
FROM generate_series('2022-08-01 00:00Z'::timestamptz, '2023-01-02 00:00Z', '1 hour') g;
INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto)
VALUES ('22222222-2222-2222-2222-222222222222', '2021-01-01', '2024-12-31', 'G11', 9);
INSERT INTO energia.ceny_wegla (household_id, rok, cena_t_brutto) VALUES ('22222222-2222-2222-2222-222222222222', 2024, 9);
INSERT INTO energia.instalacja (household_id, od, typ) VALUES ('22222222-2222-2222-2222-222222222222', '2021-01-01', 'pompa');
CREATE TEMP TABLE t_bez_rls AS SELECT * FROM energia.model_zwrotu();
CREATE TEMP TABLE t_bez_rls_p AS SELECT * FROM energia.model_zwrotu_podsumowanie();
GRANT SELECT ON t_bez_rls, t_bez_rls_p TO authenticated;
SET ROLE authenticated;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM t_bez_rls) = 15 AND (SELECT count(*) FROM t_bez_rls_p) = 1, 'bez RLS: tylko gospodarstwo C';
  ASSERT NOT EXISTS (SELECT * FROM t_bez_rls EXCEPT SELECT * FROM energia.model_zwrotu()), 'bez RLS wynik ten sam';
  ASSERT (SELECT p = q FROM t_bez_rls_p p, energia.model_zwrotu_podsumowanie() q), 'bez RLS podsumowanie to samo';
END $$;
RESET ROLE;

ROLLBACK;
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
\echo 'OK: testy modelu zwrotu przeszły'
