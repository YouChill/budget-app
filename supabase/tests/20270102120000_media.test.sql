-- Testy schematu media i zapisu faktury z wydatkiem (#300). Wartości wyłącznie syntetyczne.
-- Gospodarstwa i użytkownicy A/B z migration/tests/014_seed.sql. Dane zostają w bazie:
-- rollback ma się udać także na niepustych tabelach.
\set ON_ERROR_STOP on

-- ── 1. Struktura i uprawnienia ───────────────────────────────────────────────
DO $$
DECLARE t text; f record;
BEGIN
  ASSERT has_schema_privilege('authenticated', 'media', 'USAGE') AND has_schema_privilege('service_role', 'media', 'USAGE'), 'USAGE na media';
  ASSERT NOT has_schema_privilege('anon', 'media', 'USAGE'), 'anon bez USAGE';
  FOREACH t IN ARRAY ARRAY['faktury', 'odczyty'] LOOP
    ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = format('media.%I', t)::regclass), t || ': RLS';
    ASSERT (SELECT count(*) = 4 AND bool_and(roles = '{authenticated}'::name[])
                   AND bool_and((coalesce(qual, '') || coalesce(with_check, '')) ~ 'SELECT auth\.uid\(\)')
              FROM pg_policies WHERE schemaname = 'media' AND tablename = t), t || ': 4 polityki';
    ASSERT (SELECT bool_and(has_table_privilege('authenticated', format('media.%I', t), p))
              FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p), t || ': CRUD';
    ASSERT NOT has_table_privilege('anon', format('media.%I', t), 'SELECT, INSERT, UPDATE, DELETE'), t || ': anon';
  END LOOP;
  ASSERT (SELECT reloptions @> ARRAY['security_invoker=true'] FROM pg_class WHERE oid = 'media.v_koszty_miesieczne'::regclass), 'security_invoker';
  FOR f IN SELECT p.oid::regprocedure AS nazwa, p.oid, p.prosecdef FROM pg_proc p
            WHERE p.pronamespace = 'media'::regnamespace OR p.proname IN ('import_wydatek_czekajacy', 'import_potwierdz_wydatek', 'kategorie_straznik') LOOP
    ASSERT NOT f.prosecdef, f.nazwa || ': nie SECURITY DEFINER';
    ASSERT NOT has_function_privilege('anon', f.oid, 'EXECUTE'), f.nazwa || ': anon bez EXECUTE';
  END LOOP;
  -- Granty podmienionych funkcji importu zostały.
  ASSERT has_function_privilege('authenticated', 'budzet.kolejka_zatwierdz(jsonb)', 'EXECUTE')
     AND has_function_privilege('authenticated', 'budzet.importuj_transakcje(jsonb)', 'EXECUTE')
     AND NOT has_function_privilege('anon', 'budzet.importuj_transakcje(jsonb)', 'EXECUTE'), 'granty importu';
END $$;

-- Pomocnicze funkcje testu (znikają z sesją).
CREATE FUNCTION pg_temp.blad(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN 'brak błędu'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $$;
-- faktura numer n (id, wydatek), z nadpisaniami pól i wydatku
CREATE FUNCTION pg_temp.f(n int, p jsonb DEFAULT '{}', w jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', 'fa000000-0000-0000-0000-' || lpad(n::text, 12, '0'), 'rodzaj', 'gaz', 'numer', 'TEST/GAZ/' || lpad(n::text, 3, '0'),
           'okres_od', '2032-01-01', 'okres_do', '2032-01-31', 'zuzycie_m3', 100) || p
    || jsonb_build_object('wydatek', CASE WHEN w IS NULL THEN NULL ELSE jsonb_build_object('tryb', 'nowy', 'id', 'ea000000-0000-0000-0000-' || lpad(n::text, 12, '0'),
         'kwota_pelna', 200 + n, 'osoba', 'A', 'termin', '2032-02-20', 'data_wystawienia', '2032-02-05', 'kontrahent', 'Gazownia') || w END) $$;
CREATE FUNCTION pg_temp.fid(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('fa000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.wid(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('ea000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
-- wiersz wyciągu w kolejce → id dowodu
CREATE FUNCTION pg_temp.bank(p_klucz text, p_data date, p_kwota numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid; BEGIN
  PERFORM budzet.kolejka_dodaj(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object(
    'zrodlo', 'millennium', 'zrodlo_id', p_klucz, 'data', p_data, 'kwota_pelna', -p_kwota, 'opis', p_klucz, 'osoba', 'A'))));
  SELECT id INTO v FROM budzet.transakcje_dowody WHERE zrodlo_id = p_klucz AND household_id = '11111111-1111-1111-1111-111111111111';
  RETURN v; END $$;
-- to, co wysyła aplikacja, która nie wie o czekających wydatkach: nowa transakcja + zobowiązanie
CREATE FUNCTION pg_temp.zatwierdz(p_dowod uuid, p_data date, p_kwota numeric, p_zob uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT budzet.kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object('dowod_id', p_dowod, 'zobowiazanie_id', p_zob,
    'transakcja', jsonb_build_object('data', p_data, 'typ', 'Wydatek', 'kwota', p_kwota, 'kategoria', 'Inne', 'osoba', 'A'))))) $$;
CREATE FUNCTION pg_temp.ile() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM budzet.transakcje WHERE data BETWEEN '2032-01-01' AND '2033-12-31' $$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', false) \g /dev/null

