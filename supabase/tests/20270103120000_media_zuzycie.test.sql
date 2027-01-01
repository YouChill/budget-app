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
  ASSERT media.pelna_kwota(50, 100, NULL) = 100 AND media.pelna_kwota(120, 100, NULL) = 120, 'pełna bez udziału';
  ASSERT media.pelna_kwota(200, 200, '1/2') = 200, 'podział cofnięty w Miesiącu';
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
  PERFORM pg_temp.f('gaz', '2040-05-01', '2040-05-31', 99);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-05-01'), '99.000|990.0|31|0|t|t', 'faktura mówi, ile; odczyty wyraźnie jej przeczą');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-02-01'), '20.000|220.0|29|0|t|f', 'pozostałe miesiące bez zmian');
  -- Dwa odczyty w środku miesięcy: podział dniami, miesiąc niepełny.
  PERFORM pg_temp.o('gaz', '2040-06-11', 46);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2040-06-01'), '10.000|100.0|10|0|f|f', 'czerwiec niepełny');

  -- 2041, woda: prognoza, potem rozliczenie tego samego okresu, potem korekta.
  PERFORM pg_temp.f('woda', '2041-01-01', '2041-01-31', 62, 'prognoza');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-01-01'), '62.000|-|31|31|t|t', 'sama prognoza');
  PERFORM pg_temp.f('woda', '2041-01-01', '2041-02-28', 59);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-01-01'), '31.000|-|31|0|t|t', 'rozliczenie wypiera krótszą prognozę');
  PERFORM pg_temp.f('woda', '2041-02-01', '2041-02-28', 14);
  UPDATE media.faktury SET created_at = now() + interval '1 hour' WHERE rodzaj = 'woda' AND okres_od = '2041-02-01' AND zuzycie_m3 = 14;
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-02-01'), '14.000|-|28|0|t|f', 'dokładniejsza faktura za luty');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2041-01-01'), '45.000|-|31|0|t|f', 'styczniowi zostaje reszta: razem nadal 59');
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

