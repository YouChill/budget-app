-- Scenariusz dla 20261209120000_schemat_budzet.test.sql (dołączany przez \ir,
-- runner go nie uruchamia samodzielnie). Wymaga zmiennej psql :sciezka —
-- 'budzet, public' (nowe obiekty) albo 'public' (widoki i wrappery zgodności).
-- Odwołania bez schematu, więc ten sam kod sprawdza obie ścieżki.
BEGIN;
SET LOCAL search_path = :sciezka;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true);

DO $$ BEGIN
  ASSERT (SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.oid = 'transakcje_dowody'::regclass) = split_part(current_setting('search_path'), ',', 1),
    'scenariusz działa na właściwej ścieżce';
END $$;

CREATE TEMP TABLE k (n int, r jsonb) ON COMMIT DROP;

-- importuj_transakcje + kolejka_dodaj + istniejace_odciski
INSERT INTO k SELECT 1, importuj_transakcje('{"pozycje":[
  {"dowod":{"zrodlo":"millennium","zrodlo_id":"s162-w0","data":"2026-11-02","kwota_pelna":-12.50},
   "transakcja":{"data":"2026-11-02","typ":"Wydatek","kwota":12.50,"kategoria":"Jedzenie","osoba":"Paweł"}}]}');
INSERT INTO k SELECT 2, kolejka_dodaj('{"pozycje":[
  {"zrodlo":"millennium","zrodlo_id":"s162-q1","data":"2026-11-20","kwota_pelna":-45.10,"opis":"SKLEP 1","osoba":"Paweł"},
  {"zrodlo":"millennium","zrodlo_id":"s162-q2","data":"2026-11-21","kwota_pelna":-119.98,"opis":"PRZELEW F/1/11/26","osoba":"Paweł"},
  {"zrodlo":"millennium","zrodlo_id":"s162-w0","data":"2026-11-02","kwota_pelna":-12.50}]}');
DO $$ BEGIN
  ASSERT (SELECT (r->>'dodane')::int FROM k WHERE n = 1) = 1, 'importuj_transakcje: 1 dodana';
  ASSERT (SELECT status FROM transakcje_dowody WHERE zrodlo_id = 's162-w0') = 'zatwierdzony', 'import → zatwierdzony';
  ASSERT (SELECT r FROM k WHERE n = 2) = '{"dodane":2,"pominiete":1}'::jsonb, 'kolejka_dodaj: 2 + zaksięgowany pominięty';
  ASSERT (SELECT utworzono_przez FROM transakcje_dowody WHERE zrodlo_id = 's162-q1') = 'aaaaaaaa-0000-0000-0000-00000000000a',
    'domyślne wartości i strażnik działają przez widok';
  ASSERT (SELECT count(*) FROM istniejace_odciski('millennium', ARRAY['s162-q1', 's162-q2', 's162-w0', 's162-brak'])) = 3,
    'istniejace_odciski';
END $$;

-- strażnik (trigger dowody_straznik)
DO $$ BEGIN
  BEGIN
    UPDATE transakcje_dowody SET kwota_pelna = -1 WHERE zrodlo_id = 's162-q2';
    ASSERT false, 'strażnik: zmiana kwoty powinna być odrzucona';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE transakcje_dowody SET status = 'zatwierdzony' WHERE zrodlo_id = 's162-q2';
    ASSERT false, 'strażnik: nowy → zatwierdzony bez transakcji';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE transakcje_dowody SET status = 'wykluczony' WHERE zrodlo_id = 's162-q2';
  UPDATE transakcje_dowody SET status = 'nowy' WHERE zrodlo_id = 's162-q2';
  ASSERT (SELECT status_zmieniony IS NOT NULL FROM transakcje_dowody WHERE zrodlo_id = 's162-q2'), 'strażnik: status_zmieniony';
END $$;

-- kolejka_zatwierdz: dwa razy ten sam dowód → jedna transakcja
INSERT INTO k SELECT 3, kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object(
  'dowod_id', (SELECT id FROM transakcje_dowody WHERE zrodlo_id = 's162-q1'),
  'transakcja', '{"data":"2026-11-20","typ":"Wydatek","kwota":45.10,"kategoria":"Jedzenie","osoba":"Paweł","komentarz":"SKLEP 1"}'::jsonb))));
INSERT INTO k SELECT 4, kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object(
  'dowod_id', (SELECT id FROM transakcje_dowody WHERE zrodlo_id = 's162-q1'),
  'transakcja', '{"data":"2026-11-20","typ":"Wydatek","kwota":45.10,"kategoria":"Jedzenie","osoba":"Paweł"}'::jsonb))));
DO $$ BEGIN
  ASSERT (SELECT (r->>'zatwierdzone')::int FROM k WHERE n = 3) = 1, 'kolejka_zatwierdz: zatwierdzone';
  ASSERT (SELECT r->'wyniki'->0->>'status' FROM k WHERE n = 4) = 'pominieta', 'kolejka_zatwierdz: drugi raz pominięta';
  ASSERT (SELECT count(*) FROM transakcje WHERE data = '2026-11-20') = 1, 'jedna transakcja';
  ASSERT (SELECT opis FROM transakcje_dowody WHERE zrodlo_id = 's162-q1') IS NULL, 'retencja: opis wyzerowany';
