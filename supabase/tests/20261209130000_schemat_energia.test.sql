-- Testy schematu energia (#165). Wartości wyłącznie syntetyczne.
-- Gospodarstwa i użytkownicy A/B z migration/tests/014_seed.sql.
\set ON_ERROR_STOP on

-- ── struktura: RLS, uprawnienia, brak dostępu anon ──────────────────────────
DO $$
DECLARE
  t text;
  tabele constant text[] := ARRAY['licznik_godzinowy','pompa_dzienna','pogoda_dzienna','taryfy','faktury',
                                  'inwestycja','ceny_wegla','instalacja','zmiany_ustawien'];
BEGIN
  ASSERT (SELECT array_agg(tablename::text ORDER BY tablename) FROM pg_tables WHERE schemaname = 'energia')
       = (SELECT array_agg(x ORDER BY x) FROM unnest(tabele) x), 'komplet tabel energia';
  ASSERT has_schema_privilege('authenticated', 'energia', 'USAGE'), 'authenticated: USAGE na schemacie';
  ASSERT has_schema_privilege('service_role', 'energia', 'USAGE'), 'service_role: USAGE na schemacie';
  ASSERT NOT has_schema_privilege('anon', 'energia', 'USAGE'), 'anon bez USAGE na schemacie';
  FOREACH t IN ARRAY tabele LOOP
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = format('energia.%I', t)::regclass), 'RLS włączone: ' || t;
    ASSERT (SELECT count(*) FROM pg_policies WHERE schemaname = 'energia' AND tablename = t) = 4, '4 polityki: ' || t;
    ASSERT has_table_privilege('authenticated', format('energia.%I', t), 'SELECT, INSERT, UPDATE, DELETE'), 'authenticated CRUD: ' || t;
    ASSERT has_table_privilege('service_role', format('energia.%I', t), 'SELECT, INSERT, UPDATE, DELETE'), 'service_role CRUD: ' || t;
    ASSERT NOT has_table_privilege('anon', format('energia.%I', t), 'SELECT'), 'anon bez SELECT: ' || t;
    ASSERT (SELECT confdeltype FROM pg_constraint
            WHERE conrelid = format('energia.%I', t)::regclass AND contype = 'f'
              AND confrelid = 'public.households'::regclass) = 'c', 'household_id ON DELETE CASCADE: ' || t;
  END LOOP;
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'energia' AND roles <> '{authenticated}'::name[]),
    'wszystkie polityki energia tylko TO authenticated';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'energia'
                     AND (coalesce(qual, '') || coalesce(with_check, '')) ~ 'auth\.uid\(\)'
                     AND (coalesce(qual, '') || coalesce(with_check, '')) !~ 'SELECT auth\.uid\(\)'),
    'polityki używają (SELECT auth.uid()) — initplan';
  -- migracja nie zależy od schematu budzet
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_depend d JOIN pg_class c ON c.oid = d.refobjid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'budzet'
      AND d.objid IN (SELECT oid FROM pg_class WHERE relnamespace = 'energia'::regnamespace)), 'brak zależności od budzet';
END $$;

-- ── dane syntetyczne: po jednym wierszu w każdej tabeli dla A i B ───────────
INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh, zrodlo)
SELECT h, '2030-01-01 00:00+01', 1.000, 0.000, 1.000, 0.000, 'elicznik_csv'
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, cwu_kwh, chlodzenie_kwh, temp_zewn_c)
SELECT h, '2030-01-01', 10.00, 2.00, 0.00, -1.5
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.pogoda_dzienna (household_id, data, temp_sr_c, temp_min_c, temp_max_c, naslonecznienie_kwh_m2)
SELECT h, '2030-01-01', 0.0, -5.0, 5.0, 1.00
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto)
SELECT h, '2030-01-01', '2030-12-31', 'G11', 1.0000
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.faktury (household_id, numer, data_wystawienia, okres_od, okres_do, kwota_brutto, zuzycie_kwh, typ)
SELECT h, 'TEST/0001', '2030-02-01', '2030-01-01', '2030-01-31', 100.00, 100.0, 'rozliczeniowa'
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.inwestycja (household_id, koszt_netto, rok_bazowy)
SELECT h, 1.00, 2030
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.ceny_wegla (household_id, rok, cena_t_brutto, zrodlo)
SELECT h, 2030, 1.00, 'prognoza'
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.instalacja (household_id, od, typ, moc_kw, opis)
SELECT h, '2030-01-01', 'pv', 1.000, 'test'
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;
INSERT INTO energia.zmiany_ustawien (household_id, od, kategoria, opis, parametry)
SELECT h, '2030-01-01 12:00+01', 'obnizenie', 'test', '{"obnizenie_k":1}'
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;

