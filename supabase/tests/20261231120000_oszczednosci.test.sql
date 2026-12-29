-- Testy oszczędności (#291). Wartości wyłącznie syntetyczne.
-- Gospodarstwa i użytkownicy A/B z migration/tests/014_seed.sql.
-- Dane A i B zostają w bazie: rollback ma się udać także na niepustych tabelach.
\set ON_ERROR_STOP on

-- ── struktura: RLS, polityki, uprawnienia ───────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['konta_oszczednosci', 'salda_oszczednosci'] LOOP
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = format('budzet.%I', t)::regclass), t || ': RLS włączone';
    ASSERT (SELECT count(*) = 4 AND bool_and(roles = '{authenticated}'::name[])
                   AND bool_and((coalesce(qual, '') || coalesce(with_check, '')) ~ 'SELECT auth\.uid\(\)')
              FROM pg_policies WHERE schemaname = 'budzet' AND tablename = t), t || ': 4 polityki dla authenticated';
    ASSERT (SELECT bool_and(has_table_privilege(r, format('budzet.%I', t), p))
              FROM unnest(ARRAY['authenticated', 'service_role']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p), t || ': CRUD';
    ASSERT NOT has_table_privilege('anon', format('budzet.%I', t), 'SELECT, INSERT, UPDATE, DELETE'), t || ': anon bez dostępu';
  END LOOP;
  FOREACH t IN ARRAY ARRAY['v_oszczednosci_konta', 'v_oszczednosci_miesieczne'] LOOP
    ASSERT (SELECT reloptions @> ARRAY['security_invoker=true'] FROM pg_class WHERE oid = format('budzet.%I', t)::regclass), t || ': security_invoker';
    ASSERT has_table_privilege('authenticated', format('budzet.%I', t), 'SELECT'), t || ': authenticated czyta';
    ASSERT has_table_privilege('service_role', format('budzet.%I', t), 'SELECT'), t || ': service_role czyta';
    ASSERT NOT has_table_privilege('anon', format('budzet.%I', t), 'SELECT'), t || ': anon bez dostępu';
  END LOOP;
END $$;

-- ── dane A (jako zalogowana osoba) i B ──────────────────────────────────────
--            01     02      03     04     05     06      07
-- a1 konto   1000   1100    –      1300   1000   1050    1060
-- a2 lokata  500    500     500    zamknięta od 04
-- a3 konto                                300    310     310
-- a4 puste konto, bez sald
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
INSERT INTO budzet.konta_oszczednosci (id, household_id, nazwa, rodzaj, zamkniete_od) VALUES
  ('a1000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111', 'Konto 1', 'konto', NULL),
  ('a2000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111', 'Lokata', 'lokata', '2020-04-01'),
  ('a3000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111', 'Konto 2', 'konto', NULL),
  ('a4000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111', 'Puste', 'inne', NULL);
INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo)
SELECT '11111111-1111-1111-1111-111111111111', (k || '000000-0000-0000-0000-000000000000')::uuid, m::date, s
  FROM (VALUES ('a1','2020-01-01',1000), ('a1','2020-02-01',1100), ('a1','2020-04-01',1300), ('a1','2020-05-01',1000),
               ('a1','2020-06-01',1050), ('a1','2020-07-01',1060),
               ('a2','2020-01-01',500), ('a2','2020-02-01',500), ('a2','2020-03-01',500),
               ('a3','2020-05-01',300), ('a3','2020-06-01',310), ('a3','2020-07-01',310)) x(k, m, s);
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
-- B: jedyne konto, zamknięte po dwóch miesiącach bez wpisu.
INSERT INTO budzet.konta_oszczednosci (id, household_id, nazwa, zamkniete_od)
  VALUES ('b1000000-0000-0000-0000-000000000000', '22222222-2222-2222-2222-222222222222', 'Konto 1', '2020-04-01');
-- Ta sama nazwa co otwarte konto A: gospodarstwa sobie nie przeszkadzają.
INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES ('22222222-2222-2222-2222-222222222222', 'Konto 1');
INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo)
  VALUES ('22222222-2222-2222-2222-222222222222', 'b1000000-0000-0000-0000-000000000000', '2020-01-01', 70);