END $$;

-- kolejka_zatwierdz + zamknięcie zobowiązania (import_zamknij_zobowiazanie, trigger zobowiazania_touch)
INSERT INTO zobowiazania (id, household_id, kontrahent, dokument, kwota_pelna, termin, kategoria, udzial, updated_at)
VALUES ('00000000-0000-0000-0000-000000162c01', '11111111-1111-1111-1111-111111111111',
        'play', 'F/1/11/26', 119.98, '2026-11-21', 'Rachunki', '1/2', '2000-01-01');
TRUNCATE k;
INSERT INTO k SELECT 5, kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object(
  'dowod_id', (SELECT id FROM transakcje_dowody WHERE zrodlo_id = 's162-q2'),
  'zobowiazanie_id', '00000000-0000-0000-0000-000000162c01',
  'transakcja', '{"data":"2026-11-21","typ":"Wydatek","kwota":59.99,"kwota_pelna":119.98,"udzial":"1/2","kategoria":"Rachunki","osoba":"Paweł"}'::jsonb))));
DO $$ BEGIN
  ASSERT (SELECT (r->>'polaczone')::int FROM k) = 1, 'zobowiązanie zamknięte';
  ASSERT (SELECT status = 'oplacone' AND transakcja_id IS NOT NULL AND updated_at > '2000-01-02'
            FROM zobowiazania WHERE id = '00000000-0000-0000-0000-000000162c01'), 'zobowiązanie opłacone, updated_at z triggera';
END $$;

-- upsert jak w src/services/api.js (budzety, onConflict po unikalnym indeksie)
INSERT INTO budzety (household_id, kategoria, osoba, zakres, rok, miesiac, limit_kwota)
VALUES ('11111111-1111-1111-1111-111111111111', 'S162', NULL, 'monthly', 2026, 11, 100)
ON CONFLICT (household_id, kategoria, osoba, zakres, rok, miesiac) DO UPDATE SET limit_kwota = EXCLUDED.limit_kwota;
INSERT INTO budzety (household_id, kategoria, osoba, zakres, rok, miesiac, limit_kwota)
VALUES ('11111111-1111-1111-1111-111111111111', 'S162', NULL, 'monthly', 2026, 11, 250)
ON CONFLICT (household_id, kategoria, osoba, zakres, rok, miesiac) DO UPDATE SET limit_kwota = EXCLUDED.limit_kwota;
DO $$ BEGIN
  ASSERT (SELECT array_agg(limit_kwota) FROM budzety WHERE kategoria = 'S162') = ARRAY[250::numeric], 'upsert: jeden wiersz, nowa kwota';
END $$;

-- INSERT … RETURNING z domyślnymi wartościami tabeli bazowej (supabase-js .insert().select())
DO $$
DECLARE v_autor uuid;
BEGIN
  INSERT INTO reguly_rozpoznawania (household_id, keyword, kategoria)
  VALUES ('11111111-1111-1111-1111-111111111111', 's162 sklep', 'Jedzenie') RETURNING created_by INTO v_autor;
  ASSERT v_autor = 'aaaaaaaa-0000-0000-0000-00000000000a', 'RETURNING z domyślnym created_by';
END $$;

-- match_category_rules (SECURITY DEFINER z kontrolą gospodarstwa)
INSERT INTO category_rules (household_id, description, kategoria, embedding)
VALUES ('11111111-1111-1111-1111-111111111111', 's162', 'Jedzenie', ARRAY[0.1]);
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM match_category_rules(ARRAY[0.1]::extensions.vector, 0.5, 10, '11111111-1111-1111-1111-111111111111')) >= 1,
    'match_category_rules: reguły własnego gospodarstwa';
  ASSERT (SELECT count(*) FROM match_category_rules(ARRAY[0.1]::extensions.vector, 0.5, 10, '22222222-2222-2222-2222-222222222222')) = 0,
    'match_category_rules: cudze gospodarstwo puste';
END $$;

-- izolacja: B nie zatwierdzi dowodu A
CREATE TEMP TABLE dowod_a ON COMMIT DROP AS SELECT id FROM transakcje_dowody WHERE zrodlo_id = 's162-w0';
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-00000000000b', true);
TRUNCATE k;
INSERT INTO k SELECT 6, kolejka_zatwierdz(jsonb_build_object('pozycje', jsonb_build_array(jsonb_build_object(
  'dowod_id', (SELECT id FROM dowod_a),
  'transakcja', '{"data":"2026-11-02","typ":"Wydatek","kwota":1,"kategoria":"Inne","osoba":"B"}'::jsonb))));
DO $$ BEGIN
  ASSERT (SELECT r->'wyniki'->0->>'status' FROM k) = 'pominieta', 'B: cudzy dowód pominięty';
  ASSERT (SELECT count(*) FROM transakcje_dowody WHERE zrodlo_id LIKE 's162-%') = 0, 'B nie widzi dowodów A';
  ASSERT (SELECT count(*) FROM istniejace_odciski('millennium', ARRAY['s162-q1'])) = 0, 'B: istniejace_odciski puste';
END $$;
ROLLBACK;
