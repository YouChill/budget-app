-- Testy widoków energia (#168). Wartości wyłącznie syntetyczne, dobrane tak, żeby
-- oczekiwane liczby dało się policzyć ręcznie (rachunki w komentarzach).
-- Gospodarstwo C: licznik, pompa, pogoda, PV; D: efekt zmian ustawień.
\set ON_ERROR_STOP on

-- ── struktura i uprawnienia ─────────────────────────────────────────────────
DO $$
DECLARE
  v text;
  widoki constant text[] := ARRAY['v_dzienne','v_miesieczne','v_profil_godzinowy','v_sezony','v_wydajnosc','v_zmiany_efekt'];
BEGIN
  ASSERT (SELECT array_agg(viewname::text ORDER BY viewname) FROM pg_views WHERE schemaname = 'energia') = widoki, 'komplet widoków';
  FOREACH v IN ARRAY widoki LOOP
    ASSERT (SELECT 'security_invoker=true' = ANY (reloptions) FROM pg_class WHERE oid = format('energia.%I', v)::regclass), 'security_invoker: ' || v;
    ASSERT has_table_privilege('authenticated', format('energia.%I', v), 'SELECT'), 'authenticated SELECT: ' || v;
    ASSERT has_table_privilege('service_role', format('energia.%I', v), 'SELECT'), 'service_role SELECT: ' || v;
    ASSERT NOT has_table_privilege('authenticated', format('energia.%I', v), 'INSERT, UPDATE, DELETE'), 'tylko odczyt: ' || v;
    ASSERT NOT has_table_privilege('anon', format('energia.%I', v), 'SELECT'), 'anon bez SELECT: ' || v;
  END LOOP;
  ASSERT (SELECT NOT prosecdef AND 'search_path=""' = ANY (proconfig) FROM pg_proc
          WHERE oid = 'energia.zmiany_efekt(int)'::regprocedure), 'funkcja: SECURITY INVOKER i pusty search_path';
  ASSERT has_function_privilege('authenticated', 'energia.zmiany_efekt(int)', 'EXECUTE'), 'authenticated EXECUTE';
  ASSERT has_function_privilege('service_role', 'energia.zmiany_efekt(int)', 'EXECUTE'), 'service_role EXECUTE';
  ASSERT NOT has_function_privilege('anon', 'energia.zmiany_efekt(int)', 'EXECUTE'), 'anon bez EXECUTE';
END $$;

-- ── dane ────────────────────────────────────────────────────────────────────
INSERT INTO auth.users VALUES ('cccccccc-0000-0000-0000-00000000000c', 'c@test'), ('dddddddd-0000-0000-0000-00000000000d', 'd@test');
INSERT INTO public.households (id, name) VALUES
  ('cccccccc-1111-1111-1111-111111111111', 'C'), ('dddddddd-1111-1111-1111-111111111111', 'D');
INSERT INTO public.profiles (id, household_id, display_name) VALUES
  ('cccccccc-0000-0000-0000-00000000000c', 'cccccccc-1111-1111-1111-111111111111', 'C'),
  ('dddddddd-0000-0000-0000-00000000000d', 'dddddddd-1111-1111-1111-111111111111', 'D');

\set hc '''cccccccc-1111-1111-1111-111111111111'''
\set hd '''dddddddd-1111-1111-1111-111111111111'''

-- C bez wiersza inwestycja: domyślne 18°C i 0,8. D: baza 20°C.
INSERT INTO energia.inwestycja (household_id, temp_bazowa_hdd) VALUES (:hd, 20);

-- Pogoda C: listopad–marzec dni nieparzyste 4°C (14 stopniodni), parzyste −2°C (20);
-- październik 17°C (1); reszta 20°C (0). Nasłonecznienie 2 kWh/m² co dzień.
INSERT INTO energia.pogoda_dzienna (household_id, data, temp_sr_c, naslonecznienie_kwh_m2)
SELECT :hc, x::date,
       CASE WHEN extract(month FROM x) IN (11,12,1,2,3) THEN CASE WHEN extract(day FROM x)::int % 2 = 1 THEN 4 ELSE -2 END
            WHEN extract(month FROM x) = 10 THEN 17 ELSE 20 END, 2.00
FROM generate_series(timestamp '2022-01-01', timestamp '2024-06-30', interval '1 day') x;

-- Licznik C: co godzinę pobór 1, oddanie 0,5 (od 2023-07: 0,4), po bilansowaniu 0,8 / 0,25.
-- Dni mroźne: godzina 3 → 2 kWh, godzina 4 → 0 (suma doby bez zmian).
INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh, szacunek)
SELECT :hc, g,
       CASE WHEN p.temp_sr_c < 0 AND extract(hour FROM l) = 3 THEN 2 WHEN p.temp_sr_c < 0 AND extract(hour FROM l) = 4 THEN 0 ELSE 1 END,
       CASE WHEN l >= '2023-07-01' THEN 0.4 ELSE 0.5 END,
       CASE WHEN l >= '2022-04-01' THEN 0.8 END,
       CASE WHEN l >= '2023-07-01' AND l < '2023-08-01' THEN 2.0 WHEN l >= '2022-04-01' THEN 0.25 END,
       l::date BETWEEN '2023-06-01' AND '2023-06-30'
FROM generate_series(timestamp '2022-03-19' AT TIME ZONE 'Europe/Warsaw',
                     timestamp '2024-06-30 23:00' AT TIME ZONE 'Europe/Warsaw', interval '1 hour') g
CROSS JOIN LATERAL (SELECT g AT TIME ZONE 'Europe/Warsaw' AS l) x
JOIN energia.pogoda_dzienna p ON p.household_id = :hc AND p.data = l::date;
-- 10.02.2023: brak odczytu (surowe NULL, bilans jest); 11.02.2023: brak 5 wierszy (0–4)
UPDATE energia.licznik_godzinowy SET pobor_kwh = NULL, oddanie_kwh = NULL
WHERE household_id = :hc AND (od AT TIME ZONE 'Europe/Warsaw')::date = '2023-02-10';
DELETE FROM energia.licznik_godzinowy
WHERE household_id = :hc AND od >= timestamp '2023-02-11 00:00' AT TIME ZONE 'Europe/Warsaw'
  AND od < timestamp '2023-02-11 05:00' AT TIME ZONE 'Europe/Warsaw';
-- 24.12.2022 (mroźny): szacunek Taurona z zawyżonym profilem
UPDATE energia.licznik_godzinowy SET szacunek = true, pobor_kwh = 9
WHERE household_id = :hc AND (od AT TIME ZONE 'Europe/Warsaw')::date = '2022-12-24';