-- ── 1a. Dosiew stałych podkategorii ─────────────────────────────────────────
-- (przygotowanie w 20270102120000_media.przed.sql)
DO $$ BEGIN
  ASSERT (SELECT array_agg(podkategoria ORDER BY podkategoria COLLATE "C") = '{Gaz,Woda,Ścieki}' FROM budzet.kategorie
           WHERE kategoria = 'Mieszkanie' AND podkategoria IN ('Gaz', 'Woda', 'Ścieki')), 'każda raz, bez duplikatu tej, która była';
END $$;

-- ── 2. Nowa faktura: komplet w jednym zapisie, ponowienie bez duplikatu ──────
DO $$
DECLARE w jsonb; t budzet.transakcje; z budzet.zobowiazania;
BEGIN
  FOR i IN 1..2 LOOP
    w := media.zapisz_fakture(pg_temp.f(1, '{}', '{"udzial": "1/2", "kwota_pelna": 265.47}'));
  END LOOP;
  ASSERT pg_temp.ile() = 1 AND (SELECT count(*) FROM media.faktury) = 1, 'ponowienie nie dubluje';
  SELECT * INTO t FROM budzet.transakcje WHERE id = pg_temp.wid(1);
  ASSERT (t.data, t.typ, t.kwota, t.kwota_pelna, t.udzial, t.kategoria, t.podkategoria, t.osoba)
       = ('2032-02-20'::date, 'Wydatek', 132.74, 265.47, '1/2', 'Mieszkanie', 'Gaz', 'A'), 'wydatek: termin, udział, podkategoria';
  ASSERT t.komentarz = 'Faktura TEST/GAZ/001, gaz [udział 1/2 z 265,47 zł]', t.komentarz;
  SELECT * INTO z FROM budzet.zobowiazania WHERE id = (w ->> 'zobowiazanie_id')::uuid;
  ASSERT (z.kontrahent, z.dokument, z.kwota_pelna, z.status, z.czeka_na_bank, z.transakcja_id)
       = ('gazownia', 'TEST/GAZ/001', 265.47, 'otwarte', true, t.id), 'zobowiązanie czeka na bank';
  ASSERT (w ->> 'czeka_na_bank')::boolean;

  -- Ponowienie z poprawkami: ten sam wydatek i zobowiązanie, nowy numer i kwota.
  PERFORM media.zapisz_fakture(pg_temp.f(1, '{"numer": "TEST/GAZ/01A"}', '{"kwota_pelna": 300}'));
  ASSERT pg_temp.ile() = 1, 'poprawka nie dubluje wydatku';
  ASSERT (SELECT (kwota, kwota_pelna IS NULL, udzial IS NULL) = (300, true, true) FROM budzet.transakcje WHERE id = pg_temp.wid(1)), 'poprawiona kwota';
  ASSERT (SELECT count(*) = 1 AND min(dokument) = 'TEST/GAZ/01A' FROM budzet.zobowiazania WHERE kontrahent = 'gazownia'), 'jedno zobowiązanie, nowy numer';
  PERFORM media.zapisz_fakture(pg_temp.f(1));
END $$;

-- ── 3. Wszystko albo nic i ograniczenia ──────────────────────────────────────
DO $$
DECLARE przed bigint := pg_temp.ile();
BEGIN
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{}', '{"osoba": ""}'))$q$) = 'MD001', 'brak osoby';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{}', '{"kwota_pelna": 0}'))$q$) = 'MD001', 'zero zł';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{}', '{"termin": null}'))$q$) = 'MD001', 'brak terminu';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{}', '{"udzial": "3/2"}'))$q$) = 'MD001', 'udział ponad 1';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{"okres_do": "2031-12-01"}'))$q$) = '23514', 'odwrócony okres';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{"rodzaj": "woda", "zuzycie_kwh": 5}'))$q$) = '23514', 'kWh tylko dla gazu';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2, '{"numer": " test/gaz/001 "}'))$q$) = '23505', 'ten sam numer drugi raz';
  ASSERT pg_temp.ile() = przed AND NOT EXISTS (SELECT 1 FROM media.faktury WHERE id = pg_temp.fid(2))
     AND NOT EXISTS (SELECT 1 FROM budzet.zobowiazania WHERE dokument = 'TEST/GAZ/002'), 'błąd nie zostawia nic';
  -- Ten sam dokument, który ma już wydatek z innej drogi (radar + bank).
  INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument, status, transakcja_id, gmail_thread)
  VALUES ('11111111-1111-1111-1111-111111111111', 'gazownia', 'TEST/GAZ/002', 'oplacone', '00000000-0000-0000-0000-0000000000a3', 'x');
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(2))$q$) = 'MD002', 'dokument ma już wydatek';
  DELETE FROM budzet.zobowiazania WHERE dokument = 'TEST/GAZ/002';
  ASSERT pg_temp.ile() = przed;
END $$;