-- ── RLS: A nie czyta i nie pisze wierszy B w żadnej tabeli ──────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE
  t  text;
  n  bigint;
  hb constant uuid := '22222222-2222-2222-2222-222222222222';
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'energia' ORDER BY 1 LOOP
    EXECUTE format('SELECT count(*) FROM energia.%I', t) INTO n;
    ASSERT n = 1, 'A widzi tylko swój wiersz: ' || t;
    EXECUTE format('SELECT count(*) FROM energia.%I WHERE household_id = $1', t) USING hb INTO n;
    ASSERT n = 0, 'A nie widzi wierszy B: ' || t;

    EXECUTE format('UPDATE energia.%I SET household_id = household_id WHERE household_id = $1', t) USING hb;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, 'A nie zmienia wierszy B: ' || t;
    EXECUTE format('DELETE FROM energia.%I WHERE household_id = $1', t) USING hb;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, 'A nie usuwa wierszy B: ' || t;

    -- UPDATE / DELETE bez WHERE dotyka tylko własnego wiersza (w podtransakcji,
    -- cofanej wyjątkiem P0001, żeby nie stracić danych do dalszych testów)
    BEGIN
      EXECUTE format('UPDATE energia.%I SET household_id = household_id', t);
      GET DIAGNOSTICS n = ROW_COUNT;
      ASSERT n = 1, 'UPDATE bez WHERE dotyka tylko własnego wiersza: ' || t;
      EXECUTE format('DELETE FROM energia.%I', t);
      GET DIAGNOSTICS n = ROW_COUNT;
      ASSERT n = 1, 'DELETE bez WHERE usuwa tylko własny wiersz: ' || t;
      RAISE EXCEPTION 'cofnij' USING ERRCODE = 'P0001';
    EXCEPTION WHEN raise_exception THEN NULL;
    END;

    -- wstawienie do cudzego gospodarstwa (kopia własnego wiersza z household_id B)
    BEGIN
      EXECUTE format(
        'INSERT INTO energia.%1$I SELECT (jsonb_populate_record(NULL::energia.%1$I,
           to_jsonb(x) || jsonb_build_object(''household_id'', $1)
           || CASE WHEN to_jsonb(x) ? ''id'' THEN jsonb_build_object(''id'', gen_random_uuid()) ELSE ''{}'' END)).*
         FROM energia.%1$I x', t) USING hb;
      ASSERT false, 'RLS powinno odrzucić INSERT do B: ' || t;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    -- przeniesienie własnego wiersza do B
    BEGIN
      EXECUTE format('UPDATE energia.%I SET household_id = $1', t) USING hb;
      ASSERT false, 'RLS powinno odrzucić przeniesienie do B: ' || t;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

-- bez zalogowanego użytkownika — nic
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$
DECLARE t text; n bigint;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'energia' LOOP
    EXECUTE format('SELECT count(*) FROM energia.%I', t) INTO n;
    ASSERT n = 0, 'brak auth.uid() → brak wierszy: ' || t;
  END LOOP;
END $$;
RESET ROLE;

DO $$
DECLARE t text; n bigint;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'energia' LOOP
    EXECUTE format('SELECT count(*) FROM energia.%I WHERE household_id = %L', t, '22222222-2222-2222-2222-222222222222') INTO n;
    ASSERT n = 1, 'wiersz B nietknięty: ' || t;
  END LOOP;
  ASSERT (SELECT count(*) FROM energia.licznik_godzinowy WHERE household_id = '22222222-2222-2222-2222-222222222222' AND pobor_kwh = 1.000) = 1, 'wartości B bez zmian';