-- Odczyty miesięczne: od 04.2022 wolno wziąć tylko produkcję (9999 to pułapka),
-- 02.2022 bez oddania; produkcja od 04.2022 wpisana tylko dla części miesięcy
INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh, produkcja_kwh, oddanie_kwh) VALUES
  (:hc, '2020-06-01', NULL, 50, NULL),
  (:hc, '2022-02-01', 300, 100, NULL), (:hc, '2022-03-01', 200, 80, 50), (:hc, '2022-04-01', 9999, 1000, 9999),
  (:hc, '2023-01-01', NULL, 500, NULL), (:hc, '2023-02-01', NULL, 600, NULL), (:hc, '2023-03-01', NULL, 700, NULL),
  (:hc, '2024-08-01', 500, 300, 100);  -- miesiąc bez licznika: pobór i oddanie nie mogą się pojawić
-- PV 4 kWp, od 11.03.2022 10 kWp; moc pompy nie może się liczyć
INSERT INTO energia.instalacja (household_id, od, typ, moc_kw) VALUES
  (:hc, '2020-01-01', 'pv', 4), (:hc, '2022-03-11', 'pv', 10), (:hc, '2022-06-01', 'pompa', 9);

-- Pompa C od 25.01.2023: zimą ogrzewanie = 12 − 0,5·t (4°C → 10, −2°C → 13), październik 1,
-- reszta 0; CWU 3. Sezon 2022/23: ogrzewanie × 1,25 i CWU 4. Przerwa chmury 27.01–03.02.2024.
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, cwu_kwh, temp_zewn_c)
SELECT household_id, data,
       CASE WHEN data BETWEEN '2024-01-27' AND '2024-02-03' THEN NULL
            ELSE CASE WHEN temp_sr_c < 12 THEN 12 - 0.5 * temp_sr_c WHEN temp_sr_c = 17 THEN 1 ELSE 0 END
                 * CASE WHEN data < '2023-07-01' THEN 1.25 ELSE 1 END END,
       CASE WHEN data BETWEEN '2024-01-27' AND '2024-02-03' THEN NULL WHEN data < '2023-07-01' THEN 4 ELSE 3 END,
       temp_sr_c
FROM energia.pogoda_dzienna WHERE household_id = :hc AND data >= '2023-01-25';

-- D: czujnik pompy pokazuje o 1°C więcej niż pogoda (Open-Meteo), więc ogrzewanie = 12,5 − 0,5·czujnik.
-- Sezon 2022/23 — zależność idealnie liniowa, po zmianie dużo zimniej (efekt = 0);
-- sezon 2023/24 — te same temperatury, po zmianie ogrzewanie −2 kWh, CWU 4 → 3.
INSERT INTO energia.pogoda_dzienna (household_id, data, temp_sr_c)
SELECT :hd, x::date,
       CASE WHEN x < '2022-12-01' THEN 9 WHEN x < '2023-01-01' THEN -3 ELSE -1 END
       + CASE WHEN extract(day FROM x)::int % 2 = 0 THEN 1 ELSE -1 END
FROM generate_series(timestamp '2022-11-01', timestamp '2023-12-31', interval '1 day') x
WHERE extract(month FROM x) IN (11, 12);
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, cwu_kwh, temp_zewn_c)
SELECT household_id, data, 12 - 0.5 * temp_sr_c - CASE WHEN data > '2023-12-01' THEN 2 ELSE 0 END,
       CASE WHEN data > '2023-12-01' THEN 3 ELSE 4 END, temp_sr_c + 1
FROM energia.pogoda_dzienna WHERE household_id = :hd;
-- doba zmiany (w południe) ma wartość odstającą — nie może wejść do okien
UPDATE energia.pompa_dzienna SET ogrzewanie_kwh = 99, cwu_kwh = 99 WHERE household_id = :hd AND data = '2023-12-01';
-- sezon 2024/25: tylko 10 dni (200 stopniodni) — poniżej wszystkich progów
INSERT INTO energia.pogoda_dzienna (household_id, data, temp_sr_c)
SELECT :hd, DATE '2024-11-01' + n, CASE WHEN n % 2 = 0 THEN 1 ELSE -1 END FROM generate_series(0, 9) n;
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, cwu_kwh, temp_zewn_c)
SELECT :hd, DATE '2024-11-01' + n, 10 + n, 3, n FROM generate_series(0, 9) n;
-- sezon 2021/22 bez pogody: ogrzewanie = 10 − 0,6t + 0,02t² dla t od −15 do 11; od 12°C wartości odstające
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, temp_zewn_c)
SELECT :hd, DATE '2021-11-01' + n, CASE WHEN n < 27 THEN 10 - 0.6 * (n - 15) + 0.02 * (n - 15) ^ 2 ELSE 500 END, n - 15
FROM generate_series(0, 29) n;
-- wybór modelu w efekcie zmian (t = n − 15, n = 0…26, bez pogody):
--   2019/20: 10 − 0,5t + 0,1t² — wierzchołek w 2,5°C, parabola rośnie w zakresie okien → liniowa;
--   2018/19 (lipiec): 10 − 0,6t + 0,02t², ale okno „przed” sięga czerwca z −20°C, poza zakres → liniowa;
--   2016/17: 30 + t — cieplej = więcej ogrzewania → brak modelu
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, temp_zewn_c)
SELECT :hd::uuid, DATE '2019-11-01' + n, 10 - 0.5 * (n - 15) + 0.1 * (n - 15) ^ 2, n - 15 FROM generate_series(0, 26) n
UNION ALL SELECT :hd::uuid, DATE '2018-07-01' + n, 10 - 0.6 * (n - 15) + 0.02 * (n - 15) ^ 2, n - 15 FROM generate_series(0, 26) n
UNION ALL SELECT :hd::uuid, DATE '2018-06-21' + n, 30, -20 FROM generate_series(0, 9) n
UNION ALL SELECT :hd::uuid, DATE '2016-11-01' + n, 30 + n - 15, n - 15 FROM generate_series(0, 26) n;
INSERT INTO energia.zmiany_ustawien (household_id, od, "do", kategoria, opis)
SELECT :hd, d::timestamp AT TIME ZONE 'Europe/Warsaw', (d + 30)::timestamp AT TIME ZONE 'Europe/Warsaw', 'krzywa', o
FROM (VALUES (DATE '2021-11-14', 'm-kwadrat'), (DATE '2019-11-14', 'm-wierzcholek'), (DATE '2018-07-05', 'm-zakres'), (DATE '2016-11-14', 'm-rosnie')) x(d, o);
--   2015/16: 20 − 0,5t − 0,1t² — rośnie po zimnej stronie (wierzchołek −2,5°C) → liniowa;
--   2014/15: stroma zależność, a po zmianie zero ogrzewania przy 5°C → wartość znormalizowana ujemna
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, temp_zewn_c)
SELECT :hd::uuid, DATE '2015-11-01' + n, 20 - 0.5 * (n - 15) - 0.1 * (n - 15) ^ 2, n - 15 FROM generate_series(0, 26) n
UNION ALL SELECT :hd::uuid, DATE '2014-10-01' + n, 40 - 4 * (n % 10), n % 10 FROM generate_series(0, 39) n
UNION ALL SELECT :hd::uuid, DATE '2014-11-10' + n, 4, 9 FROM generate_series(0, 13) n
UNION ALL SELECT :hd::uuid, DATE '2014-11-24' + n, 0, 5 FROM generate_series(0, 13) n
-- 2013/14: stała temperatura; 2012/13: wąski zakres 9,9–10,1°C, ale prawdziwa parabola
UNION ALL SELECT :hd::uuid, DATE '2013-11-01' + n, 9 + n % 3, 5.3 FROM generate_series(0, 29) n
UNION ALL SELECT :hd::uuid, DATE '2012-11-01' + n, (ARRAY[5.5, 5.0, 4.9])[n % 3 + 1], (ARRAY[9.9, 10.0, 10.1])[n % 3 + 1] FROM generate_series(0, 29) n;
INSERT INTO energia.zmiany_ustawien (household_id, od, "do", kategoria, opis)
SELECT :hd, a::timestamp AT TIME ZONE 'Europe/Warsaw', b::timestamp AT TIME ZONE 'Europe/Warsaw', k, o
FROM (VALUES ('2015-11-14', '2015-12-14', 'krzywa', 'm-zimny'), ('2014-11-24', '2014-12-24', 'krzywa', 'm-ujemny'),
  -- łańcuch: l1 kończy się w chwili startu l2, l2 — o północy pierwszego dnia okna l3; l4 kończy się w oknie l3
  ('2010-01-01', '2010-02-01 12:00', 'krzywa', 'l1'), ('2010-02-01 12:00', '2010-06-10', 'krzywa', 'l2'),
  ('2010-06-24', '2010-08-01', 'krzywa', 'l3'), ('2010-05-01', '2010-06-15 12:00', 'cwu', 'l4')) x(a, b, k, o);
