-- Testy energia.odczyty_miesieczne (#166). Wartości wyłącznie syntetyczne.
-- Gospodarstwa i użytkownicy A/B z migration/tests/014_seed.sql.
\set ON_ERROR_STOP on

-- ── struktura: RLS, polityki, uprawnienia ───────────────────────────────────
DO $$ BEGIN
  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = 'energia.odczyty_miesieczne'::regclass), 'RLS włączone';
  ASSERT (SELECT count(*) FROM pg_policies WHERE schemaname = 'energia' AND tablename = 'odczyty_miesieczne') = 4, '4 polityki';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'energia' AND tablename = 'odczyty_miesieczne'
                     AND roles <> '{authenticated}'::name[]), 'polityki tylko TO authenticated';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'energia' AND tablename = 'odczyty_miesieczne'
                     AND (coalesce(qual, '') || coalesce(with_check, '')) !~ 'SELECT auth\.uid\(\)'), 'polityki z (SELECT auth.uid())';
  ASSERT has_table_privilege('authenticated', 'energia.odczyty_miesieczne', 'SELECT, INSERT, UPDATE, DELETE'), 'authenticated CRUD';
  ASSERT has_table_privilege('service_role', 'energia.odczyty_miesieczne', 'SELECT, INSERT, UPDATE, DELETE'), 'service_role CRUD';
  ASSERT NOT has_table_privilege('anon', 'energia.odczyty_miesieczne', 'SELECT'), 'anon bez SELECT';
  ASSERT (SELECT confdeltype FROM pg_constraint WHERE conrelid = 'energia.odczyty_miesieczne'::regclass AND contype = 'f'
            AND confrelid = 'public.households'::regclass) = 'c', 'household_id ON DELETE CASCADE';
  ASSERT (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_constraint c
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
          WHERE c.conrelid = 'energia.odczyty_miesieczne'::regclass AND c.contype = 'p')
       = ARRAY['household_id', 'miesiac'], 'PK (household_id, miesiac) pod upsert';
END $$;

INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh, produkcja_kwh, oddanie_kwh)
SELECT h, '2030-01-01', 100.0, 50.0, 25.0
FROM unnest(ARRAY['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222']::uuid[]) h;

-- ── RLS: A widzi i zmienia tylko swoje ─────────────────────────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE
  ha constant uuid := '11111111-1111-1111-1111-111111111111';
  hb constant uuid := '22222222-2222-2222-2222-222222222222';
  n  bigint;
BEGIN
  ASSERT (SELECT count(*) FROM energia.odczyty_miesieczne) = 1, 'A widzi tylko swój wiersz';
  UPDATE energia.odczyty_miesieczne SET uwagi = 'x' WHERE household_id = hb;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'A nie zmienia wierszy B';
  DELETE FROM energia.odczyty_miesieczne WHERE household_id = hb;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'A nie usuwa wierszy B';
  BEGIN
    INSERT INTO energia.odczyty_miesieczne (household_id, miesiac) VALUES (hb, '2030-02-01');
    ASSERT false, 'RLS powinno odrzucić INSERT do B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE energia.odczyty_miesieczne SET household_id = hb;
    ASSERT false, 'RLS powinno odrzucić przeniesienie do B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- upsert jak w imporcie: drugie uruchomienie nie dodaje wiersza, nadpisuje wartości
  FOR n IN 1..2 LOOP
    INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, pobor_kwh, produkcja_kwh, oddanie_kwh)
    VALUES (ha, '2029-12-01', 10.0 * n, NULL, 0)
    ON CONFLICT (household_id, miesiac) DO UPDATE
      SET pobor_kwh = EXCLUDED.pobor_kwh, produkcja_kwh = EXCLUDED.produkcja_kwh, oddanie_kwh = EXCLUDED.oddanie_kwh;
  END LOOP;
  ASSERT (SELECT count(*) FROM energia.odczyty_miesieczne WHERE household_id = ha) = 2, 'upsert nie dubluje';
  ASSERT (SELECT pobor_kwh = 20.0 AND produkcja_kwh IS NULL AND oddanie_kwh = 0
          FROM energia.odczyty_miesieczne WHERE household_id = ha AND miesiac = '2029-12-01'), 'upsert nadpisuje; NULL ≠ 0';
  ASSERT (SELECT zaktualizowano = now() FROM energia.odczyty_miesieczne
          WHERE household_id = ha AND miesiac = '2029-12-01'), 'trigger zaktualizowano przy upsercie';

  -- CHECK
  BEGIN
    INSERT INTO energia.odczyty_miesieczne (household_id, miesiac) VALUES (ha, '2030-03-15');
    ASSERT false, 'miesiac nie na 1. dniu';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.odczyty_miesieczne (household_id, miesiac, oddanie_kwh) VALUES (ha, '2030-03-01', -0.1);
    ASSERT false, 'ujemne kWh';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM energia.odczyty_miesieczne) = 0, 'bez auth.uid() → brak wierszy';