-- ── widok miesięczny ────────────────────────────────────────────────────────
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(format('%s stan=%s przyrost=%s dodane=%s zamkniete=%s wpisy=%s/%s komplet=%s pewny=%s od=%s',
           to_char(miesiac, 'MM'), stan::int, coalesce((przyrost::int)::text, 'brak'), dodane::int, zamkniete::int,
           konta_z_wpisem, konta, komplet, przyrost_pewny, to_char(najstarsze_saldo, 'MM')), E'\n' ORDER BY miesiac)
    INTO v FROM budzet.v_oszczednosci_miesieczne;
  ASSERT v = concat_ws(E'\n',
    '01 stan=1500 przyrost=brak dodane=1500 zamkniete=0 wpisy=2/2 komplet=t pewny=f od=01',
    '02 stan=1600 przyrost=100 dodane=0 zamkniete=0 wpisy=2/2 komplet=t pewny=t od=02',
    -- brak wpisu to ostatnie znane saldo, nie zero
    '03 stan=1600 przyrost=0 dodane=0 zamkniete=0 wpisy=1/2 komplet=f pewny=f od=02',
    -- zamknięta lokata osobno, a nie jako strata; przyrost za dwa miesiące, więc niepewny
    '04 stan=1300 przyrost=200 dodane=0 zamkniete=500 wpisy=1/1 komplet=t pewny=f od=04',
    -- przelew 300 na nowe konto: widać obie strony
    '05 stan=1300 przyrost=-300 dodane=300 zamkniete=0 wpisy=2/2 komplet=t pewny=t od=05',
    '06 stan=1360 przyrost=60 dodane=0 zamkniete=0 wpisy=2/2 komplet=t pewny=t od=06',
    '07 stan=1370 przyrost=10 dodane=0 zamkniete=0 wpisy=2/2 komplet=t pewny=t od=07'), E'widok miesięczny A:\n' || v;
  ASSERT (SELECT bool_and(r = przyrost + dodane - zamkniete) FROM (
            SELECT *, stan - lag(stan) OVER (ORDER BY miesiac) AS r FROM budzet.v_oszczednosci_miesieczne) x WHERE przyrost IS NOT NULL),
    'zmiana stanu = przyrost + dodane − zamknięte';
  ASSERT (SELECT saldo = 1100 AND saldo_z_miesiaca = '2020-02-01' AND NOT wpisane FROM budzet.v_oszczednosci_konta
           WHERE konto_id = 'a1000000-0000-0000-0000-000000000000' AND miesiac = '2020-03-01'), 'ostatnie znane saldo z datą';
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.v_oszczednosci_konta WHERE konto_id = 'a4000000-0000-0000-0000-000000000000'), 'konto bez sald nie udaje zera';
END $$;

-- Prawdziwe zero to wpis; saldo wpisane po zamknięciu się nie liczy; zamknięcie
-- zaplanowane na przyszłość nie dopisuje miesięcy ani nie zabiera salda.
BEGIN;
UPDATE budzet.salda_oszczednosci SET saldo = 0 WHERE konto_id = 'a3000000-0000-0000-0000-000000000000' AND miesiac = '2020-07-01';
INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo)
  VALUES ('11111111-1111-1111-1111-111111111111', 'a2000000-0000-0000-0000-000000000000', '2020-09-01', 999);
UPDATE budzet.konta_oszczednosci SET zamkniete_od = (date_trunc('month', now()) + interval '3 months')::date
 WHERE id = 'a1000000-0000-0000-0000-000000000000';
DO $$ BEGIN
  ASSERT (SELECT stan = 1060 AND przyrost = -300 AND komplet AND miesiac = '2020-07-01'
            FROM budzet.v_oszczednosci_miesieczne ORDER BY miesiac DESC LIMIT 1), 'zero, saldo po zamknięciu, przyszłe zamknięcie';
  ASSERT (SELECT max(miesiac) = '2020-07-01' FROM budzet.v_oszczednosci_konta), 'widok kont: przyszłe zamknięcie nie dopisuje miesięcy';
  ASSERT (SELECT max(miesiac) = '2020-03-01' FROM budzet.v_oszczednosci_konta WHERE konto_id = 'a2000000-0000-0000-0000-000000000000'),
    'widok kont: nic od miesiąca zamknięcia';
  UPDATE budzet.salda_oszczednosci SET saldo = 0.25 WHERE konto_id = 'a3000000-0000-0000-0000-000000000000' AND miesiac = '2020-07-01';
  ASSERT (SELECT stan = 1060.25 FROM budzet.v_oszczednosci_miesieczne WHERE miesiac = '2020-07-01'), 'grosze zostają';