-- moc PV zmieniona 2. dnia miesiąca; w czerwcu 2024 D ma pogodę tylko z jednego dnia
INSERT INTO energia.instalacja (household_id, od, typ, moc_kw) VALUES (:hd, '2024-01-01', 'pv', 4), (:hd, '2024-06-02', 'pv', 10);
INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, produkcja_kwh) VALUES (:hd, '2024-06-01', 100);
-- sezon 2020/21: dwie temperatury z ułamkami — wyznacznik paraboli bliski zera, ale nie zero
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, temp_zewn_c)
SELECT :hd, DATE '2020-11-01' + n, CASE WHEN n % 3 = 0 THEN 9.87 ELSE 9.43 END, CASE WHEN n % 3 = 0 THEN -3.6 ELSE 8.3 END
FROM generate_series(0, 29) n;
INSERT INTO energia.pogoda_dzienna (household_id, data, naslonecznienie_kwh_m2) VALUES (:hd, '2024-06-30', 1), (:hd, '2024-07-01', 1);
-- pogoda bez temperatury: stopniodni NULL, nie 0
INSERT INTO energia.pogoda_dzienna (household_id, data, naslonecznienie_kwh_m2) VALUES (:hd, '2022-10-01', 1);
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh) VALUES (:hd, '2022-10-01', 500);
INSERT INTO energia.zmiany_ustawien (id, household_id, od, "do", kategoria, opis) VALUES
  ('d0000000-0000-0000-0000-000000000001', :hd, timestamp '2022-12-01 00:00' AT TIME ZONE 'Europe/Warsaw', NULL, 'krzywa', 'z1'),
  ('d0000000-0000-0000-0000-000000000002', :hd, timestamp '2023-12-01 12:00' AT TIME ZONE 'Europe/Warsaw',
                                                timestamp '2023-12-10 15:00' AT TIME ZONE 'Europe/Warsaw', 'obnizenie', 'z2'),
  ('d0000000-0000-0000-0000-000000000003', :hd, timestamp '2023-12-05 00:30' AT TIME ZONE 'Europe/Warsaw',
                                                timestamp '2023-12-20 12:00' AT TIME ZONE 'Europe/Warsaw', 'cwu', 'z3'),
  ('d0000000-0000-0000-0000-000000000004', :hd, timestamp '2024-06-01 00:00' AT TIME ZONE 'Europe/Warsaw',
                                                timestamp '2024-07-01 00:00' AT TIME ZONE 'Europe/Warsaw', 'inne', 'z4');

-- ── C jako zalogowany użytkownik ────────────────────────────────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-00000000000c', false) \g /dev/null

DO $$
DECLARE
  hc constant uuid := 'cccccccc-1111-1111-1111-111111111111';
  v text; n bigint;
BEGIN
  FOREACH v IN ARRAY ARRAY['v_dzienne','v_miesieczne','v_sezony','v_profil_godzinowy','v_wydajnosc'] LOOP
    EXECUTE format('SELECT count(*) FROM energia.%I WHERE household_id = $1', v) USING hc INTO n;
    ASSERT n > 0, 'C widzi swoje: ' || v;
    EXECUTE format('SELECT count(*) FROM energia.%I WHERE household_id IS DISTINCT FROM $1', v) USING hc INTO n;
    ASSERT n = 0, 'C nie widzi cudzych: ' || v;
  END LOOP;
  ASSERT NOT EXISTS (SELECT 1 FROM energia.v_zmiany_efekt), 'C nie widzi zmian D';
END $$;