-- ── 4. Faktura → wyciąg: dołącza się, także ze starej aplikacji ──────────────
DO $$
DECLARE d uuid; z uuid; w jsonb; przed bigint := pg_temp.ile();
BEGIN
  d := pg_temp.bank('wyciag-1', '2032-03-02', 201);
  z := (SELECT zobowiazanie_id FROM media.faktury WHERE id = pg_temp.fid(1));
  w := pg_temp.zatwierdz(d, '2032-03-02', 201, z);
  ASSERT (w ->> 'dolaczone')::int = 1 AND (w ->> 'zatwierdzone')::int = 0 AND (w ->> 'polaczone')::int = 1, w::text;
  ASSERT pg_temp.ile() = przed, 'bez drugiego wydatku';
  ASSERT (SELECT (data, kwota, podkategoria) = ('2032-03-02'::date, 201, 'Gaz') FROM budzet.transakcje WHERE id = pg_temp.wid(1)), 'data z banku, reszta bez zmian';
  ASSERT (SELECT status = 'oplacone' AND NOT czeka_na_bank FROM budzet.zobowiazania WHERE id = z), 'zobowiązanie zamknięte';
  w := pg_temp.zatwierdz(d, '2032-03-02', 201, z);
  ASSERT (w ->> 'pominiete')::int = 1 AND pg_temp.ile() = przed, 'ponowienie pomija';

  -- Po potwierdzeniu: udział wolno zmienić, kwoty, daty ani usunięcia już nie.
  PERFORM media.zapisz_fakture(pg_temp.f(1, '{}', '{"udzial": "1/3"}'));
  ASSERT (SELECT (data, kwota) = ('2032-03-02'::date, 67) FROM budzet.transakcje WHERE id = pg_temp.wid(1)), 'udział po potwierdzeniu';
  ASSERT (SELECT NOT czeka_na_bank AND status = 'oplacone' FROM budzet.zobowiazania WHERE id = z), 'poprawka nie każe znów czekać na bank';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(1, '{}', '{"kwota_pelna": 999}'))$q$) = 'MD003', 'kwota po potwierdzeniu';
  ASSERT pg_temp.blad($q$SELECT media.usun_fakture(pg_temp.fid(1), true)$q$) = 'MD003', 'wydatku z banku nie usuwa';
  ASSERT EXISTS (SELECT 1 FROM media.faktury WHERE id = pg_temp.fid(1)), 'i nie zostawia połowy';
END $$;

-- importuj_transakcje (API, skrypt): to samo; dowód z maila niczego nie potwierdza.
DO $$
DECLARE z uuid; w jsonb; przed bigint; poz jsonb;
BEGIN
  z := (media.zapisz_fakture(pg_temp.f(3)) ->> 'zobowiazanie_id')::uuid;
  przed := pg_temp.ile();
  poz := jsonb_build_object('zobowiazanie_id', z, 'transakcja', '{"data": "2032-02-25", "typ": "Wydatek", "kwota": 203, "kategoria": "Inne", "osoba": "A"}'::jsonb);
  w := budzet.importuj_transakcje(jsonb_build_object('pozycje', jsonb_build_array(poz
    || '{"dowod": {"zrodlo": "gmail", "zrodlo_id": "mail-3", "data": "2032-02-10", "kwota_pelna": -203}}')));
  ASSERT (w ->> 'dolaczone')::int = 1 AND pg_temp.ile() = przed, w::text;
  ASSERT (SELECT czeka_na_bank FROM budzet.zobowiazania WHERE id = z)
     AND (SELECT data = '2032-02-20' FROM budzet.transakcje WHERE id = pg_temp.wid(3)), 'mail nie potwierdza płatności';
  w := budzet.importuj_transakcje(jsonb_build_object('pozycje', jsonb_build_array(poz
    || '{"dowod": {"zrodlo": "pko", "zrodlo_id": "pko-3", "data": "2032-02-25", "kwota_pelna": -203}}')));
  ASSERT (w ->> 'dolaczone')::int = 1 AND (w ->> 'polaczone')::int = 1 AND pg_temp.ile() = przed, w::text;
  ASSERT (SELECT data = '2032-02-25' FROM budzet.transakcje WHERE id = pg_temp.wid(3)), 'data z wyciągu';
  -- Druga płatność tego samego dokumentu to osobny wydatek, jak dotąd.
  w := budzet.importuj_transakcje(jsonb_build_object('pozycje', jsonb_build_array(poz
    || '{"dowod": {"zrodlo": "pko", "zrodlo_id": "pko-3b", "data": "2032-02-26", "kwota_pelna": -203}}')));
  ASSERT (w ->> 'dodane')::int = 1 AND pg_temp.ile() = przed + 1, 'druga płatność';
END $$;

-- Radar oznaczył fakturę jako anulowaną albo opłaconą, zanim przyszedł wyciąg: nadal jeden wydatek.
-- „To ten sam wpis” w kolejce (transakcja_id, bez zobowiązania) też potwierdza.
DO $$
DECLARE z uuid; d uuid; przed bigint;
BEGIN
  z := (media.zapisz_fakture(pg_temp.f(4)) ->> 'zobowiazanie_id')::uuid;
  UPDATE budzet.zobowiazania SET status = 'anulowane' WHERE id = z;
  PERFORM media.zapisz_fakture(pg_temp.f(5));
  UPDATE budzet.zobowiazania SET status = 'oplacone' WHERE transakcja_id = pg_temp.wid(5);
  przed := pg_temp.ile();
  PERFORM pg_temp.zatwierdz(pg_temp.bank('wyciag-4', '2032-02-21', 204), '2032-02-21', 204, z);
  d := pg_temp.bank('wyciag-5', '2032-02-22', 205);
  PERFORM budzet.kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object('dowod_id', d, 'transakcja_id', pg_temp.wid(5)))));
  ASSERT pg_temp.ile() = przed, 'bez duplikatów';
  ASSERT (SELECT array_agg(data ORDER BY id) = '{2032-02-21,2032-02-22}' FROM budzet.transakcje WHERE id IN (pg_temp.wid(4), pg_temp.wid(5))), 'daty z banku';
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.zobowiazania WHERE transakcja_id IN (pg_temp.wid(4), pg_temp.wid(5)) AND (czeka_na_bank OR status <> 'oplacone'));
END $$;