-- Suma w okresie faktury zgadza się z fakturą, także gdy odczyty pokrywają jego część.
DO $$ BEGIN
  PERFORM pg_temp.f('gaz', '2044-01-01', '2044-01-31', 31, 'rozliczenie', 310);
  PERFORM pg_temp.o('gaz', '2044-01-01', 100); PERFORM pg_temp.o('gaz', '2044-01-06', 120);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2044-01-01'), '31.000|310.0|31|0|t|f', 'odczyty z 5 dni i reszta z faktury');
  -- Faktury miesięczne i odczyty w środku miesiąca.
  PERFORM pg_temp.f('woda', '2044-03-01', '2044-03-31', 310); PERFORM pg_temp.f('woda', '2044-04-01', '2044-04-30', 200);
  PERFORM pg_temp.o('woda', '2044-03-10', 50); PERFORM pg_temp.o('woda', '2044-04-10', 279); PERFORM pg_temp.o('woda', '2044-05-01', 400);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2044-03-01'), '310.000|-|31|0|t|f', 'marzec jak na fakturze');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2044-04-01'), '200.000|-|30|0|t|f', 'kwiecień jak na fakturze');
  -- Faktura za dwa miesiące, odczyt tylko za pierwszy.
  PERFORM pg_temp.f('gaz', '2044-07-01', '2044-08-31', 60); PERFORM pg_temp.o('gaz', '2044-07-01', 10); PERFORM pg_temp.o('gaz', '2044-08-01', 50);
  PERFORM pg_temp.rowne((SELECT concat_ws('|', sum(zuzycie_m3), bool_or(szacowany)) FROM media.v_zuzycie_miesieczne WHERE rodzaj = 'gaz' AND miesiac IN ('2044-07-01', '2044-08-01')), '60.000|f', 'razem 60');
  -- Odczyty dały więcej niż cała faktura: suma z faktury, nic ujemnego, a miesiąc jest oznaczony.
  PERFORM pg_temp.f('woda', '2044-10-01', '2044-10-31', 31); PERFORM pg_temp.o('woda', '2044-10-01', 300); PERFORM pg_temp.o('woda', '2044-10-11', 350);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2044-10-01'), '31.000|-|31|0|t|t', 'źródła sobie przeczą');
  -- Odczyty w poprzek okresów: każda faktura zachowuje swoją sumę, a dni po ostatniej dostają resztę odczytu.
  PERFORM pg_temp.f('woda', '2048-01-01', '2048-01-31', 31); PERFORM pg_temp.f('woda', '2048-02-01', '2048-02-29', 29);
  PERFORM pg_temp.o('woda', '2048-01-01', 10); PERFORM pg_temp.o('woda', '2048-01-21', 34); PERFORM pg_temp.o('woda', '2048-02-20', 60); PERFORM pg_temp.o('woda', '2048-03-11', 90);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2048-01-01'), '31.000|-|31|0|t|f', 'styczeń przy odczytach w poprzek');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2048-02-01'), '29.000|-|29|0|t|f', 'luty przy odczytach w poprzek');
  PERFORM pg_temp.rowne((SELECT round(sum(ilosc)::numeric, 2)::text FROM media.zuzycie_dobowe() WHERE rodzaj = 'woda' AND dzien BETWEEN '2048-02-20' AND '2048-03-10'), '30.00', 'ostatni odczyt co do joty');
  ASSERT (SELECT sum(ilosc) > 21 FROM media.zuzycie_dobowe() WHERE rodzaj = 'woda' AND dzien BETWEEN '2048-01-01' AND '2048-01-20'), 'rozkład z odczytów, nie po równo';
  -- Licznik stał, a faktura ma zużycie.
  PERFORM pg_temp.f('woda', '2048-05-01', '2048-05-31', 31); PERFORM pg_temp.o('woda', '2048-05-01', 0); PERFORM pg_temp.o('woda', '2048-06-01', 0);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2048-05-01'), '31.000|-|31|0|t|t', 'zero na liczniku');
  -- Prognoza uzupełnia tylko puste dni, swoją średnią.
  PERFORM pg_temp.f('woda', '2048-07-01', '2048-07-31', 62, 'prognoza'); PERFORM pg_temp.o('woda', '2048-07-01', 100); PERFORM pg_temp.o('woda', '2048-07-11', 150);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2048-07-01'), '92.000|-|31|21|t|t', 'odczyty i reszta z prognozy');

  -- Korekty: wpisana później zastępuje, także za kilka okresów naraz.
  PERFORM pg_temp.f('scieki', '2045-01-01', '2045-01-31', 31); PERFORM pg_temp.f('scieki', '2045-02-01', '2045-02-28', 28);
  PERFORM pg_temp.f('scieki', '2045-01-01', '2045-02-28', 118);
  UPDATE media.faktury SET created_at = now() + interval '1 hour' WHERE rodzaj = 'scieki' AND zuzycie_m3 = 118;
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2045-01-01'), '62.000|-|31|0|t|t', 'korekta zbiorcza');
  -- Korekta części okresu większa niż cała wcześniejsza faktura: reszta to zero, nie minus.
  PERFORM pg_temp.f('scieki', '2045-11-01', '2045-12-31', 20); PERFORM pg_temp.f('scieki', '2045-11-01', '2045-11-30', 30);
  UPDATE media.faktury SET created_at = now() + interval '1 hour' WHERE rodzaj = 'scieki' AND okres_do = '2045-11-30';
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2045-12-01'), '0.000|-|31|0|t|t', 'grudzień po korekcie listopada');
  PERFORM pg_temp.f('scieki', '2045-04-01', '2045-04-30', 30); PERFORM pg_temp.f('scieki', '2045-04-01', '2045-04-30', 45);
  UPDATE media.faktury SET created_at = now() + interval '1 hour' WHERE rodzaj = 'scieki' AND zuzycie_m3 = 45;
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2045-04-01'), '45.000|-|30|0|t|f', 'korekta tego samego okresu');

  -- Próg 45 dni: 45 jeszcze nie jest szacunkiem, 46 już tak.
  PERFORM pg_temp.f('scieki', '2045-06-01', '2045-07-15', 45); PERFORM pg_temp.f('scieki', '2045-09-01', '2045-10-16', 46);
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2045-06-01'), '30.000|-|30|0|t|f', '45 dni');
  PERFORM pg_temp.rowne(pg_temp.m('scieki', '2045-09-01'), '30.000|-|30|0|t|t', '46 dni');

  -- Styk okresów: także ostatnia faktura w takim ciągu; inny rodzaj, inny typ i faktura bez zużycia się nie liczą.
  PERFORM pg_temp.f('woda', '2046-01-01', '2046-02-01', 31); PERFORM pg_temp.f('woda', '2046-02-01', '2046-03-01', 28);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2046-02-01'), '28.000|-|28|0|t|f', 'ostatnia w ciągu');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2046-03-01'), NULL, 'bez resztki z jednego dnia');
  PERFORM pg_temp.f('woda', '2046-05-01', '2046-05-31', 31); PERFORM pg_temp.f('scieki', '2046-05-31', '2046-06-30', 1);
  PERFORM pg_temp.f('woda', '2046-05-31', '2046-06-30', 1, 'prognoza'); PERFORM pg_temp.f('woda', '2046-05-31', '2046-06-15', NULL);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2046-05-01'), '31.000|-|31|0|t|f', 'cudzy styk nie zabiera dnia');

  -- Gaz z fakturą tylko w jednej jednostce: drugą uzupełnia przelicznik z najbliższej faktury.
  PERFORM pg_temp.f('gaz', '2047-01-01', '2047-01-31', 31, 'rozliczenie', 372);
  PERFORM pg_temp.f('gaz', '2047-02-01', '2047-02-28', 28); PERFORM pg_temp.f('gaz', '2047-03-01', '2047-03-31', NULL, 'rozliczenie', 372);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2047-02-01'), '28.000|336.0|28|0|t|f', 'same m³');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2047-03-01'), '31.000|372.0|31|0|t|f', 'same kWh');
  PERFORM pg_temp.f('gaz', '2047-04-01', '2047-04-30', 30, 'rozliczenie', 0);
  PERFORM pg_temp.f('gaz', '2047-05-01', '2047-05-31', 31);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2047-05-01'), '31.000|372.0|31|0|t|f', 'zero kWh to nie przelicznik');
  ASSERT (SELECT dni_z_odczytow = 5 AND najdluzszy_okres_dni = 26 FROM media.v_zuzycie_miesieczne WHERE rodzaj = 'gaz' AND miesiac = '2044-01-01'), 'opis źródeł';