-- v_dzienne
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2023-03-26';
  ASSERT r.godziny_doby = 23 AND r.pobor_kwh = 23 AND r.godziny_z_odczytem = 23 AND r.godziny_brak_odczytu = 0, 'doba 23 h';
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2023-10-29';
  ASSERT r.godziny_doby = 25 AND r.pobor_kwh = 25 AND r.godziny_brak_odczytu = 0 AND r.godziny_brak_bil = 0, 'doba 25 h';
  ASSERT r.stopniodni = 1 AND r.sezon_od = '2023-07-01' AND r.sezon = '2023/24', 'stopniodni i sezon (jesień)';
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2023-02-10';
  ASSERT r.pobor_kwh IS NULL AND r.oddanie_kwh IS NULL AND r.pobor_bil_kwh = 19.2, 'brak odczytu = NULL, nie 0';
  ASSERT r.godziny_z_odczytem = 0 AND r.godziny_brak_odczytu = 24 AND r.godziny_bil = 24, 'kompletność przy braku odczytu';
  ASSERT r.sezon_od = '2022-07-01' AND r.sezon = '2022/23' AND r.stopniodni = 20, 'sezon (zima)';
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2023-02-11';
  ASSERT r.pobor_kwh = 19 AND r.godziny_brak_odczytu = 5 AND r.godziny_brak_bil = 5, 'brakujące wiersze = braki';
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2023-06-15';
  ASSERT r.godziny_szacowane = 24 AND r.stopniodni = 0, 'szacunki; stopniodni nieujemne';
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2022-03-20';
  ASSERT r.pobor_kwh = 24 AND r.pobor_bil_kwh IS NULL AND r.godziny_brak_bil IS NULL, 'przed 04.2022 brak bilansu to nie luka';
  SELECT * INTO r FROM energia.v_dzienne WHERE data = '2022-01-05';
  ASSERT r.pobor_kwh IS NULL AND r.godziny_z_odczytem = 0 AND r.stopniodni = 14, 'doba z samą pogodą';
  ASSERT (SELECT sezon_od FROM energia.v_dzienne WHERE data = '2023-06-30') = '2022-07-01'
     AND (SELECT sezon_od FROM energia.v_dzienne WHERE data = '2023-07-01') = '2023-07-01', 'granica sezonu';
END $$;

-- v_miesieczne
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2022-02-01';
  ASSERT r.zrodlo = 'odczyty_miesieczne' AND r.pobor_kwh = 300 AND r.produkcja_kwh = 100, 'odczyty miesięczne';
  ASSERT r.saldo_rozliczenia_kwh IS NULL, 'NULL w oddaniu → saldo NULL';
  ASSERT r.autokonsumpcja_kwh IS NULL AND r.zuzycie_domu_kwh IS NULL AND r.uzysk_kwh_kwp = 25 AND r.moc_pv_kwp = 4, 'NULL w oddaniu → bez zużycia domu';
  -- 03.2022: z odczytów, nie z 13 dni licznika; saldo 200 − 40 = 160
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2022-03-01';
  ASSERT r.zrodlo = 'odczyty_miesieczne' AND r.pobor_kwh = 200 AND r.oddanie_kwh = 50, 'marzec 2022 z odczytów';
  ASSERT r.pobor_bil_kwh IS NULL AND r.godziny_miesiaca IS NULL AND r.kompletnosc_bil_proc IS NULL, 'odczyty bez godzin';
  ASSERT r.saldo_rozliczenia_kwh = 160, 'saldo z odczytów';
  -- moc (10×4 + 21×10)/31 = 8,065 kWp; zużycie 200 + 80 − 50
  ASSERT r.moc_pv_kwp = 8.065 AND r.uzysk_kwh_kwp = 9.9, 'zmiana mocy w środku miesiąca';
  ASSERT r.autokonsumpcja_kwh = 30 AND r.zuzycie_domu_kwh = 230, 'zużycie domu z odczytów';
  ASSERT r.oddanie_na_naslonecznienie IS NULL, 'wskaźnik PV dopiero od granicy źródeł';
  -- 04.2022: z licznika mimo wiersza w odczytach
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2022-04-01';
  ASSERT r.zrodlo = 'licznik_godzinowy' AND r.pobor_kwh = 720 AND r.oddanie_kwh = 360 AND r.pobor_bil_kwh = 576, 'od 04.2022 pobór i oddanie tylko z licznika';
  ASSERT r.saldo_rozliczenia_kwh = 432, 'od 04.2022 saldo z licznika'; -- 576 − 144
  ASSERT r.produkcja_kwh = 1000 AND r.autokonsumpcja_kwh = 640 AND r.zuzycie_domu_kwh = 1360, 'produkcja z odczytów';
  ASSERT (SELECT count(*) = count(DISTINCT miesiac) FROM energia.v_miesieczne), 'jeden wiersz na miesiąc';
  -- 01.2023: 744 h; bil 595,2 − 0,8×186 = 446,4 kWh
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2023-01-01';
  ASSERT r.pobor_kwh = 744 AND r.pobor_bil_kwh = 595.2 AND r.oddanie_bil_kwh = 186, 'sumy stycznia';
  ASSERT r.saldo_rozliczenia_kwh = 446.4, 'saldo po bilansowaniu';
  ASSERT r.autokonsumpcja_kwh = 128 AND r.zuzycie_domu_kwh = 872, 'zużycie domu: 744 + 500 − 372';
  ASSERT r.udzial_pompy_w_zuzyciu_proc IS NULL, 'pompa tylko 7 dni → bez udziału w zużyciu całego miesiąca';
  -- pompa od 25.01: 4 dni × 14 + 3 × 20 = 116 stopniodni (cały miesiąc: 524); (4×10 + 3×13)×1,25 = 98,75 kWh
  ASSERT r.dni_ogrzewanie = 7 AND r.dni_pogoda = 31 AND r.stopniodni = 524 AND r.stopniodni_pompa = 116, 'stopniodni tylko z dni pompy';
  ASSERT r.ogrzewanie_kwh = 98.75 AND r.kwh_na_stopniodzien = 0.851, 'kWh/stopniodzień z tych samych dni';
  -- (98,75 + 28) / (7×24) = 75,4%
  ASSERT r.udzial_pompy_w_poborze_proc = 75.4 AND r.dni_udzialu_pompy = 7, 'udział pompy z tych samych dni';
  ASSERT r.oddanie_na_naslonecznienie = 6 AND r.dni_pv = 31, 'PV: 12 kWh / 2 kWh/m²';
  -- 02.2023: 667 h bil → 533,6 − 0,8×166,75 = 400,2 kWh
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2023-02-01';
  ASSERT r.godziny_miesiaca = 672 AND r.godziny_bil = 667 AND r.godziny_brak_bil = 5
     AND r.godziny_z_odczytem = 643 AND r.godziny_brak_odczytu = 29, 'kompletność lutego';
  ASSERT r.kompletnosc_bil_proc = 99.3 AND r.kompletnosc_odczytu_proc = 95.7, 'kompletność w %';
  ASSERT r.saldo_rozliczenia_kwh = 400.2, 'saldo lutego';
  ASSERT r.dni_pv = 26 AND r.oddanie_na_naslonecznienie = 6, 'PV bez dób z brakami';
  ASSERT r.dni_udzialu_pompy = 26, 'udział pompy bez dób z brakami';
  ASSERT r.autokonsumpcja_kwh IS NULL, 'luka w surowym oddaniu → bez autokonsumpcji';
  ASSERT r.zuzycie_domu_kwh = 966.9, 'zużycie domu z bilansu: 600 + 533,6 − 166,75';
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2023-03-01';
  ASSERT r.godziny_miesiaca = 743 AND r.godziny_brak_odczytu = 0 AND r.pobor_kwh = 743, 'marzec: zmiana czasu';
  -- pompa 200 + 243,75 + 124 = 567,75; dom 743 + 700 − 371,5 = 1071,5
  ASSERT r.zuzycie_domu_kwh = 1071.5 AND r.udzial_pompy_w_zuzyciu_proc = 53.0, 'udział pompy w zużyciu domu';
  ASSERT r.uzysk_kwh_kwp = 70 AND r.moc_pv_kwp = 10 AND r.produkcja_na_naslonecznienie = 11.290, 'uzysk i produkcja / nasłonecznienie';
  -- 07.2023: nadwyżka 595,2 − 0,8×1488 = −595,2
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2023-07-01';
  ASSERT r.saldo_rozliczenia_kwh = -595.2, 'nadwyżka: saldo ze znakiem';
  ASSERT r.produkcja_kwh IS NULL AND r.autokonsumpcja_kwh IS NULL AND r.zuzycie_domu_kwh IS NULL AND r.uzysk_kwh_kwp IS NULL
     AND r.udzial_pompy_w_zuzyciu_proc IS NULL AND r.produkcja_na_naslonecznienie IS NULL, 'miesiąc bez produkcji → NULL';
  ASSERT r.udzial_pompy_w_poborze_proc = 12.5, 'udział w poborze działa bez produkcji'; -- 93 / 744
  ASSERT (SELECT godziny_szacowane FROM energia.v_miesieczne WHERE miesiac = '2023-06-01') = 720, 'szacunki w miesiącu';
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2023-10-01';
  ASSERT r.godziny_miesiaca = 745 AND r.pobor_kwh = 745, 'październik: 745 h';
  ASSERT r.stopniodni_pompa = 31 AND r.ogrzewanie_kwh = 31 AND r.kwh_na_stopniodzien IS NULL, 'mało stopniodni → bez wskaźnika';
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2024-08-01';
  ASSERT r.pobor_kwh IS NULL AND r.oddanie_kwh IS NULL AND r.saldo_rozliczenia_kwh IS NULL AND r.autokonsumpcja_kwh IS NULL
     AND r.zuzycie_domu_kwh IS NULL AND r.produkcja_kwh = 300 AND r.kompletnosc_bil_proc = 0, 'od 04.2022 bez licznika: NULL mimo poboru w odczytach';
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'energia' AND table_name LIKE 'v\_%'
                     AND column_name ~ '(koszt|cena|zl$)'), 'widoki bez kwot — koszt pochodzi z faktur';