END $$;

-- ── taryfy: okresy nie mogą się nakładać ─────────────────────────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE ha constant uuid := '11111111-1111-1111-1111-111111111111';
BEGIN
  -- istnieje [2030-01-01, 2030-12-31]; okres przylegający jest dozwolony
  INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto) VALUES (ha, '2031-01-01', '2031-06-30', 'G11', 1.0000);
  BEGIN
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto) VALUES (ha, '2030-06-01', '2030-07-31', 'G11', 1.0000);
    ASSERT false, 'okres wewnątrz istniejącego';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto) VALUES (ha, '2030-12-31', '2031-01-01', 'G12W', 1.0000);
    ASSERT false, 'wspólny dzień graniczny (okres obustronnie domknięty)';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  -- otwarty okres (do NULL) od lipca 2031
  INSERT INTO energia.taryfy (household_id, od, taryfa, cena_kwh_brutto) VALUES (ha, '2031-07-01', 'G12W', 1.0000);
  BEGIN
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto) VALUES (ha, '2040-01-01', '2040-12-31', 'G11', 1.0000);
    ASSERT false, 'okres w środku otwartego';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.taryfy (household_id, od, taryfa, cena_kwh_brutto) VALUES (ha, '2035-01-01', 'G11', 1.0000);
    ASSERT false, 'drugi otwarty okres';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  BEGIN
    UPDATE energia.taryfy SET "do" = '2031-02-01' WHERE od = '2030-01-01';
    ASSERT false, 'wydłużenie okresu na następny';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;
  -- domknięcie otwartego okresu i nowy po nim — dozwolone
  UPDATE energia.taryfy SET "do" = '2031-12-31' WHERE od = '2031-07-01';
  INSERT INTO energia.taryfy (household_id, od, taryfa, cena_kwh_brutto) VALUES (ha, '2032-01-01', 'G12W', 1.0000);

  BEGIN
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto) VALUES (ha, '2033-02-01', '2033-01-01', 'G11', 1.0000);
    ASSERT false, 'do < od';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto, limit_kwh) VALUES (ha, '2029-01-01', '2029-12-31', 'G11', 1.0000, 1.0);
    ASSERT false, 'limit bez ceny ponad limit';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto, cena_ponad_limit_brutto, limit_kwh)
  VALUES (ha, '2029-01-01', '2029-12-31', 'G11', 1.0000, 2.0000, 1.0);
END $$;

-- inne gospodarstwo może mieć ten sam okres (B ma już [2030-01-01, 2030-12-31])
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$ BEGIN
  INSERT INTO energia.taryfy (household_id, od, taryfa, cena_kwh_brutto)
  VALUES ('22222222-2222-2222-2222-222222222222', '2031-07-01', 'G12W', 1.0000);
END $$;

-- ── kWh: wartości ujemne odrzucane, NULL dozwolony ───────────────────────────
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE
  ha  constant uuid := '11111111-1111-1111-1111-111111111111';
  kol text;