END $$;
RESET ROLE;

DO $$
DECLARE hc constant uuid := '33333333-3333-3333-3333-333333333333';
BEGIN
  ASSERT (SELECT pobor_kwh = 100.0 AND uwagi IS NULL FROM energia.odczyty_miesieczne
          WHERE household_id = '22222222-2222-2222-2222-222222222222'), 'wiersz B nietknięty';
  INSERT INTO public.households (id, name) VALUES (hc, 'C');
  INSERT INTO energia.odczyty_miesieczne (household_id, miesiac) VALUES (hc, '2030-01-01');
  DELETE FROM public.households WHERE id = hc;
  ASSERT NOT EXISTS (SELECT 1 FROM energia.odczyty_miesieczne WHERE household_id = hc), 'CASCADE';
END $$;

-- ── faktury bez numeru: klucz (typ, data_wystawienia, okres) ────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE
  ha constant uuid := '11111111-1111-1111-1111-111111111111';
  i  int;
BEGIN
  -- dwa uruchomienia importu: drugie aktualizuje, nie dodaje (także przy okresie NULL)
  FOR i IN 1..2 LOOP
    INSERT INTO energia.faktury (household_id, data_wystawienia, okres_od, okres_do, kwota_brutto, typ)
    VALUES (ha, '2030-02-01', '2030-01-01', '2030-01-31', 10.00 * i, 'nota'),
           (ha, '2030-03-01', NULL, NULL, -1.00 * i, 'korekta')
    ON CONFLICT (household_id, typ, data_wystawienia, okres_od, okres_do) WHERE numer IS NULL
    DO UPDATE SET kwota_brutto = EXCLUDED.kwota_brutto;
    INSERT INTO energia.faktury (household_id, numer, data_wystawienia, kwota_brutto, typ)
    VALUES (ha, 'TEST/N/0001', '2030-02-01', 1.00 * i, 'nota')
    ON CONFLICT (household_id, numer) DO UPDATE SET kwota_brutto = EXCLUDED.kwota_brutto;
  END LOOP;
  ASSERT (SELECT count(*) FROM energia.faktury WHERE household_id = ha) = 3, 'drugi import nie dodaje wierszy';
  ASSERT (SELECT kwota_brutto FROM energia.faktury WHERE household_id = ha AND typ = 'nota' AND numer IS NULL) = 20.00, 'upsert bez numeru aktualizuje';
  ASSERT (SELECT kwota_brutto FROM energia.faktury WHERE household_id = ha AND typ = 'korekta') = -2.00, 'upsert z okresem NULL aktualizuje';

  -- różne dokumenty bez numeru przechodzą (inny typ / data / okres)
  INSERT INTO energia.faktury (household_id, data_wystawienia, okres_od, okres_do, typ) VALUES
    (ha, '2030-02-01', '2030-01-01', '2030-01-31', 'prognoza'),
    (ha, '2030-02-02', '2030-01-01', '2030-01-31', 'nota'),
    (ha, '2030-02-01', '2030-01-01', NULL, 'nota');
  ASSERT (SELECT count(*) FROM energia.faktury WHERE household_id = ha AND numer IS NULL) = 5, 'różne dokumenty bez numeru';

  -- duplikat bez numeru odrzucany (także z NULL w okresie)
  BEGIN
    INSERT INTO energia.faktury (household_id, data_wystawienia, okres_od, okres_do, typ)
    VALUES (ha, '2030-02-01', '2030-01-01', '2030-01-31', 'nota');
    ASSERT false, 'duplikat bez numeru';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO energia.faktury (household_id, data_wystawienia, typ) VALUES (ha, '2030-03-01', 'korekta');
    ASSERT false, 'duplikat bez numeru z okresem NULL';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- dokument z numerem o tym samym kluczu — dozwolony (indeks tylko dla numer IS NULL)
  INSERT INTO energia.faktury (household_id, numer, data_wystawienia, okres_od, okres_do, typ)
  VALUES (ha, 'TEST/N/0002', '2030-02-01', '2030-01-01', '2030-01-31', 'nota');
END $$;
-- inne gospodarstwo może mieć ten sam klucz
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$ BEGIN
  INSERT INTO energia.faktury (household_id, data_wystawienia, okres_od, okres_do, typ)
  VALUES ('22222222-2222-2222-2222-222222222222', '2030-02-01', '2030-01-01', '2030-01-31', 'nota');
END $$;
RESET ROLE;

\echo 'OK: testy energia.odczyty_miesieczne przeszły'