END $$;

-- v_sezony
DO $$
DECLARE r record;
BEGIN
  ASSERT (SELECT array_agg(sezon ORDER BY sezon) FROM energia.v_sezony) = ARRAY['2022/23','2023/24'], 'sezony z danymi pompy';
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2022/23';
  ASSERT r.dni_sezonu = 365 AND r.dni_ogrzewanie = 157 AND r.dni_brak_ogrzewania = 208
     AND r.kompletnosc_pompy_proc = 43.0 AND NOT r.pompa_pelny_sezon AND NOT r.wskaznik_pelny_sezon, 'sezon niepełny';
  -- 2023/24: 73×10 + 71×13 + 31 = 1684 kWh; stopniodni 2603, z dni pompy 2473
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2023/24';
  ASSERT r.dni_sezonu = 366 AND r.dni_ogrzewanie = 358 AND r.kompletnosc_pompy_proc = 97.8 AND r.pompa_pelny_sezon AND r.wskaznik_pelny_sezon, 'sezon pełny mimo 8 dni przerwy';
  ASSERT r.ogrzewanie_kwh = 1684 AND r.stopniodni = 2603 AND r.stopniodni_pompa = 2473, 'sumy sezonu';
  ASSERT r.kwh_na_stopniodzien = 0.681, 'wskaźnik bez stopniodni z przerwy (z nimi byłoby 0,647)';
  ASSERT r.cwu_kwh = 1074 AND r.cwu_kwh_dobe = 3, 'CWU na dobę z dni z danymi';
  ASSERT r.regresja_dni = 144 AND r.liniowa_nachylenie = -0.5 AND r.liniowa_wyraz_wolny = 12 AND r.liniowa_r2 = 1, 'regresja tylko z dni < 12°C';
  ASSERT r.liniowa_kwh_przy_0c = 12 AND r.liniowa_kwh_przy_minus_5c = 14.5, 'kWh przy 0 i −5°C';
  ASSERT r.kwadratowa_a IS NULL AND r.kwadratowa_r2 IS NULL AND r.kwadratowa_kwh_przy_minus_5c IS NULL, 'dwie temperatury nie wyznaczają paraboli';
END $$;

-- v_profil_godzinowy: sezon 2022/23 = 151 dni grzewczych, 74 mroźne
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM energia.v_profil_godzinowy WHERE sezon = '2022/23' AND godzina = 3;
  ASSERT r.godziny_grzewcze = 151 AND r.godziny_mrozne = 74, 'dni grzewcze i mroźne';
  -- bez 10.02 (mroźny, NULL), 11.02 (brak wiersza) i 24.12 (mroźny, szacunek): 148, w tym 72 mroźne
  ASSERT r.godziny_grzewcze_z_odczytem = 148 AND r.godziny_mrozne_z_odczytem = 72
     AND r.godziny_grzewcze_szacowane = 1 AND r.godziny_grzewcze_brak = 2, 'braki i szacunki';
  ASSERT r.pobor_sr_mrozne_kwh = 2 AND r.pobor_sr_grzewcze_kwh = 1.486, 'średnie bez szacunków'; -- (72×2 + 76)/148
  ASSERT r.pobor_bil_sr_mrozne_kwh = 0.8, 'po bilansowaniu obok';
  ASSERT (SELECT godziny_grzewcze FROM energia.v_profil_godzinowy WHERE sezon = '2022/23' AND godzina = 2) = 150, '26.03 nie ma godziny 2';
  ASSERT (SELECT count(*) FROM energia.v_profil_godzinowy WHERE sezon = '2022/23') = 24, '24 godziny';
  ASSERT NOT EXISTS (SELECT 1 FROM energia.v_profil_godzinowy WHERE sezon = '2021/22'), 'marzec 2022 przed granicą źródeł';
