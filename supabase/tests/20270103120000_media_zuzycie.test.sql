-- Testy zużycia i cen mediów (#286, #297). Wartości syntetyczne, liczone w pamięci.
-- Gospodarstwa A/B z migration/tests/014_seed.sql; lata 2040+ nie spotykają danych z testów #300.
\set ON_ERROR_STOP on
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['v_faktury', 'v_zuzycie_miesieczne'] LOOP
    ASSERT (SELECT reloptions @> ARRAY['security_invoker=true'] FROM pg_class WHERE oid = format('media.%I', t)::regclass), t || ': security_invoker';
    ASSERT has_table_privilege('authenticated', format('media.%I', t), 'SELECT') AND NOT has_table_privilege('anon', format('media.%I', t), 'SELECT'), t || ': granty';
  END LOOP;
  ASSERT NOT has_function_privilege('anon', 'media.pelna_kwota(numeric, numeric, text)', 'EXECUTE');
  ASSERT media.pelna_kwota(100, NULL, NULL) = 100, 'bez podziału';
  ASSERT media.pelna_kwota(132.74, 265.47, '1/2') = 265.47, 'zgodna pełna kwota co do grosza';
  ASSERT media.pelna_kwota(150, 265.47, '1/2') = 300, 'kwota zmieniona w Miesiącu';
  ASSERT media.pelna_kwota(50, NULL, '1/2') = 100, 'sam udział';
  ASSERT media.pelna_kwota(50, 100, NULL) = 100, 'pełna bez udziału';
  ASSERT media.pelna_kwota(NULL, NULL, NULL) IS NULL, 'bez wydatku';
END $$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
CREATE FUNCTION pg_temp.f(r text, od date, d date, m3 numeric, t text DEFAULT 'rozliczenie', kwh numeric DEFAULT NULL, w numeric DEFAULT NULL, tx uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO media.faktury (household_id, rodzaj, okres_od, okres_do, zuzycie_m3, typ, zuzycie_kwh, wspolczynnik, transakcja_id)
  VALUES ('11111111-1111-1111-1111-111111111111', r, od, d, m3, t, kwh, w, tx) RETURNING id $$;
CREATE FUNCTION pg_temp.o(l text, d date, s numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES ('11111111-1111-1111-1111-111111111111', l, d, s) $$;
CREATE FUNCTION pg_temp.tx(k numeric, pelna numeric DEFAULT NULL, u text DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO budzet.transakcje (household_id, data, typ, kwota, kwota_pelna, udzial, kategoria, podkategoria, osoba)
  VALUES ('11111111-1111-1111-1111-111111111111', '2040-01-15', 'Wydatek', k, pelna, u, 'Inne', NULL, 'A') RETURNING id $$;
-- miesiąc jako tekst: m3|kWh|dni z danymi|dni z prognozy|pełny|szacowany
CREATE FUNCTION pg_temp.m(r text, mies date) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|', COALESCE(zuzycie_m3::text, '-'), COALESCE(zuzycie_kwh::text, '-'), dni_z_danymi, dni_z_prognozy, pelny, szacowany)
    FROM media.v_zuzycie_miesieczne WHERE rodzaj = r AND miesiac = mies $$;
CREATE FUNCTION pg_temp.rowne(a text, b text, opis text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN ASSERT a IS NOT DISTINCT FROM b, opis || ': jest ' || COALESCE(a, 'NULL') || ', ma być ' || COALESCE(b, 'NULL'); END $$;

DO $$ BEGIN
  -- 2040: faktura gazu na dwa miesiące (31 + 29 dni), 60 m³, 11 kWh/m³.
  PERFORM pg_temp.f('gaz', '2040-01-01', '2040-02-29', 60, 'rozliczenie', 660);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-01-01'), '31.000|341.0|31|0|t|t', 'styczeń z faktury');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-02-01'), '29.000|319.0|29|0|t|t', 'luty z faktury');
  -- Odczyty co miesiąc są dokładniejsze i zastępują fakturę, a nie dodają się do niej.
  PERFORM pg_temp.o('gaz', '2040-01-01', 1000); PERFORM pg_temp.o('gaz', '2040-02-01', 1040); PERFORM pg_temp.o('gaz', '2040-03-01', 1060);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-01-01'), '40.000|440.0|31|0|t|f', 'styczeń z odczytów, kWh z faktury');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-02-01'), '20.000|220.0|29|0|t|f', 'luty z odczytów');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-03-01'), NULL, 'po ostatnim odczycie nie zgadujemy');
  -- Wymiana licznika: stan spada, okres bez odczytu, ale z fakturą.
  PERFORM pg_temp.o('gaz', '2040-04-01', 1090); PERFORM pg_temp.o('gaz', '2040-05-01', 5);  PERFORM pg_temp.o('gaz', '2040-06-01', 36);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-04-01'), NULL, 'wymiana to nie ujemne zużycie');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-05-01'), '31.000|341.0|31|0|t|f', 'po wymianie liczymy dalej');
  PERFORM pg_temp.f('gaz', '2040-04-01', '2040-04-30', 15, 'rozliczenie', NULL, 10);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-04-01'), '15.000|150.0|30|0|t|f', 'kwiecień z faktury ze współczynnikiem');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-05-01'), '31.000|310.0|31|0|t|f', 'przelicznik z najbliższej faktury');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-01-01'), '40.000|440.0|31|0|t|f', 'styczeń nadal ze swojego przelicznika');
  -- Kolejność zapisu jawnie przeciw regule: przegrywające źródło jest nowsze.
  PERFORM pg_temp.f('gaz', '2040-05-01', '2040-05-31', 99);
  UPDATE media.faktury SET created_at = now() + interval '1 hour' WHERE rodzaj = 'gaz' AND okres_od = '2040-05-01' AND zuzycie_m3 = 99;
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-05-01'), '31.000|310.0|31|0|t|f', 'przy równych okresach odczyt przed fakturą');
  -- Dwa odczyty w środku miesięcy: podział dniami, miesiąc niepełny.
  PERFORM pg_temp.o('gaz', '2040-06-11', 46);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-06-01'), '10.000|100.0|10|0|f|f', 'czerwiec niepełny');

  -- 2041, woda: prognoza, potem rozliczenie tego samego okresu, potem korekta.
  PERFORM pg_temp.f('woda', '2041-01-01', '2041-01-31', 62, 'prognoza');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-01-01'), '62.000|-|31|31|t|t', 'sama prognoza');
  PERFORM pg_temp.f('woda', '2041-01-01', '2041-02-28', 59);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-01-01'), '31.000|-|31|0|t|t', 'rozliczenie wypiera krótszą prognozę');
  PERFORM pg_temp.f('woda', '2041-02-01', '2041-02-28', 14);
  UPDATE media.faktury SET created_at = now() - interval '1 hour' WHERE rodzaj = 'woda' AND okres_od = '2041-02-01' AND zuzycie_m3 = 14;
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-02-01'), '14.000|-|28|0|t|f', 'korekta nie dodaje się');
  -- Faktury stykające się tym samym dniem nie gubią zużycia.
  PERFORM pg_temp.f('woda', '2041-05-01', '2041-06-01', 31); PERFORM pg_temp.f('woda', '2041-06-01', '2041-06-30', 60);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-05-01'), '31.000|-|31|0|t|f', 'maj cały');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-06-01'), '60.000|-|30|0|t|f', 'czerwiec cały');
  PERFORM pg_temp.f('woda', '2041-08-01', '2041-08-01', 1);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-08-01'), '1.000|-|1|0|f|f', 'okres jednego dnia');

  -- Ścieki osobno: ani odczyty, ani faktury za wodę ich nie ruszają. Zero to zero, brak to brak.
  PERFORM pg_temp.o('woda', '2042-01-01', 100); PERFORM pg_temp.o('woda', '2042-02-01', 100);
  PERFORM pg_temp.f('scieki', '2042-02-01', '2042-02-28', 7); PERFORM pg_temp.f('scieki', '2042-03-01', '2042-03-31', NULL);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2042-01-01'), '0.000|-|31|0|t|f', 'zero');
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2042-01-01'), NULL, 'ścieki bez faktury');
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2042-02-01'), '7.000|-|28|0|t|f', 'ścieki z faktury');
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2042-03-01'), NULL, 'faktura bez zużycia');
END $$;