END $$;
ROLLBACK;

-- Bez WHERE polityka SELECT nie pomaga, więc liczą się same polityki UPDATE i DELETE.
BEGIN;
DO $$
DECLARE t text; moje bigint; n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['salda_oszczednosci', 'konta_oszczednosci'] LOOP
    EXECUTE format('SELECT count(*) FROM budzet.%I', t) INTO moje;
    EXECUTE format('UPDATE budzet.%I SET created_at = ''2020-01-01''', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = moje AND moje > 0, t || ': UPDATE bez WHERE zmienia tylko własne';
    EXECUTE format('DELETE FROM budzet.%I', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = moje, t || ': DELETE bez WHERE usuwa tylko własne';
  END LOOP;
END $$;
ROLLBACK;

-- ── ograniczenia i izolacja ─────────────────────────────────────────────────
DO $$
DECLARE
  ha constant uuid := '11111111-1111-1111-1111-111111111111';
  hb constant uuid := '22222222-2222-2222-2222-222222222222';
  a1 constant uuid := 'a1000000-0000-0000-0000-000000000000';
  b1 constant uuid := 'b1000000-0000-0000-0000-000000000000';
  t  text;
  n  bigint;
  r  record;
  v_kod text;
BEGIN
  FOREACH t IN ARRAY ARRAY['konta_oszczednosci', 'salda_oszczednosci', 'v_oszczednosci_konta', 'v_oszczednosci_miesieczne'] LOOP
    EXECUTE format('SELECT count(*) FROM budzet.%I WHERE household_id <> $1', t) INTO n USING ha;
    ASSERT n = 0, t || ': A nie widzi B';
  END LOOP;
  FOREACH t IN ARRAY ARRAY['konta_oszczednosci', 'salda_oszczednosci'] LOOP
    EXECUTE format('UPDATE budzet.%I SET household_id = household_id WHERE household_id = $1', t) USING hb;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, t || ': A nie zmienia B';
    EXECUTE format('DELETE FROM budzet.%I WHERE household_id = $1', t) USING hb;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, t || ': A nie usuwa B';
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('konto w cudzym gospodarstwie', '42501', format('INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES (%L, ''x'')', hb)),
    ('saldo w cudzym gospodarstwie', '42501', format('INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (%L, %L, ''2020-08-01'', 1)', hb, b1)),
    -- bez WHERE, bo inaczej chroni też polityka SELECT i test nie sprawdza WITH CHECK
    ('przeniesienie konta do B', '42501', format('UPDATE budzet.konta_oszczednosci SET household_id = %L', hb)),
    ('przeniesienie salda do B', '42501', format('UPDATE budzet.salda_oszczednosci SET household_id = %L', hb)),
    ('własne saldo na cudzym koncie', '23503', format('INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (%L, %L, ''2020-08-01'', 1)', ha, b1)),
    ('drugie saldo w miesiącu', '23505', format('INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (%L, %L, ''2020-07-01'', 1)', ha, a1)),
    ('miesiąc nie od 1. dnia', '23514', format('INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (%L, %L, ''2020-08-15'', 1)', ha, a1)),
    ('ujemne saldo', '23514', format('INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (%L, %L, ''2020-08-01'', -1)', ha, a1)),
    ('saldo bez kwoty', '23502', format('INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac) VALUES (%L, %L, ''2020-08-01'')', ha, a1)),
    ('nieznany rodzaj', '23514', format('INSERT INTO budzet.konta_oszczednosci (household_id, nazwa, rodzaj) VALUES (%L, ''x'', ''karta'')', ha)),
    ('nieznane opakowanie', '23514', format('INSERT INTO budzet.konta_oszczednosci (household_id, nazwa, opakowanie) VALUES (%L, ''x'', ''ofe'')', ha)),
    ('pusta nazwa', '23514', format('INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES (%L, ''  '')', ha)),
    ('zamknięcie nie od 1. dnia', '23514', format('UPDATE budzet.konta_oszczednosci SET zamkniete_od = ''2020-08-15'' WHERE id = %L', a1)),
    ('ta sama nazwa otwartego konta', '23505', format('INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES (%L, '' konto 1 '')', ha)),
    ('usunięcie konta z historią', '23503', format('DELETE FROM budzet.konta_oszczednosci WHERE id = %L', a1))
  ) x(opis, kod, polecenie) LOOP
    v_kod := 'brak błędu';
    BEGIN
      EXECUTE r.polecenie;
    EXCEPTION WHEN OTHERS THEN v_kod := SQLSTATE;
    END;
    ASSERT v_kod = r.kod, format('%s: oczekiwany %s, jest %s', r.opis, r.kod, v_kod);
  END LOOP;

  -- Każdy rodzaj z każdym opakowaniem i bez niego.
  INSERT INTO budzet.konta_oszczednosci (household_id, nazwa, rodzaj, opakowanie)
  SELECT ha, concat('kombinacja ', x, ' ', o), x, o
    FROM unnest(ARRAY['konto', 'lokata', 'obligacje', 'akcje', 'etf', 'fundusz', 'zloto', 'srebro', 'mieszane', 'inne']) x,
         unnest(ARRAY[NULL, 'ike', 'ikze', 'ppe', 'ppk']) o;
  DELETE FROM budzet.konta_oszczednosci WHERE nazwa LIKE 'kombinacja %';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 50, 'rodzaj i opakowanie są niezależne';

  -- Nazwa zamkniętego konta jest wolna, a konto bez sald można usunąć.
  INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES (ha, 'Lokata');
  DELETE FROM budzet.konta_oszczednosci WHERE household_id = ha AND nazwa = 'Lokata' AND zamkniete_od IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'konto bez sald da się usunąć';
  -- Zapis formularza „Salda za miesiąc”: ponowiony nadpisuje.
  FOR n IN 1..2 LOOP
    INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (ha, a1, '2020-07-01', 1060)
    ON CONFLICT (konto_id, miesiac) DO UPDATE SET saldo = EXCLUDED.saldo;
  END LOOP;
END $$;

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$ BEGIN
  ASSERT (SELECT array_agg(stan::int ORDER BY miesiac) = ARRAY[70, 70, 70, 0]
                 AND array_agg(zamkniete::int ORDER BY miesiac) = ARRAY[0, 0, 0, 70]
                 AND array_agg(przyrost::int ORDER BY miesiac) = ARRAY[NULL, 0, 0, 0]
            FROM budzet.v_oszczednosci_miesieczne), 'B: jedyne konto zamknięte, stan 0 bez straty';
END $$;
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.salda_oszczednosci) AND NOT EXISTS (SELECT 1 FROM budzet.konta_oszczednosci)
     AND NOT EXISTS (SELECT 1 FROM budzet.v_oszczednosci_miesieczne), 'bez auth.uid() → brak wierszy';