END $$;

-- v_wydajnosc
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM energia.v_wydajnosc WHERE sezon = '2023/24';
  ASSERT r.kwh_na_stopniodzien = 0.681 AND r.wskaznik_pelny_sezon AND r.dni_wskaznika = 358, 'pompa jak w v_sezony';
  -- wspólne dni: 25.01–30.06 bez 8 dni przerwy i 29.02 = 149; 667/986 vs 833,75/986
  ASSERT r.pompa_dni_porown = 149 AND r.cwu_dni_porown = 149, 'dni wspólne obu sezonów';
  ASSERT r.kwh_na_stopniodzien_porown = 0.676 AND r.kwh_na_stopniodzien_poprz = 0.846
     AND r.kwh_na_stopniodzien_zmiana_proc = -20.0, 'zmiana ogrzewania na wspólnych dniach';
  ASSERT r.cwu_kwh_dobe_porown = 3 AND r.cwu_kwh_dobe_poprz = 4 AND r.cwu_zmiana_proc = -25.0, 'zmiana CWU';
  ASSERT r.udzial_cwu_proc = 38.9, 'podział ogrzewanie / CWU'; -- 1074 / (1074 + 1684)
  ASSERT r.oddanie_na_naslonecznienie = 4.8 AND r.dni_pv = 366 AND r.pv_pelny_sezon, 'PV sezonu';
  ASSERT r.pv_dni_porown = 363 AND r.oddanie_na_naslonecznienie_zmiana_proc = -20.0, 'PV sezon do sezonu';
  ASSERT r.produkcja_kwh IS NULL AND r.miesiace_z_produkcja = 0 AND r.uzysk_kwh_kwp IS NULL AND r.autokonsumpcja_proc IS NULL, 'sezon bez produkcji';
  SELECT * INTO r FROM energia.v_wydajnosc WHERE sezon = '2022/23';
  ASSERT r.dni_pv = 363 AND r.kompletnosc_pv_proc = 99.5 AND r.dni_pv_szacowane = 31, 'PV bez dób z brakami; szacunki policzone';
  ASSERT r.oddanie_na_naslonecznienie = 6 AND r.oddanie_bil_na_naslonecznienie = 3, 'PV surowe i po bilansowaniu';
  ASSERT NOT r.wskaznik_pelny_sezon AND r.pompa_dni_porown = 0 AND r.kwh_na_stopniodzien_zmiana_proc IS NULL, 'bez poprzedniego sezonu brak porównania';
  -- produkcja I–III; autokonsumpcja bez lutego: 456,5 / 1200; nasłonecznienie 180 kWh/m²
  ASSERT r.produkcja_kwh = 1800 AND r.miesiace_z_produkcja = 3 AND r.uzysk_kwh_kwp = 180 AND r.produkcja_na_naslonecznienie = 10, 'produkcja sezonu';
  ASSERT r.autokonsumpcja_kwh = 456.5 AND r.miesiace_z_autokonsumpcja = 2 AND r.autokonsumpcja_proc = 38.0, 'autokonsumpcja z tych samych miesięcy';
  SELECT * INTO r FROM energia.v_wydajnosc WHERE sezon = '2019/20';
  ASSERT r.produkcja_kwh = 50 AND r.uzysk_kwh_kwp = 12.5 AND r.dni_pv = 0 AND NOT r.pv_pelny_sezon AND r.dni_sezonu = 366, 'sezon z samą produkcją';
  SELECT * INTO r FROM energia.v_wydajnosc WHERE sezon = '2021/22';
  ASSERT r.dni_pv = 91 AND NOT r.pv_pelny_sezon AND r.kwh_na_stopniodzien IS NULL AND r.dni_wskaznika = 0, '2021/22: PV od 04.2022, bez pompy';
END $$;