BEGIN
  FOREACH kol IN ARRAY ARRAY['pobor_kwh','oddanie_kwh','pobor_bil_kwh','oddanie_bil_kwh'] LOOP
    BEGIN
      EXECUTE format('INSERT INTO energia.licznik_godzinowy (household_id, od, %I) VALUES ($1, ''2030-01-02 00:00+01'', -0.001)', kol) USING ha;
      ASSERT false, 'ujemne ' || kol;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  FOREACH kol IN ARRAY ARRAY['ogrzewanie_kwh','cwu_kwh','chlodzenie_kwh'] LOOP
    BEGIN
      EXECUTE format('INSERT INTO energia.pompa_dzienna (household_id, data, %I) VALUES ($1, ''2030-01-02'', -0.01)', kol) USING ha;
      ASSERT false, 'ujemne ' || kol;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO energia.pogoda_dzienna (household_id, data, naslonecznienie_kwh_m2) VALUES (ha, '2030-01-02', -0.01);
    ASSERT false, 'ujemne nasłonecznienie';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- NULL = brak odczytu / brak danych z chmury
  INSERT INTO energia.licznik_godzinowy (household_id, od) VALUES (ha, '2030-01-02 00:00+01');
  INSERT INTO energia.pompa_dzienna (household_id, data) VALUES (ha, '2030-01-02');
  ASSERT (SELECT pobor_kwh IS NULL AND oddanie_kwh IS NULL AND pobor_bil_kwh IS NULL AND oddanie_bil_kwh IS NULL AND NOT szacunek
          FROM energia.licznik_godzinowy WHERE household_id = ha AND od = '2030-01-02 00:00+01'), 'NULL w liczniku, szacunek domyślnie false';
  ASSERT (SELECT ogrzewanie_kwh IS NULL AND cwu_kwh IS NULL AND chlodzenie_kwh IS NULL
          FROM energia.pompa_dzienna WHERE household_id = ha AND data = '2030-01-02'), 'NULL w pompie';
  -- zero jest dozwolone (to nie to samo co NULL)
  INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh) VALUES (ha, '2030-01-02 01:00+01', 0);

  -- pozostałe CHECK
  BEGIN
    INSERT INTO energia.licznik_godzinowy (household_id, od) VALUES (ha, '2030-01-02 02:30+01');
    ASSERT false, 'od nie na pełnej godzinie';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.licznik_godzinowy (household_id, od, zrodlo) VALUES (ha, '2030-01-02 03:00+01', 'reczne');
    ASSERT false, 'zrodlo spoza listy';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.faktury (household_id, numer, data_wystawienia, typ) VALUES (ha, 'TEST/0002', '2030-03-01', 'inna');
    ASSERT false, 'typ faktury spoza listy';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- numer opcjonalny: wiele dokumentów bez numeru, ale numer unikalny w gospodarstwie
  INSERT INTO energia.faktury (household_id, data_wystawienia, typ) VALUES (ha, '2030-04-01', 'prognoza'), (ha, '2030-05-01', 'prognoza');
  ASSERT (SELECT count(*) FROM energia.faktury WHERE household_id = ha AND numer IS NULL) = 2, 'dwie faktury bez numeru';
  BEGIN
    INSERT INTO energia.faktury (household_id, numer, data_wystawienia, typ) VALUES (ha, 'TEST/0001', '2030-06-01', 'nota');
    ASSERT false, 'duplikat numeru w gospodarstwie';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.faktury (household_id, numer, data_wystawienia, typ) VALUES (ha, '   ', '2030-06-01', 'nota');
    ASSERT false, 'pusty numer (zamiast NULL)';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- korekta może być ujemna
  INSERT INTO energia.faktury (household_id, numer, data_wystawienia, kwota_brutto, zuzycie_kwh, typ)
  VALUES (ha, 'TEST/K/0001', '2030-03-01', -1.00, -1.0, 'korekta');
  BEGIN
    INSERT INTO energia.instalacja (household_id, od, typ, moc_kw) VALUES (ha, '2030-06-01', 'magazyn', 1);
    ASSERT false, 'typ instalacji spoza listy';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.zmiany_ustawien (household_id, od, kategoria, opis) VALUES (ha, now(), 'tryb', 'x');
    ASSERT false, 'kategoria spoza listy';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.zmiany_ustawien (household_id, od, kategoria, opis, parametry) VALUES (ha, now(), 'inne', 'x', '[1]');
    ASSERT false, 'parametry muszą być obiektem';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.ceny_wegla (household_id, rok, cena_t_brutto, zrodlo) VALUES (ha, 2031, 1, 'inne');
    ASSERT false, 'zrodlo ceny węgla spoza listy';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.inwestycja (household_id) VALUES (ha);
    ASSERT false, 'drugi wiersz inwestycji dla gospodarstwa';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  ASSERT (SELECT wspolczynnik_netmetering = 0.8 AND lata_sredniej = 3 AND temp_bazowa_hdd = 18
          FROM energia.inwestycja WHERE household_id = ha), 'domyślne parametry inwestycji';
  -- wzrosty cen w procentach (5 = 5%), nie ułamek
  UPDATE energia.inwestycja SET wzrost_cen_pradu = 5, wzrost_cen_wegla = 12.5 WHERE household_id = ha;
  UPDATE energia.inwestycja SET wzrost_cen_pradu = -3.25 WHERE household_id = ha;
  ASSERT (SELECT wzrost_cen_pradu = -3.25 AND wzrost_cen_wegla = 12.5
          FROM energia.inwestycja WHERE household_id = ha), 'wzrost cen w procentach';
  BEGIN
    UPDATE energia.inwestycja SET wzrost_cen_pradu = -100 WHERE household_id = ha;
    ASSERT false, 'spadek o 100% lub więcej';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE energia.inwestycja SET wzrost_cen_wegla = 1000 WHERE household_id = ha;
    ASSERT false, 'wzrost poza numeric(5,2)';
  EXCEPTION WHEN numeric_value_out_of_range THEN NULL;
  END;