-- ── 5. Wydatek → faktura i wyciąg → faktura ─────────────────────────────────
DO $$
DECLARE d uuid; w jsonb; przed bigint; k record;
BEGIN
  INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz) VALUES
    (pg_temp.wid(10), '11111111-1111-1111-1111-111111111111', '2032-04-12', 'Wydatek', 50, 'Mieszkanie', 'Woda', 'A', 'ręcznie, po podziale'),
    (pg_temp.wid(11), '11111111-1111-1111-1111-111111111111', '2032-04-13', 'Wydatek', 100, 'Mieszkanie', 'Ścieki', 'A', NULL),
    (pg_temp.wid(12), '11111111-1111-1111-1111-111111111111', '2032-04-14', 'Wydatek', 100, 'Inne', NULL, 'A', NULL),
    (pg_temp.wid(13), '11111111-1111-1111-1111-111111111111', '2032-04-15', 'Wydatek', 77, 'Mieszkanie', 'Ścieki', 'A', 'PRZELEW FV W 2032 04'),
    (pg_temp.wid(14), '11111111-1111-1111-1111-111111111111', '2032-04-15', 'Przychód', 100, 'Inne przychody', NULL, 'A', NULL),
    (pg_temp.wid(15), '11111111-1111-1111-1111-111111111111', '2032-05-01', 'Wydatek', 100, 'Mieszkanie', 'Woda', 'A', 'poza oknem');
  -- Kandydaci: numer w opisie, potem ten rodzaj (także po podziale), potem bez rodzaju; ścieków i przychodu nie ma.
  ASSERT (SELECT array_agg(id) = ARRAY[pg_temp.wid(13), pg_temp.wid(10), pg_temp.wid(12)]
            FROM media.kandydaci_wydatku('woda', 100, '1/2', '2032-04-01', '2032-04-18', 'FV/W/2032/04')), 'kandydaci wody';
  ASSERT (SELECT array_agg(id) = ARRAY[pg_temp.wid(12)] FROM media.kandydaci_wydatku('gaz', 100, NULL, '2032-04-01', '2032-04-18')), 'kandydaci gazu';

  -- Wydatek ręczny → faktura → wyciąg: sumy bez zmian, jeden wydatek.
  przed := pg_temp.ile();
  w := media.zapisz_fakture(pg_temp.f(10, '{"rodzaj": "woda", "numer": "FV/W/10"}', '{"tryb": "istniejacy", "kwota_pelna": 100, "udzial": "1/2", "termin": "2032-04-18", "kontrahent": "wodociągi"}'));
  ASSERT (SELECT (data, kwota, kwota_pelna, udzial, komentarz) = ('2032-04-12'::date, 50, 100, '1/2', 'ręcznie, po podziale') FROM budzet.transakcje WHERE id = pg_temp.wid(10)),
    'połączenie nie zmienia kwoty ani daty, dopisuje pełną';
  ASSERT (w ->> 'czeka_na_bank')::boolean, 'ręczny wydatek czeka na bank';
  ASSERT NOT EXISTS (SELECT 1 FROM media.kandydaci_wydatku('woda', 100, '1/2', '2032-04-01', '2032-04-18') k2 WHERE k2.id = pg_temp.wid(10)), 'połączony nie jest już kandydatem';
  PERFORM pg_temp.zatwierdz(pg_temp.bank('wyciag-10', '2032-04-17', 100), '2032-04-17', 100, (w ->> 'zobowiazanie_id')::uuid);
  ASSERT pg_temp.ile() = przed AND (SELECT data = '2032-04-17' FROM budzet.transakcje WHERE id = pg_temp.wid(10)), 'wyciąg dołączył się';

  -- Wyciąg → faktura: wydatek z banku od razu potwierdzony.
  d := pg_temp.bank('wyciag-20', '2032-06-10', 120);
  w := budzet.kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object('dowod_id', d,
    'transakcja', '{"data": "2032-06-10", "typ": "Wydatek", "kwota": 120, "kategoria": "Mieszkanie", "podkategoria": "Gaz", "osoba": "A"}'::jsonb))));
  przed := pg_temp.ile();
  SELECT * INTO k FROM media.kandydaci_wydatku('gaz', 120, NULL, '2032-06-01', '2032-06-15');
  ASSERT k.id = (w #>> '{wyniki,0,transakcja_id}')::uuid AND k.potwierdzony, 'kandydat z banku';
  w := media.zapisz_fakture(pg_temp.f(20, '{}', jsonb_build_object('tryb', 'istniejacy', 'id', k.id, 'kwota_pelna', 120)));
  ASSERT pg_temp.ile() = przed AND NOT (w ->> 'czeka_na_bank')::boolean, 'nic nie czeka';
  ASSERT pg_temp.blad(format($q$SELECT media.zapisz_fakture(pg_temp.f(21, '{}', '{"tryb": "istniejacy", "id": "%s"}'))$q$, k.id)) = 'MD005', 'wydatek innej faktury';
  ASSERT pg_temp.blad(format($q$SELECT media.zapisz_fakture(pg_temp.f(20, '{}', '{"id": "%s"}'))$q$, pg_temp.wid(12))) = 'MD004', 'faktura ma inny wydatek';
  ASSERT pg_temp.blad(format($q$SELECT media.zapisz_fakture(pg_temp.f(22, '{}', '{"id": "%s"}'))$q$, pg_temp.wid(12))) = 'MD004', 'cudzego wydatku nie nadpisuje';
  ASSERT pg_temp.blad(format($q$SELECT media.zapisz_fakture(pg_temp.f(22, '{}', '{"tryb": "istniejacy", "id": "%s", "kontrahent": null}'))$q$, pg_temp.wid(12))) = 'MD001', 'niepotwierdzony wymaga sprzedawcy';
  ASSERT pg_temp.blad(format($q$SELECT media.zapisz_fakture(pg_temp.f(22, '{}', '{"tryb": "istniejacy", "id": "%s"}'))$q$, pg_temp.wid(14))) = '23503', 'przychód to nie wydatek';
  ASSERT NOT EXISTS (SELECT 1 FROM media.faktury WHERE id IN (pg_temp.fid(21), pg_temp.fid(22))), 'po błędzie nie ma faktury';
END $$;

-- ── 6. Rozłączenie, usunięcie, wydatek usunięty osobno ──────────────────────
DO $$
DECLARE z uuid; przed bigint; w jsonb;
BEGIN
  z := (media.zapisz_fakture(pg_temp.f(30)) ->> 'zobowiazanie_id')::uuid;
  przed := pg_temp.ile();
  ASSERT media.rozlacz_fakture(pg_temp.fid(30)), 'rozłączona';
  ASSERT (SELECT transakcja_id IS NULL AND zuzycie_m3 = 100 FROM media.faktury WHERE id = pg_temp.fid(30)), 'zużycie zostaje';
  PERFORM pg_temp.zatwierdz(pg_temp.bank('wyciag-30', '2032-02-23', 230), '2032-02-23', 230, z);
  ASSERT pg_temp.ile() = przed, 'po rozłączeniu wyciąg nadal się dołącza';

  PERFORM media.zapisz_fakture(pg_temp.f(31));
  ASSERT media.usun_fakture(pg_temp.fid(31), true) AND NOT media.usun_fakture(pg_temp.fid(31), true), 'usunięcie i ponowienie';
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.transakcje WHERE id = pg_temp.wid(31)), 'z wydatkiem';
  ASSERT (SELECT status = 'anulowane' AND NOT czeka_na_bank FROM budzet.zobowiazania WHERE dokument = 'TEST/GAZ/031'), 'zobowiązanie anulowane';
  PERFORM media.zapisz_fakture(pg_temp.f(31));
  ASSERT (SELECT count(*) = 1 AND bool_and(status = 'otwarte' AND czeka_na_bank) FROM budzet.zobowiazania WHERE dokument = 'TEST/GAZ/031'), 'wpisana od nowa';
  ASSERT media.usun_fakture(pg_temp.fid(31), false) AND EXISTS (SELECT 1 FROM budzet.transakcje WHERE id = pg_temp.wid(31)), 'wydatek zostaje na życzenie';

  -- Wydatek usunięty w Miesiącu: faktura zostaje, a wydatek z wyciągu sam się z nią łączy.
  z := (media.zapisz_fakture(pg_temp.f(32)) ->> 'zobowiazanie_id')::uuid;
  DELETE FROM budzet.transakcje WHERE id = pg_temp.wid(32);
  ASSERT (SELECT transakcja_id IS NULL AND zobowiazanie_id = z FROM media.faktury WHERE id = pg_temp.fid(32)), 'faktura zostaje';
  w := pg_temp.zatwierdz(pg_temp.bank('wyciag-32', '2032-02-24', 232), '2032-02-24', 232, z);
  ASSERT (w ->> 'zatwierdzone')::int = 1, 'bank tworzy wydatek od nowa';
  ASSERT (SELECT transakcja_id = (w #>> '{wyniki,0,transakcja_id}')::uuid FROM media.faktury WHERE id = pg_temp.fid(32)), 'i łączy go z fakturą';
  ASSERT (SELECT NOT czeka_na_bank FROM budzet.zobowiazania WHERE id = z);

  -- Faktura bez wydatku (np. sprzed prowadzenia budżetu); późniejszy zapis pól nie rusza połączenia.
  PERFORM media.zapisz_fakture(pg_temp.f(33, '{"numer": null}', NULL));
  ASSERT (SELECT transakcja_id IS NULL AND numer IS NULL FROM media.faktury WHERE id = pg_temp.fid(33));
  PERFORM media.zapisz_fakture(pg_temp.f(32, '{"zuzycie_m3": 55}', NULL));
  ASSERT (SELECT zuzycie_m3 = 55 AND transakcja_id IS NOT NULL FROM media.faktury WHERE id = pg_temp.fid(32)), 'połączenie zostaje';
  -- Bez numeru: dwie faktury z tym samym wydatkiem w kwocie to dwa dokumenty.
  PERFORM media.zapisz_fakture(pg_temp.f(34, '{"numer": null}'));
  PERFORM media.zapisz_fakture(pg_temp.f(35, '{"numer": ""}', '{"kwota_pelna": 234}'));
  ASSERT (SELECT count(*) = 2 FROM budzet.zobowiazania WHERE dokument LIKE 'bez numeru %'), 'bez numeru';
END $$;

-- ── 6a. Radar Gmail i poprawki faktury ──────────────────────────────────────
DO $$
DECLARE z uuid; r uuid; w jsonb; przed bigint; d uuid;
BEGIN
  -- Faktura bez numeru, a radar zna ten dokument: dopisanie numeru przejmuje jego zobowiązanie.
  INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument, kwota_pelna, termin, gmail_thread)
  VALUES ('11111111-1111-1111-1111-111111111111', 'gazownia', 'TEST/GAZ/101', 301, '2032-02-20', 'watek') RETURNING id INTO r;
  z := (media.zapisz_fakture(pg_temp.f(101, '{"numer": null}')) ->> 'zobowiazanie_id')::uuid;
  ASSERT z <> r, 'bez numeru: własne zobowiązanie';
  przed := pg_temp.ile();
  w := media.zapisz_fakture(pg_temp.f(101));
  ASSERT (w ->> 'zobowiazanie_id')::uuid = r AND NOT EXISTS (SELECT 1 FROM budzet.zobowiazania WHERE id = z), 'przejęte, własne zniknęło';
  ASSERT (SELECT transakcja_id = pg_temp.wid(101) AND czeka_na_bank FROM budzet.zobowiazania WHERE id = r)
     AND (SELECT zobowiazanie_id = r AND transakcja_id = pg_temp.wid(101) FROM media.faktury WHERE id = pg_temp.fid(101)), 'komplet wskazuje to samo';
  PERFORM pg_temp.zatwierdz(pg_temp.bank('wyciag-101', '2032-02-19', 301), '2032-02-19', 301, r);
  ASSERT pg_temp.ile() = przed, 'jeden wydatek';

  -- Zobowiązania z maila nie przerabiamy: zmiana numeru oddaje je i zakłada własne.
  INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument, gmail_thread)
  VALUES ('11111111-1111-1111-1111-111111111111', 'gazownia', 'TEST/GAZ/102', 'watek') RETURNING id INTO r;
  w := media.zapisz_fakture(pg_temp.f(102));
  ASSERT (w ->> 'zobowiazanie_id')::uuid = r, 'faktura po mailu używa jego zobowiązania';
  PERFORM media.zapisz_fakture(pg_temp.f(102, '{}', '{"kontrahent": "inna nazwa"}'));
  ASSERT (SELECT (kontrahent, dokument) = ('gazownia', 'TEST/GAZ/102') FROM budzet.zobowiazania WHERE id = r), 'mail zostaje, jaki był';
  ASSERT media.usun_fakture(pg_temp.fid(102), true);
  ASSERT (SELECT status = 'otwarte' AND transakcja_id IS NULL AND NOT czeka_na_bank FROM budzet.zobowiazania WHERE id = r), 'mail nadal mówi, że jest co zapłacić';

  -- Zwolnione zobowiązanie z maila zostaje, bez wydatku, a faktura przejmuje inny dokument.
  INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument, gmail_thread) VALUES
    ('11111111-1111-1111-1111-111111111111', 'gazownia', 'MAIL/A', 'watek'), ('11111111-1111-1111-1111-111111111111', 'gazownia', 'MAIL/B', 'watek');
  PERFORM media.zapisz_fakture(pg_temp.f(111, '{"numer": "MAIL/A"}'));
  PERFORM media.zapisz_fakture(pg_temp.f(111, '{"numer": "MAIL/B"}'));
  ASSERT (SELECT array_agg((dokument, transakcja_id IS NULL, czeka_na_bank)::text ORDER BY dokument) = ARRAY['(MAIL/A,t,f)', '(MAIL/B,f,t)']
            FROM budzet.zobowiazania WHERE dokument LIKE 'MAIL/%'), 'A zwolnione, B przejęte';
  PERFORM media.zapisz_fakture(pg_temp.f(111, '{"numer": "MAIL/C"}'));
  ASSERT (SELECT dokument = 'MAIL/B' FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(111)), 'dokumentu z maila nie nadpisuje';

  -- „To ten sam wpis” przy rachunku, który radar zapisał osobno: oba zobowiązania zamknięte,
  -- a dopisanie numeru łączy fakturę z tym z maila.
  PERFORM media.zapisz_fakture(pg_temp.f(112, '{"numer": null}'));
  INSERT INTO budzet.zobowiazania (household_id, kontrahent, dokument, gmail_thread)
  VALUES ('11111111-1111-1111-1111-111111111111', 'gazownia', 'TEST/GAZ/112', 'watek') RETURNING id INTO r;
  PERFORM budzet.kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object(
    'dowod_id', pg_temp.bank('wyciag-112', '2032-02-18', 312), 'transakcja_id', pg_temp.wid(112), 'zobowiazanie_id', r))));
  ASSERT (SELECT count(*) = 2 AND bool_and(status = 'oplacone' AND NOT czeka_na_bank) FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(112)), 'oba zapłacone';
  PERFORM media.zapisz_fakture(pg_temp.f(112));
  ASSERT (SELECT zobowiazanie_id = r FROM media.faktury WHERE id = pg_temp.fid(112))
     AND (SELECT count(*) = 1 FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(112)), 'zostaje jedno, to z maila';

  -- Zmiana numeru na dokument, który ma już inny wydatek.
  PERFORM media.zapisz_fakture(pg_temp.f(103));
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(103, '{"rodzaj": "woda", "numer": "TEST/GAZ/101"}'))$q$) = 'MD002', 'zajęty dokument';

  -- Poprawka rodzaju i udziału trafia też do zobowiązania, bo z niego wyciąg odtworzy usunięty wydatek.
  PERFORM media.zapisz_fakture(pg_temp.f(104, '{}', '{"udzial": "1/2"}'));
  UPDATE budzet.transakcje SET komentarz = 'mój opis' WHERE id = pg_temp.wid(104);
  PERFORM media.zapisz_fakture(pg_temp.f(104, '{"rodzaj": "woda"}'));
  ASSERT (SELECT (podkategoria, udzial IS NULL, kwota_pelna) = ('Woda', true, 304) FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(104)), 'zobowiązanie jak faktura';
  ASSERT (SELECT (podkategoria, kwota, komentarz) = ('Woda', 304, 'mój opis') FROM budzet.transakcje WHERE id = pg_temp.wid(104)), 'wydatek, z własnym komentarzem';
  UPDATE budzet.transakcje SET kategoria = 'Inne', podkategoria = 'X' WHERE id = pg_temp.wid(104);
  PERFORM media.zapisz_fakture(pg_temp.f(104));
  ASSERT (SELECT podkategoria = 'X' FROM budzet.transakcje WHERE id = pg_temp.wid(104)), 'kategorii wybranej ręcznie nie zmienia';

  -- Bank pobrał inną kwotę: fakturę da się poprawić na tę z wyciągu, na żadną inną.
  z := (media.zapisz_fakture(pg_temp.f(105, '{}', '{"kwota_pelna": 200, "udzial": "1/2"}')) ->> 'zobowiazanie_id')::uuid;
  PERFORM pg_temp.zatwierdz(pg_temp.bank('wyciag-105', '2032-02-21', 210), '2032-02-21', 210, z);
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(105, '{}', '{"kwota_pelna": 220, "udzial": "1/2"}'))$q$) = 'MD003', 'nie ta kwota';
  PERFORM media.zapisz_fakture(pg_temp.f(105, '{}', '{"kwota_pelna": 210, "udzial": "1/2"}'));
  ASSERT (SELECT (data, kwota, kwota_pelna) = ('2032-02-21'::date, 105, 210) FROM budzet.transakcje WHERE id = pg_temp.wid(105)), 'kwota z wyciągu';

  -- Gotówka: nic nie czeka, a przelew o tym numerze zobowiązania to osobny wydatek.
  w := media.zapisz_fakture(pg_temp.f(106, '{}', '{"bez_banku": true}'));
  ASSERT NOT (w ->> 'czeka_na_bank')::boolean
     AND (SELECT status = 'oplacone' AND NOT czeka_na_bank FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(106)), 'gotówka nie czeka';
  -- Oznaczenie gotówki można cofnąć i dodać później.
  PERFORM media.zapisz_fakture(pg_temp.f(106));
  ASSERT (SELECT czeka_na_bank FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(106)), 'jednak czeka';
  PERFORM media.zapisz_fakture(pg_temp.f(106, '{}', '{"bez_banku": true}'));
  ASSERT (SELECT status = 'oplacone' AND NOT czeka_na_bank FROM budzet.zobowiazania WHERE transakcja_id = pg_temp.wid(106)), 'gotówka po poprawce';

  -- Przychód nigdy nie dołącza się do wydatku z faktury.
  z := (media.zapisz_fakture(pg_temp.f(107)) ->> 'zobowiazanie_id')::uuid;
  przed := pg_temp.ile();
  w := budzet.importuj_transakcje(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object('zobowiazanie_id', z,
    'transakcja', '{"data": "2032-02-20", "typ": "Przychód", "kwota": 5, "kategoria": "Inne", "osoba": "A"}'::jsonb))));
  ASSERT (w ->> 'dodane')::int = 1 AND pg_temp.ile() = przed + 1 AND (SELECT czeka_na_bank FROM budzet.zobowiazania WHERE id = z), 'przychód osobno';

  -- Kandydat z numerem w opisie nie zna okna dat; bez numeru okno obowiązuje (ostatni dzień: termin + 10).
  INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, osoba, komentarz) VALUES
    (pg_temp.wid(108), '11111111-1111-1111-1111-111111111111', '2033-05-25', 'Wydatek', 1, 'Inne', 'A', 'oplata ABC-12345'),
    (pg_temp.wid(109), '11111111-1111-1111-1111-111111111111', '2033-05-20', 'Wydatek', 444, 'Inne', 'A', NULL),
    (pg_temp.wid(110), '11111111-1111-1111-1111-111111111111', '2033-05-21', 'Wydatek', 444, 'Inne', 'A', NULL);
  ASSERT (SELECT array_agg(id) = ARRAY[pg_temp.wid(108), pg_temp.wid(109)] FROM media.kandydaci_wydatku('gaz', 444, NULL, '2033-05-01', '2033-05-10', 'ABC/12345')), 'okno i numer';