-- ── D: stopniodni z własną bazą, zmiany ustawień ───────────────────────────
SELECT set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-00000000000d', false) \g /dev/null
DO $$
DECLARE r record;
BEGIN
  ASSERT (SELECT stopniodni FROM energia.v_dzienne WHERE data = '2022-11-02') = 10, 'baza z inwestycja (20°C)';
  ASSERT (SELECT stopniodni IS NULL AND ogrzewanie_kwh = 500 FROM energia.v_dzienne WHERE data = '2022-10-01'), 'brak temperatury → stopniodni NULL';
  -- baza 20: listopad 15×10 + 15×12 = 330, grudzień 15×22 + 16×24 = 714; ogrzewanie 225 + 419 = 644 (bez 500 z 1.10)
  ASSERT (SELECT stopniodni_pompa = 1044 AND kwh_na_stopniodzien = 0.617 FROM energia.v_sezony WHERE sezon = '2022/23'),
    'dzień bez temperatury poza wskaźnikiem';

  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2024/25';
  ASSERT r.stopniodni_pompa = 200 AND r.ogrzewanie_kwh = 145 AND r.kwh_na_stopniodzien IS NULL, 'sezon z małą liczbą stopniodni → bez wskaźnika';
  ASSERT r.regresja_dni = 10 AND r.liniowa_nachylenie IS NULL AND r.liniowa_kwh_przy_0c IS NULL AND r.kwadratowa_a IS NULL AND r.kwadratowa_kwh_przy_0c IS NULL, 'za mało dni na regresję';
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2021/22';
  ASSERT r.regresja_dni = 27 AND r.kwadratowa_a = 0.02 AND r.kwadratowa_b = -0.6 AND r.kwadratowa_c = 10 AND r.kwadratowa_r2 = 1, 'regresja kwadratowa';
  ASSERT r.kwadratowa_kwh_przy_0c = 10 AND r.kwadratowa_kwh_przy_minus_5c = 13.5, 'kwadratowa: 10 + 3 + 0,5';
  ASSERT r.liniowa_r2 < 1 AND r.liniowa_kwh_przy_minus_5c <> 13.5, 'liniowa gorzej opisuje parabolę';
  ASSERT (SELECT regresja_dni = 30 AND liniowa_nachylenie IS NOT NULL AND kwadratowa_a IS NULL AND kwadratowa_kwh_przy_minus_5c IS NULL
          FROM energia.v_sezony WHERE sezon = '2020/21'), 'zaokrąglenia nie udają paraboli';
  ASSERT r.stopniodni IS NULL AND r.kwh_na_stopniodzien IS NULL AND r.dni_ogrzewanie = 30 AND r.dni_wskaznika = 0, 'sezon bez pogody';
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2022/23';
  ASSERT r.liniowa_wyraz_wolny = 12.5 AND r.regresja_dni = 61, 'regresja od czujnika pompy, nie z pogody';
  SELECT * INTO r FROM energia.v_wydajnosc WHERE sezon = '2024/25';
  ASSERT r.pompa_dni_porown = 10 AND r.kwh_na_stopniodzien_zmiana_proc IS NULL
     AND r.cwu_dni_porown = 10 AND r.cwu_zmiana_proc IS NULL, 'za mało wspólnych dni → bez porównania';

  ASSERT (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2022-11-30') IS NULL, 'przed pierwszą zmianą';
  ASSERT (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2022-12-01') = 'd0000000-0000-0000-0000-000000000001', 'zmiana od północy';
  ASSERT (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2023-12-01') = 'd0000000-0000-0000-0000-000000000002', 'zmiana w ciągu doby';
  ASSERT (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2023-12-06') = 'd0000000-0000-0000-0000-000000000003', 'najpóźniej rozpoczęta';
  ASSERT (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2023-12-21') = 'd0000000-0000-0000-0000-000000000001', 'zakończone już nie obowiązują';

  ASSERT (SELECT aktywne_zmiany_ustawien FROM energia.v_dzienne WHERE data = '2022-11-30') = '{}', 'żadna zmiana → pusta tablica';
  ASSERT (SELECT aktywne_zmiany_ustawien FROM energia.v_dzienne WHERE data = '2023-12-06')
       = ARRAY['d0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000001']::uuid[], 'wszystkie naraz, od najnowszej';
  ASSERT (SELECT aktywne_zmiany_ustawien FROM energia.v_dzienne WHERE data = '2023-12-21')
       = ARRAY['d0000000-0000-0000-0000-000000000001']::uuid[], 'tablica bez zakończonych';
  ASSERT (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2024-06-30') = 'd0000000-0000-0000-0000-000000000004'
     AND (SELECT aktywna_zmiana_ustawien FROM energia.v_dzienne WHERE data = '2024-07-01') = 'd0000000-0000-0000-0000-000000000001', 'koniec o północy nie obejmuje nowej doby';

  ASSERT (SELECT count(*) FROM energia.v_zmiany_efekt) = 14, 'wiersz na każdą zmianę';
  -- z1 (czujnik): przed śr. 10°C (7,5 kWh), po śr. −2°C (13,5 kWh); w 4°C oba okna 10,5 → efekt 0
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'z1';
  ASSERT r.ogrzewanie_dni_przed = 14 AND r.ogrzewanie_dni_po = 14 AND r.temp_odniesienia_c = 4, 'okna 14 dni, zmiana o północy';
  ASSERT r.ogrzewanie_przed_kwh_dobe = 10.5 AND r.ogrzewanie_po_kwh_dobe = 10.5 AND r.ogrzewanie_zmiana_proc = 0, 'normalizacja temperaturą';
  ASSERT r.inne_zmiany_w_oknie = 0, 'z1: bez innych zmian';
  ASSERT r.model = 'kwadratowa', 'z1: model główny';
  -- dane leżą dokładnie na paraboli → efekt 0 (liniowa pokazałaby różnicę)
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'm-kwadrat';
  ASSERT r.model = 'kwadratowa' AND r.ogrzewanie_dni_przed = 13 AND r.ogrzewanie_dni_po = 14 AND r.ogrzewanie_zmiana_proc = 0, 'normalizacja parabolą';
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'm-wierzcholek';
  ASSERT r.model = 'liniowa' AND r.ogrzewanie_zmiana_proc IS NOT NULL, 'parabola rosnąca w oknie → liniowa';
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'm-zakres';
  ASSERT r.model = 'liniowa', 'okno poza zakresem dopasowania → liniowa';
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'm-rosnie';
  ASSERT r.model IS NULL AND r.ogrzewanie_zmiana_proc IS NULL AND r.ogrzewanie_dni_po = 14, 'model bez sensu fizycznego → bez wyniku';
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'm-zimny';
  ASSERT r.model = 'liniowa', 'parabola rosnąca po zimnej stronie → liniowa';
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'm-ujemny';
  ASSERT r.ogrzewanie_dni_po = 14 AND r.ogrzewanie_po_kwh_dobe < 0 AND r.ogrzewanie_zmiana_proc IS NULL, 'ujemne ogrzewanie po normalizacji → bez różnicy';
  ASSERT (SELECT array_agg(inne_zmiany_w_oknie ORDER BY opis) FROM energia.v_zmiany_efekt WHERE opis IN ('l1', 'l2', 'l3')) = ARRAY[0, 0, 1],
    'łańcuch zmian: poprzedniczka to nie „inna”, l4 w oknie l3 — tak';
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2013/14';
  ASSERT r.regresja_dni = 30 AND r.liniowa_nachylenie IS NULL AND r.liniowa_kwh_przy_0c IS NULL AND r.kwadratowa_a IS NULL, 'stała temperatura → bez regresji';
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2012/13';
  ASSERT r.kwadratowa_a IS NOT NULL AND r.kwadratowa_r2 = 1, 'wąski zakres temperatur to wciąż parabola';
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2024-06-01';
  ASSERT r.moc_pv_kwp = 9.8 AND r.uzysk_kwh_kwp = 10.2, 'zmiana mocy 2. dnia miesiąca'; -- (1×4 + 29×10)/30
  ASSERT r.naslonecznienie_kwh_m2 = 1 AND r.produkcja_na_naslonecznienie IS NULL, 'niepełna pogoda → bez produkcji na nasłonecznienie';
  ASSERT (SELECT regresja_temp_min_c = -15 AND regresja_temp_max_c = 11 FROM energia.v_sezony WHERE sezon = '2021/22'), 'zakres dopasowania';
  -- okno 1 dnia: 30.11 (11°C) i 1.12 (−3°C); pominięcie 1.12 dałoby odniesienie 5°C
  ASSERT (SELECT temp_odniesienia_c FROM energia.zmiany_efekt(1) WHERE opis = 'z1') = 4, 'zmiana o północy: jej doba jest już „po”';
  -- z2 (dwie temperatury → model liniowy): 12,5 → 10,5; okno „po” 2–9.12 (koniec zmiany 10.12), doba zmiany pominięta
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'z2';
  ASSERT r.ogrzewanie_dni_przed = 14 AND r.ogrzewanie_dni_po = 8, 'okno po kończy się z końcem zmiany';
  ASSERT r.ogrzewanie_przed_kwh_dobe = 12.5 AND r.ogrzewanie_po_kwh_dobe = 10.5 AND r.ogrzewanie_zmiana_proc = -16.0 AND r.model = 'liniowa', 'efekt ogrzewania';
  ASSERT r.cwu_przed_kwh_dobe = 4 AND r.cwu_po_kwh_dobe = 3 AND r.cwu_zmiana_proc = -25.0, 'efekt CWU';
  ASSERT r.inne_zmiany_w_oknie = 1, 'inna zmiana w oknie';
  SELECT * INTO r FROM energia.v_zmiany_efekt WHERE opis = 'z4';
  ASSERT r.ogrzewanie_dni_przed = 0 AND r.ogrzewanie_dni_po = 0 AND r.ogrzewanie_zmiana_proc IS NULL AND r.cwu_zmiana_proc IS NULL, 'bez danych → NULL';
  SELECT * INTO r FROM energia.zmiany_efekt(20) WHERE opis = 'z2';
  ASSERT r.okno_dni = 20 AND r.ogrzewanie_dni_po = 8 AND r.ogrzewanie_zmiana_proc IS NULL AND r.cwu_zmiana_proc IS NULL, 'mniej niż połowa okna → bez różnicy';
END $$;

-- ── bez zalogowania i service_role ──────────────────────────────────────────
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$
DECLARE v text; n bigint;
BEGIN
  FOREACH v IN ARRAY ARRAY['v_dzienne','v_miesieczne','v_sezony','v_profil_godzinowy','v_zmiany_efekt','v_wydajnosc'] LOOP
    EXECUTE format('SELECT count(*) FROM energia.%I', v) INTO n;
    ASSERT n = 0, 'bez auth.uid() brak wierszy: ' || v;
  END LOOP;
END $$;
RESET ROLE;

-- z pominięciem RLS gospodarstwa się nie mieszają: C ma te same liczby co wyżej
DO $$ BEGIN
  ASSERT (SELECT kwh_na_stopniodzien FROM energia.v_sezony
          WHERE household_id = 'cccccccc-1111-1111-1111-111111111111' AND sezon = '2023/24') = 0.681, 'service_role: sezon C';
  ASSERT (SELECT count(DISTINCT household_id) FROM energia.v_miesieczne) >= 2, 'service_role widzi wszystkie';
END $$;

-- ── stan bez pogody i bez produkcji: NULL zamiast błędu, reszta bez zmian ───
BEGIN;
CREATE TEMP TABLE przed ON COMMIT DROP AS
  SELECT miesiac, pobor_kwh, oddanie_kwh, saldo_rozliczenia_kwh, godziny_bil, ogrzewanie_kwh, udzial_pompy_w_poborze_proc
  FROM energia.v_miesieczne WHERE household_id = :hc AND miesiac BETWEEN '2022-04-01' AND '2024-06-01';
CREATE TEMP TABLE przed_efekt ON COMMIT DROP AS SELECT * FROM energia.v_zmiany_efekt;
DELETE FROM energia.pogoda_dzienna;
DELETE FROM energia.odczyty_miesieczne WHERE miesiac >= '2022-04-01';
GRANT SELECT ON przed, przed_efekt TO authenticated;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'cccccccc-0000-0000-0000-00000000000c', false) \g /dev/null
DO $$
DECLARE r record;
BEGIN
  ASSERT NOT EXISTS (TABLE przed EXCEPT SELECT miesiac, pobor_kwh, oddanie_kwh, saldo_rozliczenia_kwh, godziny_bil, ogrzewanie_kwh,
                     udzial_pompy_w_poborze_proc FROM energia.v_miesieczne), 'licznik i saldo nie zależą od pogody i produkcji';
  SELECT * INTO r FROM energia.v_miesieczne WHERE miesiac = '2023-03-01';
  ASSERT r.stopniodni IS NULL AND r.kwh_na_stopniodzien IS NULL AND r.temp_sr_c IS NULL AND r.dni_pogoda = 0
     AND r.oddanie_na_naslonecznienie IS NULL AND r.dni_pv = 0, 'bez pogody wskaźniki NULL';
  ASSERT r.produkcja_kwh IS NULL AND r.autokonsumpcja_kwh IS NULL AND r.zuzycie_domu_kwh IS NULL AND r.udzial_pompy_w_zuzyciu_proc IS NULL, 'bez produkcji NULL';
  SELECT * INTO r FROM energia.v_sezony WHERE sezon = '2023/24';
  ASSERT r.kwh_na_stopniodzien IS NULL AND r.stopniodni_pompa IS NULL AND r.liniowa_nachylenie = -0.5
     AND r.pompa_pelny_sezon AND NOT r.wskaznik_pelny_sezon, 'bez pogody: regresja działa, wskaźnik NULL';
  SELECT * INTO r FROM energia.v_wydajnosc WHERE sezon = '2023/24';
  ASSERT r.cwu_zmiana_proc = -25.0 AND r.kwh_na_stopniodzien_zmiana_proc IS NULL AND r.oddanie_na_naslonecznienie IS NULL, 'bez pogody: CWU działa';
  ASSERT NOT EXISTS (SELECT 1 FROM energia.v_profil_godzinowy), 'bez pogody profil pusty';
END $$;
SELECT set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-00000000000d', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT * FROM przed_efekt WHERE opis LIKE 'z_' EXCEPT SELECT * FROM energia.v_zmiany_efekt), 'efekt zmian nie zależy od pogody';
END $$;
ROLLBACK;
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null

-- sprzątanie: kolejne migracje mają własne dane
DELETE FROM public.households WHERE id IN (:hc, :hd);
DELETE FROM auth.users WHERE id IN ('cccccccc-0000-0000-0000-00000000000c', 'dddddddd-0000-0000-0000-00000000000d');

\echo 'OK: testy widoków energia przeszły'
