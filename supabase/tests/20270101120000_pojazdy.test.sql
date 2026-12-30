-- Testy schematu pojazdy (#288). Wartości wyłącznie syntetyczne.
-- Gospodarstwa i użytkownicy A/B z migration/tests/014_seed.sql.
-- Dane A i B zostają w bazie: rollback ma się udać także na niepustych tabelach.
\set ON_ERROR_STOP on

-- ── 1. Struktura: RLS, polityki, uprawnienia, klucze obce ───────────────────
DO $$
DECLARE t text;
BEGIN
  ASSERT has_schema_privilege('authenticated', 'pojazdy', 'USAGE'), 'authenticated: USAGE na pojazdy';
  ASSERT has_schema_privilege('service_role', 'pojazdy', 'USAGE'), 'service_role: USAGE na pojazdy';
  ASSERT NOT has_schema_privilege('anon', 'pojazdy', 'USAGE'), 'anon bez USAGE na pojazdy';

  FOREACH t IN ARRAY ARRAY['auta', 'tankowania'] LOOP
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = format('pojazdy.%I', t)::regclass), t || ': RLS włączone';
    ASSERT (SELECT count(*) = 4 AND bool_and(roles = '{authenticated}'::name[])
                   AND bool_and((coalesce(qual, '') || coalesce(with_check, '')) ~ 'SELECT auth\.uid\(\)')
              FROM pg_policies WHERE schemaname = 'pojazdy' AND tablename = t), t || ': 4 polityki dla authenticated z initplan';
    ASSERT (SELECT bool_and(has_table_privilege(r, format('pojazdy.%I', t), p))
              FROM unnest(ARRAY['authenticated', 'service_role']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p), t || ': CRUD';
    ASSERT NOT has_table_privilege('anon', format('pojazdy.%I', t), 'SELECT, INSERT, UPDATE, DELETE'), t || ': anon bez dostępu';
    ASSERT (SELECT confdeltype FROM pg_constraint
             WHERE conrelid = format('pojazdy.%I', t)::regclass AND contype = 'f'
               AND confrelid = 'public.households'::regclass) = 'c', t || ': household_id ON DELETE CASCADE';
  END LOOP;

  -- Klucz do auta bez CASCADE ('a' = NO ACTION), klucz do transakcji z SET NULL ('n').
  ASSERT (SELECT confdeltype FROM pg_constraint
           WHERE conrelid = 'pojazdy.tankowania'::regclass AND conname = 'tankowania_auto_fkey') = 'a',
    'tankowania_auto_fkey bez CASCADE';
  ASSERT (SELECT confdeltype FROM pg_constraint
           WHERE conrelid = 'pojazdy.tankowania'::regclass AND conname = 'tankowania_transakcja_fkey') = 'n',
    'tankowania_transakcja_fkey ON DELETE SET NULL';

  FOREACH t IN ARRAY ARRAY['v_tankowania', 'v_miesieczne'] LOOP
    ASSERT (SELECT reloptions @> ARRAY['security_invoker=true'] FROM pg_class WHERE oid = format('pojazdy.%I', t)::regclass), t || ': security_invoker';
    ASSERT has_table_privilege('authenticated', format('pojazdy.%I', t), 'SELECT'), t || ': authenticated czyta';
    ASSERT has_table_privilege('service_role', format('pojazdy.%I', t), 'SELECT'), t || ': service_role czyta';
    ASSERT NOT has_table_privilege('anon', format('pojazdy.%I', t), 'SELECT'), t || ': anon bez dostępu';
  END LOOP;
END $$;

-- ── 2. Dane syntetyczne A i B (jako zalogowane osoby) ───────────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null

INSERT INTO pojazdy.auta (id, household_id, nazwa, paliwo, aktywne_od, aktywne_do) VALUES
  ('c1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Kombi', 'benzyna', '2031-01-01', NULL),
  ('c1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Stare', 'benzyna', '2029-01-01', '2030-12-31');

INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz) VALUES
  -- styczeń: sam wydatek na paliwo, bez wpisanych tankowań (+ przychód w tej kategorii, który nie może wejść do kosztów)
  ('f1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2031-01-10', 'Wydatek',  180.00, 'Transport', 'Paliwo', 'A', 'Stacja bez wpisu tankowania'),
  ('f1000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', '2031-01-15', 'Przychód',  50.00, 'Transport', 'Paliwo', 'A', 'Zwrot — nie wydatek'),
  -- marzec: trzy wydatki spięte z odcinkiem (w tym rachunek ze stacji z myjnią pod inną podkategorią)
  ('f1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '2031-03-06', 'Wydatek',  130.00, 'Transport', 'Paliwo', 'A', NULL),
  ('f1000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', '2031-03-13', 'Wydatek',  100.00, 'Transport', 'Paliwo', 'A', NULL),
  ('f1000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '2031-03-21', 'Wydatek',  195.00, 'Transport', 'Serwis/naprawy', 'A', 'Paliwo 170 + myjnia 25'),
  -- kwiecień: spięty tylko pierwszy z dwóch odcinków
  ('f1000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', '2031-04-11', 'Wydatek',  132.00, 'Transport', 'Paliwo', 'A', NULL);

INSERT INTO pojazdy.tankowania
  (id, household_id, auto_id, data, litry, przebieg_km, do_pelna, pominieto_poprzednie, kwota_paragonu, transakcja_id)
VALUES
  -- luty: częściowe przed pierwszą kotwicą + pierwsza kotwica (bez spiętych wydatków)
  ('d1000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-02-02', 15.00, NULL,  false, false,  97.50, NULL),
  ('d1000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-02-15', 40.00, 10000, true,  false, 260.00, NULL),
  -- marzec: częściowe + pełne bez przebiegu + kotwica 11000 km (łącznie 60 l / 1000 km = 6.00 l/100 km)
  ('d1000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-03-05', 20.00, 10350, false, false, 130.00, 'f1000000-0000-0000-0000-000000000002'),
  ('d1000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-03-12', 15.00, NULL,  true,  false, NULL,   'f1000000-0000-0000-0000-000000000003'),
  ('d1000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-03-20', 25.00, 11000, true,  false, 170.00, 'f1000000-0000-0000-0000-000000000004'),
  -- kwiecień: dwa tankowania tego samego dnia wpisane w odwrotnej kolejności (11900 przed 11400)
  ('d1000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-04-10', 30.00, 11900, true,  false, 198.00, NULL),
  ('d1000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-04-10', 20.00, 11400, true,  false, 132.00, 'f1000000-0000-0000-0000-000000000005'),
  -- maj: pominięte tankowanie zaznaczone na częściowym wpisie + kotwica przerywająca + czysty kolejny odcinek
  ('d1000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-05-05', 12.00, NULL,  false, true,   78.00, NULL),
  ('d1000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-05-12', 35.00, 13000, true,  false, 227.50, NULL),
  ('d1000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-05-25', 32.50, 13500, true,  false, 211.25, NULL),
  -- drugie (starsze) auto: historia spalania nie miesza się z pierwszym
  ('d2000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000002', '2030-06-01', 35.00, 80000, true,  false, NULL,   NULL),
  ('d2000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000002', '2030-06-15', 40.00, 80500, true,  false, NULL,   NULL);

-- Gospodarstwo B: ta sama nazwa otwartego auta co w A („Kombi”) nie koliduje między gospodarstwami.
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
INSERT INTO pojazdy.auta (id, household_id, nazwa) VALUES
  ('c2000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Kombi');
INSERT INTO pojazdy.tankowania (id, household_id, auto_id, data, litry, przebieg_km, do_pelna) VALUES
  ('db000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'c2000000-0000-0000-0000-000000000001', '2031-03-01', 30.00, 50000, true),
  ('db000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'c2000000-0000-0000-0000-000000000001', '2031-03-15', 35.00, 50500, true);

-- ── 3. Asercje widoków v_tankowania i v_miesieczne (jako A) ─────────────────
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null
DO $$
DECLARE v text;
BEGIN
  -- v_tankowania dla auta 1
  SELECT string_agg(format('%s km=%s dyst=%s l_odc=%s n=%s przerw=%s spal=%s kompl=%s koszt=%s km_zl=%s',
           right(id::text, 1),
           coalesce(przebieg_km::text, '-'),
           coalesce(dystans_odcinka_km::text, '-'),
           coalesce(litry_odcinka::text, '-'),
           coalesce(tankowania_w_odcinku::text, '-'),
           CASE WHEN odcinek_przerwany IS NULL THEN '-' WHEN odcinek_przerwany THEN 'T' ELSE 'F' END,
           coalesce(spalanie_l_100km::text, '-'),
           CASE WHEN koszt_odcinka_kompletny IS NULL THEN '-' WHEN koszt_odcinka_kompletny THEN 'T' ELSE 'F' END,
           coalesce(koszt_odcinka::text, '-'),
           coalesce(koszt_km::text, '-')),
         E'\n' ORDER BY data, przebieg_km NULLS FIRST, id)
    INTO v
    FROM pojazdy.v_tankowania
   WHERE auto_id = 'c1000000-0000-0000-0000-000000000001';

  ASSERT v = concat_ws(E'\n',
    '0 km=- dyst=- l_odc=- n=- przerw=- spal=- kompl=- koszt=- km_zl=-',
    '1 km=10000 dyst=- l_odc=- n=- przerw=- spal=- kompl=- koszt=- km_zl=-',
    '2 km=10350 dyst=- l_odc=- n=- przerw=- spal=- kompl=- koszt=- km_zl=-',
    '3 km=- dyst=- l_odc=- n=- przerw=- spal=- kompl=- koszt=- km_zl=-',
    '4 km=11000 dyst=1000 l_odc=60.00 n=3 przerw=F spal=6.00 kompl=T koszt=400.00 km_zl=0.4000',
    '5 km=11400 dyst=400 l_odc=20.00 n=1 przerw=F spal=5.00 kompl=T koszt=132.00 km_zl=0.3300',
    '6 km=11900 dyst=500 l_odc=30.00 n=1 przerw=F spal=6.00 kompl=F koszt=- km_zl=-',
    '7 km=- dyst=- l_odc=- n=- przerw=- spal=- kompl=- koszt=- km_zl=-',
    '8 km=13000 dyst=- l_odc=- n=- przerw=T spal=- kompl=- koszt=- km_zl=-',
    '9 km=13500 dyst=500 l_odc=32.50 n=1 przerw=F spal=6.50 kompl=F koszt=- km_zl=-'),
    E'v_tankowania auto1:\n' || coalesce(v, '<NULL>');

  -- Drugie auto liczy swoje odcinki niezależnie od pierwszego.
  ASSERT (SELECT dystans_odcinka_km = 500 AND spalanie_l_100km = 8.00
            FROM pojazdy.v_tankowania WHERE id = 'd2000000-0000-0000-0000-000000000002'),
    'drugie auto ma własną historię spalania';

  -- v_miesieczne dla 2031
  SELECT string_agg(format('%s wyd=%s(%s,bez=%s) l=%s tank=%s(bez=%s) odc=%s/%s spal=%s km_zl=%s',
           to_char(miesiac, 'YYYY-MM'),
           koszt_wydatkow, liczba_wydatkow, wydatki_bez_tankowania,
           coalesce(litry::text, 'brak'),
           liczba_tankowan, tankowania_bez_wydatku,
           odcinki_z_kosztem, liczba_odcinkow,
           coalesce(spalanie_l_100km::text, 'brak'),
           coalesce(koszt_km::text, 'brak')),
         E'\n' ORDER BY miesiac)
    INTO v
    FROM pojazdy.v_miesieczne
   WHERE miesiac >= DATE '2031-01-01';

  ASSERT v = concat_ws(E'\n',
    -- styczeń: sam wydatek (przychód 50 pominięty), brak tankowań = brak litrów (nie 0)
    '2031-01 wyd=180.00(1,bez=1) l=brak tank=0(bez=0) odc=0/0 spal=brak km_zl=brak',
    -- luty: kwota_paragonu (97.50 + 260.00) NIE wchodzi do wydatków
    '2031-02 wyd=0.00(0,bez=0) l=55.00 tank=2(bez=2) odc=0/0 spal=brak km_zl=brak',
    -- marzec: wydatki pełne z budzet.transakcje (130+100+195=425), koszt km z paliwa (400/1000=0.4000)
    '2031-03 wyd=425.00(3,bez=0) l=60.00 tank=3(bez=0) odc=1/1 spal=6.00 km_zl=0.4000',
    -- kwiecień: spalanie ważone z obu odcinków (50 l / 900 km = 5.56), koszt km tylko z kompletnego (132 / 400 = 0.3300)
    '2031-04 wyd=132.00(1,bez=0) l=50.00 tank=2(bez=1) odc=1/2 spal=5.56 km_zl=0.3300',
    -- maj: przerwany odcinek pominięty, liczy się tylko czysty 13000→13500 (32.50 l / 500 km = 6.50)
    '2031-05 wyd=0.00(0,bez=0) l=79.50 tank=3(bez=3) odc=0/1 spal=6.50 km_zl=brak'),
    E'v_miesieczne 2031:\n' || coalesce(v, '<NULL>');
END $$;

-- ── 4. Przypadki mutacji: cofnięty przebieg, tego samego dnia z NULL, usunięcie wydatku ─
BEGIN;
-- Cofnięty przebieg (ostrzeżenie w UI, brak blokady DB): nie daje ujemnego spalania, otwiera nowy pomiar.
INSERT INTO pojazdy.tankowania (id, household_id, auto_id, data, litry, przebieg_km, do_pelna) VALUES
  ('d1000000-0000-0000-0000-000000000010', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-06-01', 30.00, 13400, true),
  ('d1000000-0000-0000-0000-000000000011', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-06-10', 35.00, 13900, true);
-- Dwa tankowania tego samego dnia, gdzie pierwsze nie ma przebiegu (rano częściowe NULL, wieczorem do pełna 14400).
INSERT INTO pojazdy.tankowania (id, household_id, auto_id, data, litry, przebieg_km, do_pelna, created_at) VALUES
  ('d1000000-0000-0000-0000-000000000012', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-06-20', 10.00, NULL,  false, '2031-06-20 08:00:00+02'),
  ('d1000000-0000-0000-0000-000000000013', '11111111-1111-1111-1111-111111111111', 'c1000000-0000-0000-0000-000000000001', '2031-06-20', 25.00, 14400, true,  '2031-06-20 20:00:00+02');
-- Usunięcie spiętego wydatku tylko rozpina transakcja_id (ON DELETE SET NULL), tankowanie zostaje.
DELETE FROM budzet.transakcje WHERE id = 'f1000000-0000-0000-0000-000000000005';
-- Spięcie z transakcją typu Przychód (lub zmiana typu wydatku na Przychód) nie udaje wydatku w widokach.
UPDATE pojazdy.tankowania
   SET transakcja_id = 'f1000000-0000-0000-0000-000000000009'
 WHERE id = 'd1000000-0000-0000-0000-000000000000';
DO $$ BEGIN
  ASSERT (SELECT spalanie_l_100km IS NULL AND dystans_odcinka_km IS NULL
            FROM pojazdy.v_tankowania WHERE id = 'd1000000-0000-0000-0000-000000000010'),
    'cofnięty przebieg nie daje ujemnego spalania';
  ASSERT (SELECT dystans_odcinka_km = 500 AND spalanie_l_100km = 7.00
            FROM pojazdy.v_tankowania WHERE id = 'd1000000-0000-0000-0000-000000000011'),
    'kotwica po cofniętym przebiegu otwiera nowy odcinek';
  ASSERT (SELECT dystans_odcinka_km = 500 AND litry_odcinka = 35.00 AND tankowania_w_odcinku = 2 AND spalanie_l_100km = 7.00
            FROM pojazdy.v_tankowania WHERE id = 'd1000000-0000-0000-0000-000000000013'),
    'tego samego dnia: poranne tankowanie bez przebiegu wchodzi przed wieczorną kotwicę';
  ASSERT (SELECT transakcja_id IS NULL AND litry = 20.00
            FROM pojazdy.tankowania WHERE id = 'd1000000-0000-0000-0000-000000000005'),
    'usunięcie wydatku zeruje transakcja_id bez kasowania tankowania';
  ASSERT (SELECT wydatek_kwota IS NULL AND wydatek_data IS NULL
            FROM pojazdy.v_tankowania WHERE id = 'd1000000-0000-0000-0000-000000000000'),
    'przychód spięty z tankowaniem nie udaje wydatku w v_tankowania';
  ASSERT (SELECT tankowania_bez_wydatku = 2 AND koszt_wydatkow = 0
            FROM pojazdy.v_miesieczne WHERE miesiac = '2031-02-01'),
    'przychód spięty z tankowaniem nie zmniejsza tankowania_bez_wydatku w v_miesieczne';
END $$;
ROLLBACK;

-- Bez WHERE polityki UPDATE i DELETE dotykają wyłącznie własnych wierszy A.
BEGIN;
DO $$
DECLARE t text; moje bigint; n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['tankowania', 'auta'] LOOP
    EXECUTE format('SELECT count(*) FROM pojazdy.%I', t) INTO moje;
    EXECUTE format('UPDATE pojazdy.%I SET created_at = ''2030-01-01''', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = moje AND moje > 0, t || ': UPDATE bez WHERE zmienia tylko własne';
    EXECUTE format('DELETE FROM pojazdy.%I', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = moje, t || ': DELETE bez WHERE usuwa tylko własne';
  END LOOP;
END $$;
ROLLBACK;

-- ── 5. Ograniczenia i izolacja gospodarstw ──────────────────────────────────
DO $$
DECLARE
  ha constant uuid := '11111111-1111-1111-1111-111111111111';
  hb constant uuid := '22222222-2222-2222-2222-222222222222';
  auto_a constant uuid := 'c1000000-0000-0000-0000-000000000001';
  auto_b constant uuid := 'c2000000-0000-0000-0000-000000000001';
  tr_a   constant uuid := 'f1000000-0000-0000-0000-000000000001';
  tr_a2  constant uuid := 'f1000000-0000-0000-0000-000000000002';
  tr_b   constant uuid := '00000000-0000-0000-0000-0000000000b1';
  t text;
  n bigint;
  r record;
  v_kod text;
BEGIN
  FOREACH t IN ARRAY ARRAY['auta', 'tankowania', 'v_tankowania', 'v_miesieczne'] LOOP
    EXECUTE format('SELECT count(*) FROM pojazdy.%I WHERE household_id <> $1', t) INTO n USING ha;
    ASSERT n = 0, t || ': A nie widzi B';
  END LOOP;
  FOREACH t IN ARRAY ARRAY['auta', 'tankowania'] LOOP
    EXECUTE format('UPDATE pojazdy.%I SET household_id = household_id WHERE household_id = $1', t) USING hb;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, t || ': A nie zmienia B';
    EXECUTE format('DELETE FROM pojazdy.%I WHERE household_id = $1', t) USING hb;
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, t || ': A nie usuwa B';
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('auto w cudzym gospodarstwie', '42501',
      format('INSERT INTO pojazdy.auta (household_id, nazwa) VALUES (%L, ''x'')', hb)),
    ('tankowanie w cudzym gospodarstwie', '42501',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry) VALUES (%L, %L, ''2031-07-01'', 10)', hb, auto_b)),
    ('przeniesienie auta do B', '42501',
      format('UPDATE pojazdy.auta SET household_id = %L', hb)),
    ('przeniesienie tankowania do B', '42501',
      format('UPDATE pojazdy.tankowania SET household_id = %L', hb)),
    ('własne tankowanie na cudzym aucie', '23503',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry) VALUES (%L, %L, ''2031-07-01'', 10)', ha, auto_b)),
    ('własne tankowanie z cudzą transakcją', '23503',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry, transakcja_id) VALUES (%L, %L, ''2031-07-01'', 10, %L)', ha, auto_a, tr_b)),
    ('jeden wydatek spięty z dwoma tankowaniami', '23505',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry, transakcja_id) VALUES (%L, %L, ''2031-07-01'', 10, %L)', ha, auto_a, tr_a2)),
    ('usunięcie auta z historią tankowań', '23503',
      format('DELETE FROM pojazdy.auta WHERE id = %L', auto_a)),
    ('duplikat nazwy aktywnego auta', '23505',
      format('INSERT INTO pojazdy.auta (household_id, nazwa) VALUES (%L, '' kombi '')', ha)),
    ('pusta nazwa auta', '23514',
      format('INSERT INTO pojazdy.auta (household_id, nazwa) VALUES (%L, ''   '')', ha)),
    ('nieznany rodzaj paliwa', '23514',
      format('INSERT INTO pojazdy.auta (household_id, nazwa, paliwo) VALUES (%L, ''Nowe'', ''wodor'')', ha)),
    ('aktywne_do przed aktywne_od', '23514',
      format('INSERT INTO pojazdy.auta (household_id, nazwa, aktywne_od, aktywne_do) VALUES (%L, ''Nowe'', ''2031-05-10'', ''2031-05-01'')', ha)),
    ('zerowe litry', '23514',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry) VALUES (%L, %L, ''2031-07-01'', 0)', ha, auto_a)),
    ('ujemne litry', '23514',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry) VALUES (%L, %L, ''2031-07-01'', -5)', ha, auto_a)),
    ('zerowy przebieg', '23514',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry, przebieg_km) VALUES (%L, %L, ''2031-07-01'', 10, 0)', ha, auto_a)),
    ('zerowa kwota paragonu', '23514',
      format('INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry, kwota_paragonu) VALUES (%L, %L, ''2031-07-01'', 10, 0)', ha, auto_a))
  ) x(opis, kod, polecenie) LOOP
    v_kod := 'brak błędu';
    BEGIN
      EXECUTE r.polecenie;
    EXCEPTION WHEN OTHERS THEN v_kod := SQLSTATE;
    END;
    ASSERT v_kod = r.kod, format('%s: oczekiwany %s, jest %s', r.opis, r.kod, v_kod);
  END LOOP;

  -- Nazwa zamkniętego auta („Stare”) jest wolna, a auto bez tankowań można usunąć.
  INSERT INTO pojazdy.auta (household_id, nazwa) VALUES (ha, 'Stare');
  DELETE FROM pojazdy.auta WHERE household_id = ha AND nazwa = 'Stare' AND aktywne_do IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'auto bez tankowań o odzyskanej nazwie da się dodać i usunąć';

  -- Ponowiony zapis z tym samym id (idempotencja formularza) nadpisuje bez duplikatu.
  FOR n IN 1..2 LOOP
    INSERT INTO pojazdy.tankowania (id, household_id, auto_id, data, litry, transakcja_id)
    VALUES ('d1000000-0000-0000-0000-000000000099', ha, auto_a, '2031-01-10', 28.00, tr_a)
    ON CONFLICT (id) DO UPDATE SET litry = EXCLUDED.litry;
  END LOOP;
  DELETE FROM pojazdy.tankowania WHERE id = 'd1000000-0000-0000-0000-000000000099';
END $$;

-- Gospodarstwo B widzi tylko swoje spalanie (35 l / 500 km = 7.00).
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$ BEGIN
  ASSERT (SELECT count(*) = 1 AND max(spalanie_l_100km) = 7.00 AND max(litry) = 65.00
            FROM pojazdy.v_miesieczne), 'B: widzi tylko własny miesiąc i spalanie';
END $$;

-- Bez auth.uid() żaden widok ani tabela nie zwraca wierszy.
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pojazdy.auta)
     AND NOT EXISTS (SELECT 1 FROM pojazdy.tankowania)
     AND NOT EXISTS (SELECT 1 FROM pojazdy.v_tankowania)
     AND NOT EXISTS (SELECT 1 FROM pojazdy.v_miesieczne), 'bez auth.uid() → brak wierszy';
END $$;
RESET ROLE;

-- Bez RLS (service_role) widoki również nie mieszają gospodarstw.
DO $$ BEGIN
  ASSERT (SELECT spalanie_l_100km = 7.00 AND litry = 65.00 AND koszt_wydatkow = 0
            FROM pojazdy.v_miesieczne
           WHERE household_id = '22222222-2222-2222-2222-222222222222' AND miesiac = '2031-03-01'),
    'B bez RLS';
  ASSERT (SELECT spalanie_l_100km = 6.00 AND litry = 60.00 AND koszt_wydatkow = 425.00 AND koszt_km = 0.4000
            FROM pojazdy.v_miesieczne
           WHERE household_id = '11111111-1111-1111-1111-111111111111' AND miesiac = '2031-03-01'),
    'A bez RLS';
END $$;

-- Usunięcie gospodarstwa kasuje auta i tankowania kaskadowo, mimo blokady FK tankowania → auta.
DO $$
DECLARE hc constant uuid := '33333333-3333-3333-3333-333333333333'; v_auto uuid;
BEGIN
  INSERT INTO public.households (id, name) VALUES (hc, 'C');
  INSERT INTO pojazdy.auta (household_id, nazwa) VALUES (hc, 'Test') RETURNING id INTO v_auto;
  INSERT INTO pojazdy.tankowania (household_id, auto_id, data, litry) VALUES (hc, v_auto, '2031-01-01', 20.00);
  DELETE FROM public.households WHERE id = hc;
  ASSERT NOT EXISTS (SELECT 1 FROM pojazdy.auta WHERE household_id = hc)
     AND NOT EXISTS (SELECT 1 FROM pojazdy.tankowania WHERE household_id = hc), 'ON DELETE CASCADE z households';
END $$;

\echo 'OK: testy schematu pojazdy przeszły'