END $$;

-- ── 7. Koszty: z podkategorii i z faktur, każdy raz, zgodne z wydatkami ─────
DO $$
DECLARE m date := '2032-08-01';
BEGIN
  INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba) VALUES
    (pg_temp.wid(40), '11111111-1111-1111-1111-111111111111', '2032-08-02', 'Wydatek', 10, 'Mieszkanie', 'Gaz', 'A'),
    (pg_temp.wid(41), '11111111-1111-1111-1111-111111111111', '2032-08-03', 'Wydatek', 20, 'Mieszkanie', 'Woda', 'A'),
    (pg_temp.wid(42), '11111111-1111-1111-1111-111111111111', '2032-08-04', 'Wydatek', 40, 'Inne', NULL, 'A'),
    (pg_temp.wid(43), '11111111-1111-1111-1111-111111111111', '2032-08-05', 'Przychód', 80, 'Mieszkanie', 'Gaz', 'A'),
    (pg_temp.wid(44), '11111111-1111-1111-1111-111111111111', '2032-08-06', 'Wydatek', 160, 'Rachunki', 'Gaz', 'A');
  PERFORM media.zapisz_fakture(pg_temp.f(41, '{"rodzaj": "scieki"}', '{"tryb": "istniejacy"}'));
  PERFORM media.zapisz_fakture(pg_temp.f(42, '{}', '{"tryb": "istniejacy"}'));
  ASSERT (SELECT jsonb_object_agg(rodzaj, jsonb_build_array(koszt, liczba_wydatkow, wydatki_bez_faktury, czekaja_na_bank))
                 = '{"gaz": [50.00, 2, 1, 1], "scieki": [20.00, 1, 0, 1]}' FROM media.v_koszty_miesieczne WHERE miesiac = m), 'koszty sierpnia';