END $$;

-- Odczyty przeczą fakturze albo ktoś zabrał za dużo: suma jest z faktury, a miesiąc oznaczony.
DO $$ BEGIN
  PERFORM pg_temp.f('woda', '2060-01-01', '2060-02-29', 60);
  PERFORM pg_temp.o('woda', '2060-01-01', 10); PERFORM pg_temp.o('woda', '2060-02-01', 15); PERFORM pg_temp.o('woda', '2060-02-28', 20);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2060-02-01'), '55.000|-|29|0|t|t', 'dwa dni bez odczytu nie zużyły 50 m³');
  PERFORM pg_temp.f('woda', '2061-01-01', '2061-01-31', 13);
  PERFORM pg_temp.o('woda', '2061-01-01', 5); PERFORM pg_temp.o('woda', '2061-03-01', 17);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2061-02-01'), '0.000|-|28|0|t|t', 'zero z obcięcia to nie dokładne zero');
  -- Sezonowość to nie sprzeczność: luty o połowę mniejszy od stycznia.
  PERFORM pg_temp.f('woda', '2062-01-01', '2062-02-28', 90); PERFORM pg_temp.o('woda', '2062-01-01', 3); PERFORM pg_temp.o('woda', '2062-02-01', 63);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2062-02-01'), '30.000|-|28|0|t|f', 'zwykła różnica miesięcy');
  -- Licznik dał tyle co cała faktura albo trochę więcej: rozkład z licznika zostaje, reszcie zero.
  PERFORM pg_temp.f('gaz', '2066-03-01', '2066-04-30', 60, 'rozliczenie', 660); PERFORM pg_temp.o('gaz', '2066-03-01', 0); PERFORM pg_temp.o('gaz', '2066-04-01', 60);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2066-03-01'), '60.000|660.0|31|0|t|f', 'całość w marcu');
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2066-04-01'), '0.000|0.0|30|0|t|f', 'kwiecień bez zużycia');
  PERFORM pg_temp.f('woda', '2066-03-01', '2066-04-30', 60); PERFORM pg_temp.o('woda', '2066-03-01', 0); PERFORM pg_temp.o('woda', '2066-04-01', 61);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2066-03-01'), '60.000|-|31|0|t|t', 'o 1 m³ więcej niż faktura');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2066-04-01'), '0.000|-|30|0|t|t', 'zero niepewne');
  PERFORM pg_temp.f('woda', '2069-03-01', '2069-04-05', 60); PERFORM pg_temp.o('woda', '2069-03-01', 0); PERFORM pg_temp.o('woda', '2069-04-01', 60);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2069-04-01'), '0.000|-|5|0|f|t', 'pięć dni bez zużycia, mimo zaokrągleń sumy');
  -- Początek sezonu: miesiąc bez odczytu zużył 7 razy więcej i to nie jest sprzeczność.
  PERFORM pg_temp.f('woda', '2067-09-01', '2067-10-31', 102); PERFORM pg_temp.o('woda', '2067-09-01', 1); PERFORM pg_temp.o('woda', '2067-10-01', 13);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2067-10-01'), '90.000|-|31|0|t|f', 'sezonowość');
  -- Odczyt dłuższy od faktur porównujemy z ich sumą.
  PERFORM pg_temp.f('woda', '2068-03-01', '2068-03-31', 40); PERFORM pg_temp.f('woda', '2068-04-01', '2068-04-30', 20);
  PERFORM pg_temp.o('woda', '2068-03-01', 2); PERFORM pg_temp.o('woda', '2068-05-01', 62);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2068-03-01'), '40.000|-|31|0|t|f', 'suma zgodna co do joty');
  PERFORM pg_temp.f('woda', '2068-05-01', '2068-05-31', 40); PERFORM pg_temp.f('woda', '2068-06-01', '2068-06-30', 20);
  PERFORM pg_temp.o('woda', '2068-07-01', 162);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2068-05-01'), '40.000|-|31|0|t|t', 'licznik 100, faktury razem 60');
  -- Ostatni odczyt kilka dni po fakturach: nadwyżka z licznika nie może po cichu trafić w te dni.
  PERFORM pg_temp.f('woda', '2070-05-01', '2070-05-31', 40); PERFORM pg_temp.f('woda', '2070-06-01', '2070-06-30', 20);
  PERFORM pg_temp.o('woda', '2070-05-01', 0); PERFORM pg_temp.o('woda', '2070-07-05', 100); PERFORM pg_temp.o('woda', '2070-08-01', 127);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2070-05-01'), '40.000|-|31|0|t|t', 'maj');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2070-06-01'), '20.000|-|30|0|t|t', 'czerwiec');
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2070-07-01'), '67.000|-|31|0|t|t', 'lipiec z nadwyżką');
  -- Długi odczyt daje więcej niż faktura, która wystaje poza niego.
  PERFORM pg_temp.f('woda', '2071-04-01', '2071-05-15', 200); PERFORM pg_temp.o('woda', '2071-02-01', 0); PERFORM pg_temp.o('woda', '2071-05-01', 890);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2071-04-01'), '200.000|-|30|0|t|t', 'rozkład z długiego odczytu to przypuszczenie');
  -- Próg 20% i 2 m³, ten sam dla kWh.
  PERFORM pg_temp.f('gaz', '2063-01-01', '2063-01-31', 100, 'rozliczenie', 1100); PERFORM pg_temp.o('gaz', '2063-01-01', 0); PERFORM pg_temp.o('gaz', '2063-02-01', 119);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2063-01-01'), '100.000|1100.0|31|0|t|f', '19%');
  PERFORM pg_temp.f('gaz', '2063-02-01', '2063-02-28', 100, 'rozliczenie', 1100); PERFORM pg_temp.o('gaz', '2063-03-01', 240);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2063-02-01'), '100.000|1100.0|28|0|t|t', '21%');
  PERFORM pg_temp.f('gaz', '2063-03-01', '2063-03-31', 5, 'rozliczenie', 55); PERFORM pg_temp.o('gaz', '2063-04-01', 243.5);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2063-03-01'), '5.000|55.0|31|0|t|f', '1,5 m³ to mało, także w kWh');
  -- Rzadsze odczyty nie psują oceny miesięcy z własną fakturą.
  PERFORM pg_temp.f('woda', '2064-01-01', '2064-01-31', 31); PERFORM pg_temp.f('woda', '2064-02-01', '2064-02-29', 29);
  PERFORM pg_temp.o('woda', '2064-01-01', 1); PERFORM pg_temp.o('woda', '2064-03-01', 61);
  PERFORM pg_temp.rowne(pg_temp.m('woda', '2064-01-01'), '31.000|-|31|0|t|f', 'dokładna faktura zostaje dokładna');
  -- Przelicznik z najbliższej faktury, nie z najnowszej.
  PERFORM pg_temp.f('gaz', '2065-01-01', '2065-01-31', 31, 'rozliczenie', 310); PERFORM pg_temp.f('gaz', '2065-02-01', '2065-02-28', 28);
  PERFORM pg_temp.f('gaz', '2065-12-01', '2065-12-31', 31, 'rozliczenie', 372);
  PERFORM pg_temp.rowne(pg_temp.m('gaz', '2065-02-01'), '28.000|280.0|28|0|t|f', 'najbliższa faktura');