-- Ceny: z pełnej kwoty, razem z prognozami z okresu.
DO $$
DECLARE r uuid; p1 uuid; v record;
BEGIN
  r := pg_temp.f('gaz', '2043-01-01', '2043-02-28', 100, 'rozliczenie', 1000, NULL, pg_temp.tx(150, 300, '1/2'));
  SELECT * INTO v FROM media.v_faktury WHERE id = r;
  ASSERT (v.kwota_pelna, v.wydatek_kwota, v.koszt_okresu, v.cena_m3, v.cena_kwh, v.prognozy_w_okresie, v.czeka_na_bank) = (300, 150, 300, 3, 0.3, 0, false), 'cena z pełnej kwoty';
  UPDATE budzet.transakcje SET kwota = 200 WHERE id = v.transakcja_id;
  ASSERT (SELECT cena_m3 = 4 FROM media.v_faktury WHERE id = r), 'po zmianie kwoty w Miesiącu';
  p1 := pg_temp.f('gaz', '2043-01-01', '2043-01-31', 50, 'prognoza', NULL, NULL, pg_temp.tx(100));
  ASSERT (SELECT (koszt_okresu, cena_m3, prognozy_w_okresie) = (500, 5, 1) FROM media.v_faktury WHERE id = r), 'rozliczenie i zapłacona prognoza';
  ASSERT (SELECT kwota_pelna = 100 AND cena_m3 IS NULL AND koszt_okresu IS NULL FROM media.v_faktury WHERE id = p1), 'prognoza bez ceny';
  PERFORM pg_temp.f('gaz', '2043-02-28', '2043-03-31', 50, 'prognoza');
  ASSERT (SELECT cena_m3 = 5 FROM media.v_faktury WHERE id = r), 'następny okres stykający się dniem nie przeszkadza';
  UPDATE media.faktury SET transakcja_id = NULL WHERE id = p1;
  ASSERT (SELECT cena_m3 IS NULL AND kwota_pelna = 400 FROM media.v_faktury WHERE id = r), 'prognoza bez wydatku: ceny nie zgadujemy';
  r := pg_temp.f('woda', '2043-01-01', '2043-01-31', 0, 'rozliczenie', NULL, NULL, pg_temp.tx(20));
  ASSERT (SELECT cena_m3 IS NULL AND koszt_okresu = 20 FROM media.v_faktury WHERE id = r), 'zerowe zużycie';
  r := pg_temp.f('woda', '2043-02-01', '2043-02-28', 5);
  ASSERT (SELECT cena_m3 IS NULL AND zuzycie_m3 = 5 FROM media.v_faktury WHERE id = r), 'bez wydatku: zużycie jest, ceny nie ma';
  -- Stan płatności z zapisu faktury (#300).
  PERFORM media.zapisz_fakture('{"id": "fd000000-0000-0000-0000-000000000001", "rodzaj": "scieki", "numer": "ZUZ/1", "okres_od": "2043-01-01", "okres_do": "2043-01-31", "zuzycie_m3": 10,
    "wydatek": {"tryb": "nowy", "id": "ed000000-0000-0000-0000-000000000001", "kwota_pelna": 90, "osoba": "A", "termin": "2043-02-10", "kontrahent": "Wodociągi"}}');
  ASSERT (SELECT (kontrahent, termin, czeka_na_bank, potwierdzony, cena_m3, osoba) = ('wodociągi', '2043-02-10'::date, true, false, 9, 'A') FROM media.v_faktury WHERE numer = 'ZUZ/1'), 'stan płatności';
END $$;

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM media.v_zuzycie_miesieczne WHERE miesiac >= '2040-01-01') AND NOT EXISTS (SELECT 1 FROM media.v_faktury WHERE okres_od >= '2040-01-01'), 'B nie widzi danych A';
  INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES
    ('22222222-2222-2222-2222-222222222222', 'gaz', '2040-01-01', 0), ('22222222-2222-2222-2222-222222222222', 'gaz', '2040-02-01', 7);
  ASSERT (SELECT zuzycie_m3 = 7 AND zuzycie_kwh IS NULL FROM media.v_zuzycie_miesieczne WHERE miesiac = '2040-01-01'), 'B ma swoje, bez przelicznika od A';
END $$;
RESET ROLE;
\echo 'OK: testy zużycia mediów przeszły'