END $$;

-- ── 8. Stałe podkategorie ────────────────────────────────────────────────────
INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria)
SELECT '11111111-1111-1111-1111-111111111111', 'Wydatek', 'Mieszkanie', n FROM unnest(ARRAY['Gaz', 'Woda', 'Ścieki', 'Próba']) n
 WHERE NOT EXISTS (SELECT 1 FROM budzet.kategorie WHERE household_id = '11111111-1111-1111-1111-111111111111' AND kategoria = 'Mieszkanie' AND podkategoria = n);
DO $$ BEGIN
  ASSERT pg_temp.blad($q$DELETE FROM budzet.kategorie WHERE podkategoria = 'Ścieki'$q$) = '23001', 'usunięcie stałej';
  ASSERT pg_temp.blad($q$DELETE FROM budzet.kategorie WHERE kategoria = 'Mieszkanie'$q$) = '23001', 'usunięcie całej kategorii';
  ASSERT pg_temp.blad($q$UPDATE budzet.kategorie SET podkategoria = 'X' WHERE podkategoria = 'Gaz'$q$) = '23001', 'zmiana nazwy';
  ASSERT (SELECT count(*) = 4 FROM budzet.kategorie WHERE kategoria = 'Mieszkanie' AND podkategoria IN ('Gaz', 'Woda', 'Ścieki', 'Próba')), 'nic nie zniknęło';
  DELETE FROM budzet.kategorie WHERE podkategoria = 'Próba';
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.kategorie WHERE podkategoria = 'Próba'), 'zwykłą nadal wolno';
END $$;