END $$;
DO $$ BEGIN
  INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES ('11111111-1111-1111-1111-111111111111', 'gaz', '0026-01-01', 1);
  RAISE EXCEPTION 'przeszedł rok 0026';
EXCEPTION WHEN check_violation THEN NULL; END $$;
DO $$ BEGIN
  PERFORM pg_temp.f('woda', '2026-01-01', '20260-01-31', 1);
  RAISE EXCEPTION 'przeszedł rok 20260';
EXCEPTION WHEN check_violation THEN NULL; END $$;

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
  UPDATE media.faktury SET transakcja_id = pg_temp.tx(50, 100, '1/2') WHERE id = p1;
  ASSERT (SELECT cena_m3 = 5 FROM media.v_faktury WHERE id = r), 'prognoza po podziale liczy się z pełnej kwoty';
  UPDATE media.faktury SET okres_od = '2042-12-15' WHERE id = p1;
  ASSERT (SELECT cena_m3 IS NULL FROM media.v_faktury WHERE id = r), 'prognoza wystaje poza okres';
  UPDATE media.faktury SET okres_od = '2043-01-01' WHERE id = p1;
  p1 := pg_temp.f('gaz', '2043-02-01', '2043-02-28', 12, 'rozliczenie', NULL, NULL, pg_temp.tx(20));
  ASSERT (SELECT bool_and(nachodzi_rozliczenie AND cena_m3 IS NULL) FROM media.v_faktury WHERE id IN (r, p1)), 'korekta: ceny nie zgadujemy';
  DELETE FROM media.faktury WHERE id = p1;
  PERFORM pg_temp.f('scieki', '2043-05-05', '2043-05-05', 1, 'rozliczenie', NULL, NULL, pg_temp.tx(5)); PERFORM pg_temp.f('scieki', '2043-05-05', '2043-05-05', 2, 'rozliczenie', NULL, NULL, pg_temp.tx(5));
  ASSERT (SELECT bool_and(nachodzi_rozliczenie) FROM media.v_faktury WHERE okres_od = '2043-05-05'), 'ten sam jeden dzień';
  ASSERT (SELECT cena_m3 = 5 AND NOT nachodzi_rozliczenie FROM media.v_faktury WHERE id = r), 'bez korekty cena wraca';
  r := pg_temp.f('woda', '2043-01-01', '2043-01-31', 0, 'rozliczenie', NULL, NULL, pg_temp.tx(20));
  ASSERT (SELECT cena_m3 IS NULL AND koszt_okresu = 20 FROM media.v_faktury WHERE id = r), 'zerowe zużycie';
  r := pg_temp.f('woda', '2043-02-01', '2043-02-28', 5);
  ASSERT (SELECT cena_m3 IS NULL AND zuzycie_m3 = 5 FROM media.v_faktury WHERE id = r), 'bez wydatku: zużycie jest, ceny nie ma';
  -- Stan płatności z zapisu faktury (#300).
  PERFORM media.zapisz_fakture('{"id": "fd000000-0000-0000-0000-000000000001", "rodzaj": "scieki", "numer": "ZUZ/1", "okres_od": "2043-01-01", "okres_do": "2043-01-31", "zuzycie_m3": 10,
    "wydatek": {"tryb": "nowy", "id": "ed000000-0000-0000-0000-000000000001", "kwota_pelna": 90, "osoba": "A", "termin": "2043-02-10", "kontrahent": "Wodociągi"}}');
  ASSERT (SELECT cena_m3 = 9 FROM media.v_faktury WHERE numer = 'ZUZ/1');
  ASSERT (SELECT (kontrahent, termin, czeka_na_bank, potwierdzony, cena_m3, osoba) = ('wodociągi', '2043-02-10'::date, true, false, 9, 'A') FROM media.v_faktury WHERE numer = 'ZUZ/1'), 'stan płatności';
END $$;

DO $$ BEGIN
  -- Zobowiązanie czeka z innym wydatkiem niż ten z faktury: faktura na nic nie czeka.
  UPDATE media.faktury SET transakcja_id = pg_temp.tx(1) WHERE numer = 'ZUZ/1';
  ASSERT (SELECT NOT czeka_na_bank FROM media.v_faktury WHERE numer = 'ZUZ/1'), 'cudze oczekiwanie';
END $$;

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM media.v_zuzycie_miesieczne WHERE miesiac >= '2040-01-01') AND NOT EXISTS (SELECT 1 FROM media.v_faktury WHERE okres_od >= '2040-01-01'), 'B nie widzi danych A';
  INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES
    ('22222222-2222-2222-2222-222222222222', 'gaz', '2040-01-01', 0), ('22222222-2222-2222-2222-222222222222', 'gaz', '2040-02-01', 7);
  ASSERT (SELECT zuzycie_m3 = 7 AND zuzycie_kwh IS NULL FROM media.v_zuzycie_miesieczne WHERE miesiac = '2040-01-01'), 'B ma swoje, bez przelicznika od A';
  -- kWh za część miesiąca nie staje obok m³ za cały.
  INSERT INTO media.faktury (household_id, rodzaj, okres_od, okres_do, zuzycie_kwh) VALUES ('22222222-2222-2222-2222-222222222222', 'gaz', '2040-01-01', '2040-01-15', 50);
  ASSERT (SELECT (zuzycie_m3, zuzycie_kwh IS NULL, pelny) = (7, true, true) FROM media.v_zuzycie_miesieczne WHERE miesiac = '2040-01-01'), 'kWh niepełne';