END $$;

-- ── zmiana czasu: doba 25-godzinna, agregat w Europe/Warsaw ──────────────────
DO $$
DECLARE ha constant uuid := '11111111-1111-1111-1111-111111111111';
BEGIN
  INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh)
  SELECT ha, g, 0.001
  FROM generate_series('2030-10-27 00:00 Europe/Warsaw'::timestamptz, '2030-10-27 23:00 Europe/Warsaw'::timestamptz, interval '1 hour') g;
  ASSERT (SELECT count(*) FROM energia.licznik_godzinowy
          WHERE household_id = ha AND (od AT TIME ZONE 'Europe/Warsaw')::date = '2030-10-27') = 25, 'doba 25 h przy zmianie czasu';
END $$;
RESET ROLE;

-- ── klucze naturalne: powtórny upsert nie dodaje wiersza ────────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE
  ha constant uuid := '11111111-1111-1111-1111-111111111111';
  i  int;
BEGIN
  FOR i IN 1..2 LOOP
    INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto)
    VALUES (ha, '2028-01-01', '2028-12-31', 'G11', 1.0000 + i)
    ON CONFLICT (household_id, od) DO UPDATE SET cena_kwh_brutto = EXCLUDED.cena_kwh_brutto, "do" = EXCLUDED."do";
    INSERT INTO energia.instalacja (household_id, od, typ, moc_kw)
    VALUES (ha, '2036-01-01', 'pompa', i)
    ON CONFLICT (household_id, od, typ) DO UPDATE SET moc_kw = EXCLUDED.moc_kw;
    INSERT INTO energia.zmiany_ustawien (household_id, od, kategoria, opis)
    VALUES (ha, '2036-01-01 12:00+01', 'cwu', 'wersja ' || i)
    ON CONFLICT (household_id, od, kategoria) DO UPDATE SET opis = EXCLUDED.opis;
  END LOOP;
  ASSERT (SELECT count(*) FROM energia.taryfy WHERE household_id = ha AND od = '2028-01-01') = 1, 'upsert taryfy';
  ASSERT (SELECT cena_kwh_brutto FROM energia.taryfy WHERE household_id = ha AND od = '2028-01-01') = 3, 'upsert taryfy nadpisuje';
  ASSERT (SELECT count(*) FROM energia.instalacja WHERE household_id = ha AND od = '2036-01-01') = 1, 'upsert instalacja';
  ASSERT (SELECT moc_kw FROM energia.instalacja WHERE household_id = ha AND od = '2036-01-01') = 2, 'upsert instalacja nadpisuje';
  ASSERT (SELECT count(*) FROM energia.zmiany_ustawien WHERE household_id = ha AND od = '2036-01-01 12:00+01') = 1, 'upsert zmiany_ustawien';
  ASSERT (SELECT opis FROM energia.zmiany_ustawien WHERE household_id = ha AND od = '2036-01-01 12:00+01') = 'wersja 2', 'upsert zmiany nadpisuje';
  -- ta sama data, inny typ / kategoria — osobne wiersze
  INSERT INTO energia.instalacja (household_id, od, typ, moc_kw) VALUES (ha, '2036-01-01', 'pv', 1);
  INSERT INTO energia.zmiany_ustawien (household_id, od, kategoria, opis) VALUES (ha, '2036-01-01 12:00+01', 'krzywa', 'x');