-- ── 9. Odczyty i izolacja gospodarstw ───────────────────────────────────────
INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES
  ('11111111-1111-1111-1111-111111111111', 'gaz', '2032-01-01', 100), ('11111111-1111-1111-1111-111111111111', 'woda', '2032-01-01', 5);
DO $$ BEGIN
  ASSERT pg_temp.blad($q$INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES ('11111111-1111-1111-1111-111111111111', 'gaz', '2032-01-01', 7)$q$) = '23505', 'jeden odczyt dziennie';
  ASSERT pg_temp.blad($q$INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES ('11111111-1111-1111-1111-111111111111', 'scieki', '2032-01-01', 7)$q$) = '23514', 'ścieki nie mają licznika';
END $$;

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', false) \g /dev/null
DO $$
DECLARE z uuid;
BEGIN
  ASSERT (SELECT count(*) FROM media.faktury) + (SELECT count(*) FROM media.odczyty) + (SELECT count(*) FROM media.v_koszty_miesieczne WHERE miesiac >= '2032-01-01') = 0, 'B nie widzi danych A';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(1))$q$) <> 'brak błędu', 'B nie nadpisze faktury A';
  ASSERT NOT media.usun_fakture(pg_temp.fid(1), true) AND NOT media.rozlacz_fakture(pg_temp.fid(1)), 'B nie usunie ani nie rozłączy';
  ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(50, '{}', '{"tryb": "istniejacy", "id": "ea000000-0000-0000-0000-000000000012"}'))$q$) = '23503', 'B nie podepnie wydatku A';
  ASSERT NOT EXISTS (SELECT 1 FROM media.kandydaci_wydatku('woda', 100, '1/2', '2032-04-01', '2032-04-18')), 'B nie ma kandydatów A';
  ASSERT budzet.import_wydatek_czekajacy((SELECT id FROM budzet.zobowiazania LIMIT 1)) IS NULL AND NOT budzet.import_potwierdz_wydatek(pg_temp.wid(34), '2032-01-01');
  PERFORM media.zapisz_fakture(pg_temp.f(51, '{"numer": "TEST/GAZ/001"}', '{"osoba": "B"}'));
  ASSERT (SELECT count(*) FROM media.faktury) = 1, 'ten sam numer w innym gospodarstwie';
END $$;
SELECT set_config('request.jwt.claim.sub', '', false) \g /dev/null
DO $$ BEGIN ASSERT pg_temp.blad($q$SELECT media.zapisz_fakture(pg_temp.f(60))$q$) = '42501', 'bez sesji'; END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT data = '2032-02-20' FROM budzet.transakcje WHERE id = pg_temp.wid(34)), 'B nie zmienił daty wydatku A';
END $$;
\echo 'OK: testy schematu media przeszły'
