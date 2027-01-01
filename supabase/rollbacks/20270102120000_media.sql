-- Cofa 20270102120000_media.sql (#300).
-- KASUJE DANE: faktury i odczyty w schemacie media oraz oznaczenie „czeka na bank”.
-- Wydatki i zobowiązania zostają. Uwaga: po cofnięciu wyciąg nie dołączy się już do wydatków
-- utworzonych z faktur i zrobi z nich duplikaty, więc najpierw rozlicz te, które czekają:
--   SELECT * FROM budzet.zobowiazania WHERE czeka_na_bank;
-- Przed ręcznym rollbackiem na produkcji:
--   1. usuń `media` z „Exposed schemas” (Project Settings → Data API),
--   2. zrób kopię (`supabase db dump --data-only --schema media`).
-- Bez CASCADE: gdy późniejsza migracja doda coś do schematu media, rollback ma się zatrzymać.
DROP TRIGGER IF EXISTS zobowiazania_faktura_media ON budzet.zobowiazania;
DROP VIEW IF EXISTS media.v_koszty_miesieczne;
DROP FUNCTION IF EXISTS media.usun_fakture(uuid, boolean);
DROP FUNCTION IF EXISTS media.rozlacz_fakture(uuid);
DROP FUNCTION IF EXISTS media.zapisz_fakture(jsonb);
DROP FUNCTION IF EXISTS media.polacz_fakture(uuid, jsonb);
DROP FUNCTION IF EXISTS media.kandydaci_wydatku(text, numeric, text, date, date, text);
DROP FUNCTION IF EXISTS media.zablokuj_zobowiazania(uuid, uuid);
DROP FUNCTION IF EXISTS media.moje_gospodarstwo();
DROP FUNCTION IF EXISTS media.potwierdzony_przez_bank(uuid);
DROP FUNCTION IF EXISTS media.sam_numer(text);
DROP FUNCTION IF EXISTS media.kwota_udzialu(numeric, text);
DROP FUNCTION IF EXISTS media.rodzaj_wydatku(text, text);
DROP FUNCTION IF EXISTS media.podkategoria(text);
DROP FUNCTION IF EXISTS media.faktura_za_zobowiazaniem();
DROP TABLE IF EXISTS media.odczyty;
DROP TABLE IF EXISTS media.faktury;
DROP SCHEMA IF EXISTS media;

DROP TRIGGER IF EXISTS kategorie_straznik ON budzet.kategorie;
DROP FUNCTION IF EXISTS budzet.kategorie_straznik();
-- „Ścieki” znikają tylko tam, gdzie nie ma z nimi wydatków. „Gaz” i „Woda” były wcześniej.
DELETE FROM budzet.kategorie k
 WHERE k.typ = 'Wydatek' AND k.kategoria = 'Mieszkanie' AND k.podkategoria = 'Ścieki'
   AND NOT EXISTS (SELECT 1 FROM budzet.transakcje t
                    WHERE t.household_id = k.household_id AND t.typ = k.typ
                      AND t.kategoria = k.kategoria AND t.podkategoria = k.podkategoria);

-- Definicje sprzed migracji (20261025100000_kolejka_importu.sql po przeniesieniu do budzet).
CREATE OR REPLACE FUNCTION budzet.import_zamknij_zobowiazanie(p_zobowiazanie_id uuid, p_transakcja_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'budzet', 'public'
AS $function$
BEGIN
  UPDATE budzet.zobowiazania
     SET status = 'oplacone', transakcja_id = p_transakcja_id
   WHERE id = p_zobowiazanie_id
     AND household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid())
     AND status IN ('otwarte', 'oplacone')
     AND transakcja_id IS NULL;
  RETURN FOUND;
END $function$
;
CREATE OR REPLACE FUNCTION budzet.importuj_transakcje(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'budzet', 'public'
AS $function$
DECLARE
  v_hh        uuid;
  v_poz       jsonb;
  v_dowod     jsonb;
  v_tx        jsonb;
  v_dowod_id  uuid;
  v_tx_id     uuid;
  v_istn      record;
  v_status    text;
  v_dodane    int := 0;
  v_pominiete int := 0;
  v_polaczone int := 0;
  v_dolaczone int := 0;
  v_weryf     int := 0;
  v_wyniki    jsonb := '[]'::jsonb;
BEGIN
  SELECT household_id INTO v_hh FROM public.profiles WHERE id = auth.uid();
  IF v_hh IS NULL THEN
    RAISE EXCEPTION 'Brak gospodarstwa dla bieżącego użytkownika' USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(p -> 'pozycje') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Oczekiwano {"pozycje": [...]}' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p -> 'pozycje') > 2000 THEN
    RAISE EXCEPTION 'Maksymalnie 2000 pozycji na wywołanie' USING ERRCODE = '22023';
  END IF;

  FOR v_poz IN SELECT * FROM jsonb_array_elements(p -> 'pozycje') LOOP
    v_dowod    := NULLIF(v_poz -> 'dowod', 'null'::jsonb);
    v_tx       := NULLIF(v_poz -> 'transakcja', 'null'::jsonb);
    v_dowod_id := NULL;
    v_tx_id    := NULL;
    v_status   := NULL;

    IF COALESCE((v_poz ->> 'do_weryfikacji')::boolean, false) THEN
      v_weryf := v_weryf + 1;
    END IF;

    -- 1. Dowód: ON CONFLICT DO NOTHING = idempotentny import tego samego wyciągu
    IF v_dowod IS NOT NULL THEN
      INSERT INTO budzet.transakcje_dowody
        (household_id, zrodlo, zrodlo_id, data, kwota_pelna, kontrahent, dokument, surowe)
      VALUES (
        v_hh,
        v_dowod ->> 'zrodlo',
        v_dowod ->> 'zrodlo_id',
        (v_dowod ->> 'data')::date,
        (v_dowod ->> 'kwota_pelna')::numeric,
        v_dowod ->> 'kontrahent',
        v_dowod ->> 'dokument',
        NULLIF(v_dowod -> 'surowe', 'null'::jsonb)
      )
      ON CONFLICT (household_id, zrodlo, zrodlo_id) DO NOTHING
      RETURNING id INTO v_dowod_id;

      IF v_dowod_id IS NULL THEN
        SELECT d.id, d.transakcja_id, d.status INTO v_istn
        FROM budzet.transakcje_dowody d
        WHERE d.household_id = v_hh
          AND d.zrodlo = v_dowod ->> 'zrodlo'
          AND d.zrodlo_id = v_dowod ->> 'zrodlo_id';

        IF COALESCE((v_poz ->> 'wymus')::boolean, false)
           AND v_istn.transakcja_id IS NULL
           AND v_tx IS NOT NULL THEN
          v_dowod_id := v_istn.id;            -- transakcja usunięta → odtwarzamy
          -- Wykluczony dowód wraca najpierw do kolejki — strażnik nie
          -- przepuszcza skoku wykluczony → zatwierdzony.
          IF v_istn.status = 'wykluczony' THEN
            UPDATE budzet.transakcje_dowody SET status = 'nowy' WHERE id = v_dowod_id;
          END IF;
        ELSE
          v_pominiete := v_pominiete + 1;
          v_wyniki := v_wyniki || jsonb_build_object(
            'status', 'pominieta', 'transakcja_id', v_istn.transakcja_id, 'dowod_id', v_istn.id);
          CONTINUE;
        END IF;
      END IF;
    END IF;

    -- 2. Transakcja: nowa albo istniejąca (tryb „tylko dowody")
    IF v_tx IS NOT NULL THEN
      v_tx_id := budzet.import_wstaw_transakcje(v_tx);
      v_dodane := v_dodane + 1;
      v_status := 'dodana';
    ELSIF v_poz ->> 'transakcja_id' IS NOT NULL THEN
      SELECT t.id INTO v_tx_id FROM budzet.transakcje t
      WHERE t.id = (v_poz ->> 'transakcja_id')::uuid AND t.household_id = v_hh;
      IF v_tx_id IS NULL THEN
        RAISE EXCEPTION 'Transakcja % nie istnieje w gospodarstwie', v_poz ->> 'transakcja_id'
          USING ERRCODE = '23503';
      END IF;
      v_dolaczone := v_dolaczone + 1;
      v_status := 'dolaczona';
    ELSE
      v_status := 'tylko_dowod';             -- np. dowód wpłaty bez transakcji
    END IF;

    IF v_dowod_id IS NOT NULL AND v_tx_id IS NOT NULL THEN
      UPDATE budzet.transakcje_dowody
         SET transakcja_id = v_tx_id, status = 'zatwierdzony'
       WHERE id = v_dowod_id;
    ELSIF v_dowod_id IS NOT NULL THEN
      UPDATE budzet.transakcje_dowody SET status = 'wykluczony' WHERE id = v_dowod_id;
    END IF;

    -- 3. Zobowiązanie
    IF v_poz ->> 'zobowiazanie_id' IS NOT NULL AND v_tx_id IS NOT NULL THEN
      IF budzet.import_zamknij_zobowiazanie((v_poz ->> 'zobowiazanie_id')::uuid, v_tx_id) THEN
        v_polaczone := v_polaczone + 1;
      END IF;
    END IF;

    v_wyniki := v_wyniki || jsonb_build_object(
      'status', v_status, 'transakcja_id', v_tx_id, 'dowod_id', v_dowod_id);
  END LOOP;

  RETURN jsonb_build_object(
    'dodane', v_dodane,
    'pominiete', v_pominiete,
    'polaczone', v_polaczone,
    'dolaczone', v_dolaczone,
    'do_weryfikacji', v_weryf,
    'wyniki', v_wyniki
  );
END $function$
;
CREATE OR REPLACE FUNCTION budzet.kolejka_zatwierdz(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'budzet', 'public'
AS $function$
DECLARE
  v_hh           uuid;
  v_poz          jsonb;
  v_tx           jsonb;
  v_dowod_id     uuid;
  v_tx_id        uuid;
  v_dowod        record;
  v_status       text;
  v_zatwierdzone int := 0;
  v_dolaczone    int := 0;
  v_pominiete    int := 0;
  v_polaczone    int := 0;
  v_wyniki       jsonb := '[]'::jsonb;
BEGIN
  SELECT household_id INTO v_hh FROM public.profiles WHERE id = auth.uid();
  IF v_hh IS NULL THEN
    RAISE EXCEPTION 'Brak gospodarstwa dla bieżącego użytkownika' USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(p -> 'pozycje') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Oczekiwano {"pozycje": [...]}' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p -> 'pozycje') > 2000 THEN
    RAISE EXCEPTION 'Maksymalnie 2000 pozycji na wywołanie' USING ERRCODE = '22023';
  END IF;

  FOR v_poz IN SELECT * FROM jsonb_array_elements(p -> 'pozycje') LOOP
    v_tx       := NULLIF(v_poz -> 'transakcja', 'null'::jsonb);
    v_dowod_id := (v_poz ->> 'dowod_id')::uuid;
    v_tx_id    := NULL;

    IF v_tx IS NULL AND v_poz ->> 'transakcja_id' IS NULL THEN
      RAISE EXCEPTION 'Pozycja kolejki wymaga "transakcja" albo "transakcja_id"' USING ERRCODE = '22023';
    END IF;

    SELECT d.id, d.status, d.transakcja_id INTO v_dowod
    FROM budzet.transakcje_dowody d
    WHERE d.id = v_dowod_id AND d.household_id = v_hh
    FOR UPDATE;

    IF NOT FOUND OR v_dowod.status <> 'nowy' THEN
      v_pominiete := v_pominiete + 1;
      v_wyniki := v_wyniki || jsonb_build_object(
        'status', 'pominieta', 'dowod_id', v_dowod_id,
        'transakcja_id', CASE WHEN FOUND THEN v_dowod.transakcja_id END);
      CONTINUE;
    END IF;

    IF v_tx IS NOT NULL THEN
      v_tx_id := budzet.import_wstaw_transakcje(v_tx);
      v_zatwierdzone := v_zatwierdzone + 1;
      v_status := 'dodana';
    ELSE
      SELECT t.id INTO v_tx_id FROM budzet.transakcje t
      WHERE t.id = (v_poz ->> 'transakcja_id')::uuid AND t.household_id = v_hh;
      IF v_tx_id IS NULL THEN
        RAISE EXCEPTION 'Transakcja % nie istnieje w gospodarstwie', v_poz ->> 'transakcja_id'
          USING ERRCODE = '23503';
      END IF;
      v_dolaczone := v_dolaczone + 1;
      v_status := 'dolaczona';
    END IF;

    UPDATE budzet.transakcje_dowody
       SET transakcja_id = v_tx_id, status = 'zatwierdzony'
     WHERE id = v_dowod_id;

    IF v_poz ->> 'zobowiazanie_id' IS NOT NULL
       AND budzet.import_zamknij_zobowiazanie((v_poz ->> 'zobowiazanie_id')::uuid, v_tx_id) THEN
      v_polaczone := v_polaczone + 1;
    END IF;

    v_wyniki := v_wyniki || jsonb_build_object(
      'status', v_status, 'dowod_id', v_dowod_id, 'transakcja_id', v_tx_id);
  END LOOP;

  RETURN jsonb_build_object(
    'zatwierdzone', v_zatwierdzone,
    'dolaczone', v_dolaczone,
    'pominiete', v_pominiete,
    'polaczone', v_polaczone,
    'wyniki', v_wyniki
  );
END $function$
;

DROP FUNCTION IF EXISTS budzet.import_potwierdz_wydatek(uuid, date);
DROP FUNCTION IF EXISTS budzet.import_wydatek_czekajacy(uuid);
DROP INDEX IF EXISTS budzet.zobowiazania_transakcja_idx;
DROP INDEX IF EXISTS budzet.zobowiazania_id_household_uniq;
ALTER TABLE budzet.zobowiazania DROP COLUMN IF EXISTS czeka_na_bank;