END $$;

-- ── id nadane przez aplikację (#251): ponowione dodanie nie robi duplikatu ───
DO $$
DECLARE
  ha constant uuid := '11111111-1111-1111-1111-111111111111';
  nowe constant uuid := '99999999-0000-4000-8000-000000000001';
  t text; n bigint; wstaw text;
BEGIN
  FOREACH t IN ARRAY ARRAY['taryfy','faktury','zmiany_ustawien'] LOOP
    wstaw := CASE t
      WHEN 'taryfy' THEN 'INSERT INTO energia.taryfy (id, household_id, od, "do", taryfa, cena_kwh_brutto) VALUES ($1, $2, ''2027-01-01'', ''2027-12-31'', ''G11'', 1)'
      WHEN 'faktury' THEN 'INSERT INTO energia.faktury (id, household_id, numer, data_wystawienia, typ) VALUES ($1, $2, ''TEST/ID'', ''2027-01-01'', ''nota'')'
      ELSE 'INSERT INTO energia.zmiany_ustawien (id, household_id, od, kategoria, opis) VALUES ($1, $2, ''2027-01-01 12:00+01'', ''inne'', ''x'')' END;
    EXECUTE wstaw USING nowe, ha;
    BEGIN
      EXECUTE wstaw USING nowe, ha;
      ASSERT false, 'drugie dodanie z tym samym id: ' || t;
    EXCEPTION WHEN unique_violation OR exclusion_violation THEN NULL;
    END;
    EXECUTE format('SELECT count(*) FROM energia.%I WHERE id = $1 AND household_id = $2', t) INTO n USING nowe, ha;
    ASSERT n = 1, 'zapisany wpis widać po id: ' || t;
  END LOOP;
END $$;

-- ── zaktualizowano ustawiane przy UPDATE (także upsercie) ────────────────────
DO $$
DECLARE ha constant uuid := '11111111-1111-1111-1111-111111111111';
BEGIN
  INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh, zaktualizowano)
  VALUES (ha, '2037-01-01 00:00+01', 1, '2000-01-01');
  ASSERT (SELECT zaktualizowano FROM energia.licznik_godzinowy WHERE household_id = ha AND od = '2037-01-01 00:00+01') = '2000-01-01', 'INSERT zachowuje podaną wartość';
  INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh)
  VALUES (ha, '2037-01-01 00:00+01', 2)
  ON CONFLICT (household_id, od) DO UPDATE SET pobor_kwh = EXCLUDED.pobor_kwh, zaktualizowano = '2000-01-01';
  ASSERT (SELECT zaktualizowano = now() AND pobor_kwh = 2 FROM energia.licznik_godzinowy
          WHERE household_id = ha AND od = '2037-01-01 00:00+01'), 'trigger ustawia zaktualizowano = now() przy upsercie';
END $$;
RESET ROLE;

-- ── usunięcie gospodarstwa kasuje jego dane energia ──────────────────────────
DO $$
DECLARE
  hc constant uuid := '33333333-3333-3333-3333-333333333333';
  t text; n bigint;
BEGIN
  INSERT INTO public.households (id, name) VALUES (hc, 'C');
  INSERT INTO energia.licznik_godzinowy (household_id, od) VALUES (hc, '2030-01-01 00:00+01');
  INSERT INTO energia.taryfy (household_id, od, taryfa, cena_kwh_brutto) VALUES (hc, '2030-01-01', 'G11', 1);
  INSERT INTO energia.inwestycja (household_id) VALUES (hc);
  DELETE FROM public.households WHERE id = hc;
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'energia' LOOP
    EXECUTE format('SELECT count(*) FROM energia.%I WHERE household_id = %L', t, hc) INTO n;
    ASSERT n = 0, 'CASCADE: ' || t;
  END LOOP;
END $$;

\echo 'OK: wszystkie testy schematu energia przeszły'