END $$;
RESET ROLE;

-- Bez RLS (service_role) gospodarstwa też się nie mieszają.
DO $$ BEGIN
  ASSERT (SELECT array_agg(stan::int ORDER BY miesiac) = ARRAY[70, 70, 70, 0] AND array_agg(przyrost::int ORDER BY miesiac) = ARRAY[NULL, 0, 0, 0]
            FROM budzet.v_oszczednosci_miesieczne WHERE household_id = '22222222-2222-2222-2222-222222222222'), 'B bez RLS';
  ASSERT (SELECT array_agg(stan::int ORDER BY miesiac) = ARRAY[1500, 1600, 1600, 1300, 1300, 1360, 1370]
                 AND array_agg(przyrost::int ORDER BY miesiac) = ARRAY[NULL, 100, 0, 200, -300, 60, 10]
            FROM budzet.v_oszczednosci_miesieczne WHERE household_id = '11111111-1111-1111-1111-111111111111'), 'A bez RLS';
END $$;

-- Usunięcie gospodarstwa zabiera konta razem z saldami, mimo blokady wyżej.
DO $$
DECLARE hc constant uuid := '33333333-3333-3333-3333-333333333333'; k uuid;
BEGIN
  INSERT INTO public.households (id, name) VALUES (hc, 'C');
  INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES (hc, 'x') RETURNING id INTO k;
  INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo) VALUES (hc, k, '2020-01-01', 1);
  DELETE FROM public.households WHERE id = hc;
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.konta_oszczednosci WHERE household_id = hc), 'CASCADE';
END $$;

\echo 'OK: testy oszczędności przeszły'