END $$;
RESET ROLE;
-- Rola serwisowa widzi wszystkich, ale gospodarstw nie miesza.
INSERT INTO public.households (id, name) VALUES ('33333333-3333-3333-3333-333333333333', 'C'), ('44444444-4444-4444-4444-444444444444', 'D');
INSERT INTO media.faktury (household_id, rodzaj, okres_od, okres_do, zuzycie_m3) VALUES
  ('33333333-3333-3333-3333-333333333333', 'woda', '2040-01-01', '2040-01-31', 10), ('44444444-4444-4444-4444-444444444444', 'woda', '2040-01-01', '2040-01-31', 20);
SET ROLE service_role;
DO $$ BEGIN
  ASSERT (SELECT array_agg(zuzycie_m3 ORDER BY household_id) = ARRAY[40, 7]::numeric[] FROM media.v_zuzycie_miesieczne WHERE rodzaj = 'gaz' AND miesiac = '2040-01-01'), 'osobno A i B';
  ASSERT (SELECT array_agg(zuzycie_m3 ORDER BY household_id) = ARRAY[10, 20]::numeric[] FROM media.v_zuzycie_miesieczne WHERE rodzaj = 'woda' AND miesiac = '2040-01-01'
           AND household_id IN ('33333333-3333-3333-3333-333333333333', '44444444-4444-4444-4444-444444444444')), 'osobno C i D';
END $$;
RESET ROLE;
DELETE FROM public.households WHERE name IN ('C', 'D');
\echo 'OK: testy zużycia mediów przeszły'
