-- Gaz, woda i ścieki: schemat media, faktura i wydatek jednym zapisem (#300, epik #283).
--
-- Zasady modelu (ustalenia właściciela 2026-12-28 i 2027-01-01):
--  * Kwoty żyją tylko w budzet.transakcje. Schemat media dokłada zużycie, okres i odczyty,
--    a wydatek wskazuje przez faktury.transakcja_id. Jedna faktura = jeden wydatek, bez rat.
--  * Zapis faktury (media.zapisz_fakture) to jedna operacja: faktura, zobowiązanie i wydatek
--    albo nic. Id faktury i wydatku nadaje formularz, więc ponowienie nic nie dubluje.
--  * Wydatek z niezapłaconej faktury ma datę terminu i czeka na bank
--    (budzet.zobowiazania.czeka_na_bank). Wiersz wyciągu dołącza się do niego i poprawia datę.
--    Pilnują tego kolejka_zatwierdz i importuj_transakcje, więc działa to także dla starszej
--    wersji aplikacji, /api/v1 i skryptów, które wysyłają „nową transakcję” z zobowiazanie_id.
--  * Podkategorie Mieszkanie → Gaz, Woda i Ścieki są stałe: nie da się ich usunąć ani zmienić.
--
-- Kody błędów funkcji media: MD001 niepełne dane, MD002 dokument ma już inny wydatek,
-- MD003 wydatek potwierdzony przez bank, MD004 faktura zapisana już inaczej,
-- MD005 wydatek należy do innej faktury. Blokada podkategorii: 23001.
--
-- Krok ręczny na produkcji po wdrożeniu (przed frontem #287):
--   Supabase → Project Settings → Data API → Exposed schemas → dopisz `media` na końcu listy.
-- Rollback: supabase/rollbacks/20270102120000_media.sql.

-- Zajęta tabela ma przerwać migrację, a nie ustawić za sobą kolejkę zapytań.
SELECT set_config('lock_timeout', '5s', true);

-- ═══════════════════════════════════════════
-- 1. Zobowiązania: wydatek z faktury czeka na bank
-- ═══════════════════════════════════════════
ALTER TABLE budzet.zobowiazania ADD COLUMN czeka_na_bank boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN budzet.zobowiazania.czeka_na_bank IS
  'Wydatek (transakcja_id) powstał z faktury i nie potwierdził go jeszcze wyciąg (#300)';
-- cel klucza obcego z media.faktury: zawsze to samo gospodarstwo
CREATE UNIQUE INDEX zobowiazania_id_household_uniq ON budzet.zobowiazania (id, household_id);
CREATE INDEX zobowiazania_transakcja_idx ON budzet.zobowiazania (transakcja_id) WHERE transakcja_id IS NOT NULL;

-- Wydatek, do którego ma dołączyć wiersz z banku, zamiast tworzyć drugi; NULL = nie ma takiego.
CREATE FUNCTION budzet.import_wydatek_czekajacy(p_zobowiazanie_id uuid)
RETURNS uuid
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = budzet, public AS $$
  SELECT z.transakcja_id FROM budzet.zobowiazania z
   WHERE z.id = p_zobowiazanie_id
     AND z.household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid())
     -- Bez względu na status: radar może oznaczyć fakturę jako opłaconą albo anulowaną, a wydatek jest.
     AND z.czeka_na_bank AND z.transakcja_id IS NOT NULL
     FOR UPDATE;
$$;

-- Bank potwierdził wydatek z faktury: zobowiązanie opłacone, data z wyciągu. Kwota zostaje.
-- Dla zwykłego wydatku (nie czeka na bank) nic nie robi i zwraca false.
CREATE FUNCTION budzet.import_potwierdz_wydatek(p_transakcja_id uuid, p_data date)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = budzet, public AS $$
BEGIN
  UPDATE budzet.zobowiazania
     SET status = 'oplacone', czeka_na_bank = false
   WHERE transakcja_id = p_transakcja_id
     AND household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid())
     AND czeka_na_bank;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE budzet.transakcje SET data = p_data
   WHERE id = p_transakcja_id
     AND household_id IN (SELECT household_id FROM public.profiles WHERE id = auth.uid());
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION budzet.import_wydatek_czekajacy(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION budzet.import_potwierdz_wydatek(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION budzet.import_wydatek_czekajacy(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION budzet.import_potwierdz_wydatek(uuid, date) TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- 2. Import i kolejka: dołączenie do czekającego wydatku
-- ═══════════════════════════════════════════
-- Kontrakt bez zmian (20261025100000_kolejka_importu.sql). Nowe jest tylko to, że:
--   * „transakcja” z zobowiązaniem, którego wydatek czeka na bank, dołącza się do niego
--     (status 'dolaczona'), zamiast tworzyć drugi wydatek,
--   * dołączenie dowodu z banku do wydatku z faktury ustawia mu datę z wyciągu.
CREATE OR REPLACE FUNCTION budzet.import_zamknij_zobowiazanie(p_zobowiazanie_id uuid, p_transakcja_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'budzet', 'public'
AS $function$
BEGIN
  UPDATE budzet.zobowiazania
     SET status = 'oplacone', transakcja_id = p_transakcja_id, czeka_na_bank = false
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

    -- 2. Transakcja: nowa albo istniejąca (tryb „tylko dowody”)
    -- Wydatek z faktury czeka na ten przelew: dołączamy się, zamiast tworzyć drugi (#300)
    IF v_tx ->> 'typ' = 'Wydatek' AND v_poz ->> 'zobowiazanie_id' IS NOT NULL THEN
      v_tx_id := budzet.import_wydatek_czekajacy((v_poz ->> 'zobowiazanie_id')::uuid);
    END IF;

    IF v_tx_id IS NOT NULL THEN
      v_dolaczone := v_dolaczone + 1;
      v_status := 'dolaczona';
    ELSIF v_tx IS NOT NULL THEN
      v_tx_id := budzet.import_wstaw_transakcje(v_tx);
      v_dodane := v_dodane + 1;
      v_status := 'dodana';
    ELSIF v_poz ->> 'transakcja_id' IS NOT NULL THEN
      -- Zobowiązanie przed wydatkiem, jak przy zapisie faktury: inaczej oba zapisy się zakleszczają.
      PERFORM 1 FROM budzet.zobowiazania z
       WHERE z.household_id = v_hh AND z.transakcja_id = (v_poz ->> 'transakcja_id')::uuid
       ORDER BY z.id FOR UPDATE;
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
    --    Płatność potwierdza tylko wyciąg; dowód z maila czy Allegro niczego nie przesuwa.
    IF v_dowod_id IS NOT NULL AND v_tx_id IS NOT NULL
       AND v_dowod ->> 'zrodlo' IN ('millennium', 'pko', 'revolut', 'csv')
       AND budzet.import_potwierdz_wydatek(v_tx_id, (v_dowod ->> 'data')::date) THEN
      v_polaczone := v_polaczone + 1;
      -- Wskazane zobowiązanie bywa inne (ten sam rachunek z maila): też jest zapłacone.
      PERFORM budzet.import_zamknij_zobowiazanie((v_poz ->> 'zobowiazanie_id')::uuid, v_tx_id);
    ELSIF v_poz ->> 'zobowiazanie_id' IS NOT NULL AND v_tx_id IS NOT NULL THEN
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

    SELECT d.id, d.status, d.transakcja_id, d.data INTO v_dowod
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

    -- Wydatek z faktury czeka na ten przelew: dołączamy się, zamiast tworzyć drugi (#300)
    IF v_tx ->> 'typ' = 'Wydatek' AND v_poz ->> 'zobowiazanie_id' IS NOT NULL THEN
      v_tx_id := budzet.import_wydatek_czekajacy((v_poz ->> 'zobowiazanie_id')::uuid);
    END IF;

    IF v_tx_id IS NOT NULL THEN
      v_dolaczone := v_dolaczone + 1;
      v_status := 'dolaczona';
    ELSIF v_tx IS NOT NULL THEN
      v_tx_id := budzet.import_wstaw_transakcje(v_tx);
      v_zatwierdzone := v_zatwierdzone + 1;
      v_status := 'dodana';
    ELSE
      -- Zobowiązanie przed wydatkiem, jak przy zapisie faktury: inaczej oba zapisy się zakleszczają.
      PERFORM 1 FROM budzet.zobowiazania z
       WHERE z.household_id = v_hh AND z.transakcja_id = (v_poz ->> 'transakcja_id')::uuid
       ORDER BY z.id FOR UPDATE;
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

    IF budzet.import_potwierdz_wydatek(v_tx_id, v_dowod.data) THEN
      v_polaczone := v_polaczone + 1;
      -- Wskazane zobowiązanie bywa inne (ten sam rachunek z maila): też jest zapłacone.
      PERFORM budzet.import_zamknij_zobowiazanie((v_poz ->> 'zobowiazanie_id')::uuid, v_tx_id);
    ELSIF v_poz ->> 'zobowiazanie_id' IS NOT NULL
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

-- ═══════════════════════════════════════════
-- 3. Stałe podkategorie
-- ═══════════════════════════════════════════
-- Gospodarstwo bez żadnych kategorii dostanie je z domyślnego zestawu w aplikacji (zasiewa
-- tylko pusty słownik). Te same pozycje: migration/csv/Kategorie.csv, src/data/defaultKategorie.js.
INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria)
SELECT h.id, 'Wydatek', 'Mieszkanie', p.nazwa
  FROM public.households h CROSS JOIN (VALUES ('Gaz'), ('Woda'), ('Ścieki')) p(nazwa)
 WHERE EXISTS (SELECT 1 FROM budzet.kategorie k WHERE k.household_id = h.id)
   AND NOT EXISTS (SELECT 1 FROM budzet.kategorie k WHERE k.household_id = h.id
                     AND k.typ = 'Wydatek' AND k.kategoria = 'Mieszkanie' AND k.podkategoria = p.nazwa);

CREATE FUNCTION budzet.kategorie_straznik()
RETURNS trigger LANGUAGE plpgsql SET search_path = budzet, public AS $$
BEGIN
  -- Bez sesji (migracje, service_role przy usuwaniu gospodarstwa) blokada nie obowiązuje.
  IF auth.uid() IS NOT NULL
     AND OLD.typ = 'Wydatek' AND OLD.kategoria = 'Mieszkanie' AND OLD.podkategoria IN ('Gaz', 'Woda', 'Ścieki')
     AND (TG_OP = 'DELETE' OR (NEW.household_id, NEW.typ, NEW.kategoria, NEW.podkategoria)
                              IS DISTINCT FROM (OLD.household_id, OLD.typ, OLD.kategoria, OLD.podkategoria)) THEN
    RAISE EXCEPTION 'Podkategoria % jest stała: korzystają z niej moduły gazu oraz wody i ścieków', OLD.podkategoria
      USING ERRCODE = '23001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
REVOKE ALL ON FUNCTION budzet.kategorie_straznik() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER kategorie_straznik BEFORE DELETE OR UPDATE ON budzet.kategorie
  FOR EACH ROW EXECUTE FUNCTION budzet.kategorie_straznik();

-- ═══════════════════════════════════════════
-- 4. Schemat media: faktury i odczyty
-- ═══════════════════════════════════════════
CREATE SCHEMA IF NOT EXISTS media;
COMMENT ON SCHEMA media IS 'Gaz, woda i ścieki (#300, epik #283): faktury, odczyty liczników i koszty z wydatków';

CREATE TABLE media.faktury (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id     uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  rodzaj           text NOT NULL CHECK (rodzaj IN ('gaz', 'woda', 'scieki')),
  numer            text CHECK (btrim(numer) <> ''),
  okres_od         date NOT NULL,
  okres_do         date NOT NULL,
  typ              text NOT NULL DEFAULT 'rozliczenie' CHECK (typ IN ('rozliczenie', 'prognoza')),
  zuzycie_m3       numeric(12,3) CHECK (zuzycie_m3 >= 0),
  zuzycie_kwh      numeric(12,3) CHECK (zuzycie_kwh >= 0),
  wspolczynnik     numeric(8,4) CHECK (wspolczynnik > 0),
  uwagi            text,
  transakcja_id    uuid,
  zobowiazanie_id  uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT faktury_okres CHECK (okres_do >= okres_od),
  CONSTRAINT faktury_kwh_tylko_gaz CHECK (rodzaj = 'gaz' OR (zuzycie_kwh IS NULL AND wspolczynnik IS NULL)),
  -- Usunięcie wydatku tylko rozłącza, zużycie zostaje.
  CONSTRAINT faktury_transakcja_fkey FOREIGN KEY (transakcja_id, household_id)
    REFERENCES budzet.transakcje (id, household_id) ON DELETE SET NULL (transakcja_id),
  CONSTRAINT faktury_zobowiazanie_fkey FOREIGN KEY (zobowiazanie_id, household_id)
    REFERENCES budzet.zobowiazania (id, household_id) ON DELETE SET NULL (zobowiazanie_id),
  -- Jeden wydatek łączy się najwyżej z jedną fakturą (wiele NULL jest dozwolone).
  CONSTRAINT faktury_transakcja_uniq UNIQUE (transakcja_id)
);
CREATE UNIQUE INDEX faktury_numer_uniq ON media.faktury (household_id, rodzaj, lower(btrim(numer))) WHERE numer IS NOT NULL;
CREATE INDEX faktury_okres_idx ON media.faktury (household_id, rodzaj, okres_od);
CREATE INDEX faktury_zobowiazanie_idx ON media.faktury (zobowiazanie_id) WHERE zobowiazanie_id IS NOT NULL;
COMMENT ON TABLE media.faktury IS 'Faktury za gaz, wodę i ścieki: okres i zużycie. Kwota żyje w budzet.transakcje (transakcja_id)';
COMMENT ON COLUMN media.faktury.wspolczynnik IS 'Gaz: współczynnik konwersji m³ na kWh';

CREATE TABLE media.odczyty (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id  uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  licznik       text NOT NULL CHECK (licznik IN ('gaz', 'woda')),
  data          date NOT NULL,
  stan_m3       numeric(12,3) NOT NULL CHECK (stan_m3 >= 0),
  uwagi         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT odczyty_uniq UNIQUE (household_id, licznik, data)
);
COMMENT ON TABLE media.odczyty IS 'Odczyty gazomierza i wodomierza. Stan może spaść po wymianie licznika';

DO $$
DECLARE
  t  text;
  hh constant text := 'household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid()))';
BEGIN
  FOREACH t IN ARRAY ARRAY['faktury', 'odczyty'] LOOP
    EXECUTE format('ALTER TABLE media.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON media.%I FOR SELECT TO authenticated USING (%s)', t || '_select_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON media.%I FOR INSERT TO authenticated WITH CHECK (%s)', t || '_insert_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON media.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t || '_update_household', t, hh, hh);
    EXECUTE format('CREATE POLICY %I ON media.%I FOR DELETE TO authenticated USING (%s)', t || '_delete_household', t, hh);
  END LOOP;
END $$;

REVOKE ALL ON SCHEMA media FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA media TO authenticated, service_role;
REVOKE ALL ON media.faktury, media.odczyty FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON media.faktury, media.odczyty TO authenticated, service_role;

-- Wydatek usunięto, a bank utworzył go ponownie (albo zobowiązanie zamknął radar): faktura
-- wskazująca to zobowiązanie dostaje ten wydatek.
CREATE FUNCTION media.faktura_za_zobowiazaniem()
RETURNS trigger LANGUAGE plpgsql SET search_path = media, budzet, public AS $$
BEGIN
  UPDATE media.faktury f SET transakcja_id = NEW.transakcja_id
   WHERE f.zobowiazanie_id = NEW.id AND f.transakcja_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM media.faktury x WHERE x.transakcja_id = NEW.transakcja_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION media.faktura_za_zobowiazaniem() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER zobowiazania_faktura_media AFTER UPDATE OF transakcja_id ON budzet.zobowiazania
  FOR EACH ROW WHEN (NEW.transakcja_id IS NOT NULL AND NEW.transakcja_id IS DISTINCT FROM OLD.transakcja_id)
  EXECUTE FUNCTION media.faktura_za_zobowiazaniem();

-- ═══════════════════════════════════════════
-- 5. Funkcje pomocnicze
-- ═══════════════════════════════════════════
CREATE FUNCTION media.podkategoria(p_rodzaj text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS
$$ SELECT CASE p_rodzaj WHEN 'gaz' THEN 'Gaz' WHEN 'woda' THEN 'Woda' WHEN 'scieki' THEN 'Ścieki' END $$;

CREATE FUNCTION media.rodzaj_wydatku(p_kategoria text, p_podkategoria text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS
$$ SELECT CASE WHEN p_kategoria = 'Mieszkanie' THEN
     CASE p_podkategoria WHEN 'Gaz' THEN 'gaz' WHEN 'Woda' THEN 'woda' WHEN 'Ścieki' THEN 'scieki' END END $$;

-- Udział w kwocie, zaokrąglony jak udzialWGroszach() w src/lib/odciski.js (pół grosza w górę).
CREATE FUNCTION media.kwota_udzialu(p_kwota numeric, p_udzial text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS
$$ SELECT CASE WHEN p_udzial IS NULL THEN round(p_kwota, 2)
     ELSE round(floor((round(p_kwota * 100) * split_part(p_udzial, '/', 1)::numeric * 2 + split_part(p_udzial, '/', 2)::numeric)
                      / (2 * split_part(p_udzial, '/', 2)::numeric)) / 100, 2) END $$;

-- Numer dokumentu bez znaków rozdzielających, do szukania w opisie.
CREATE FUNCTION media.sam_numer(p_tekst text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS
$$ SELECT regexp_replace(upper(coalesce(p_tekst, '')), '[^[:alnum:]]', '', 'g') $$;

CREATE FUNCTION media.potwierdzony_przez_bank(p_transakcja_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = budzet, public AS
$$ SELECT EXISTS (SELECT 1 FROM budzet.transakcje_dowody d
                   WHERE d.transakcja_id = p_transakcja_id AND d.zrodlo IN ('millennium', 'pko', 'revolut', 'csv')) $$;

CREATE FUNCTION media.moje_gospodarstwo() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE v_hh uuid;
BEGIN
  SELECT household_id INTO v_hh FROM public.profiles WHERE id = auth.uid();
  IF v_hh IS NULL THEN
    RAISE EXCEPTION 'Brak gospodarstwa dla bieżącego użytkownika' USING ERRCODE = '42501';
  END IF;
  RETURN v_hh;
END $$;

-- Kolejność blokad jak w kolejka_zatwierdz: zobowiązanie przed fakturą i wydatkiem. Odwrotna
-- dawała zakleszczenie, gdy jedno urządzenie poprawia fakturę, a drugie rozlicza jej przelew.
CREATE FUNCTION media.zablokuj_zobowiazania(p_faktura_id uuid, p_transakcja_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = media, budzet, public AS $$
BEGIN
  PERFORM 1 FROM budzet.zobowiazania z
   WHERE z.household_id = media.moje_gospodarstwo()
     AND (z.transakcja_id = p_transakcja_id
          OR EXISTS (SELECT 1 FROM media.faktury f WHERE f.id = p_faktura_id AND z.id = f.zobowiazanie_id)
          OR EXISTS (SELECT 1 FROM media.faktury f WHERE f.id = p_faktura_id AND z.transakcja_id = f.transakcja_id))
   ORDER BY z.id FOR UPDATE OF z;
END $$;

-- ═══════════════════════════════════════════
-- 6. RPC: kandydaci_wydatku
-- ═══════════════════════════════════════════
-- Czy wydatek za tę fakturę już jest? Formularz pyta przed zapisem: jeden pasujący = propozycja
-- połączenia, kilku = wybór, żaden = nowy. Samo nic się nie łączy. Pasuje kwota pełna albo udział
-- w oknie płatności, a wydatek z numerem faktury w opisie także przy innej kwocie i dacie. Wydatek
-- innego rodzaju (woda zamiast ścieków) odpada, chyba że ma w opisie ten numer.
CREATE FUNCTION media.kandydaci_wydatku(
  p_rodzaj text, p_kwota_pelna numeric, p_udzial text DEFAULT NULL,
  p_data_wystawienia date DEFAULT NULL, p_termin date DEFAULT NULL, p_numer text DEFAULT NULL)
RETURNS TABLE (id uuid, data date, kwota numeric, kwota_pelna numeric, kategoria text, podkategoria text,
               komentarz text, numer_w_opisie boolean, potwierdzony boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = media, budzet, public AS $$
  WITH t AS (
    SELECT tr.*,
           length(media.sam_numer(p_numer)) >= 5
             AND strpos(media.sam_numer(tr.komentarz), media.sam_numer(p_numer)) > 0 AS z_numerem,
           media.rodzaj_wydatku(tr.kategoria, tr.podkategoria) AS rodzaj
      FROM budzet.transakcje tr
     WHERE tr.household_id = media.moje_gospodarstwo()
       AND tr.typ = 'Wydatek'
       AND NOT EXISTS (SELECT 1 FROM media.faktury f WHERE f.transakcja_id = tr.id)
  )
  SELECT t.id, t.data, t.kwota, t.kwota_pelna, t.kategoria, t.podkategoria, t.komentarz,
         t.z_numerem, media.potwierdzony_przez_bank(t.id)
    FROM t
   WHERE t.z_numerem
      OR ((t.rodzaj IS NULL OR t.rodzaj = p_rodzaj)
          AND t.data BETWEEN COALESCE(p_data_wystawienia, p_termin - 30)
                         AND COALESCE(p_termin, p_data_wystawienia + 30) + 10
          AND (round(p_kwota_pelna, 2) IN (t.kwota, t.kwota_pelna)
               OR (p_udzial IS NOT NULL AND t.kwota = media.kwota_udzialu(p_kwota_pelna, p_udzial))))
   ORDER BY t.z_numerem DESC, (t.rodzaj = p_rodzaj) DESC NULLS LAST, t.data, t.id;
$$;

-- ═══════════════════════════════════════════
-- 7. RPC: polacz_fakture — wydatek i zobowiązanie faktury
-- ═══════════════════════════════════════════
-- p_wydatek = {
--   "tryb": "nowy"        — utwórz wydatek o podanym "id" (przy ponowieniu: uaktualnij go)
--           "istniejacy"  — połącz z wydatkiem "id"; jego kwota i data się nie zmieniają
--   "id": uuid, "kwota_pelna", "udzial"?, "osoba", "termin", "data_wystawienia"?, "kontrahent",
--   "bez_banku"?: true — wyciągu nie będzie (gotówka albo przelew już kiedyś rozliczony)
-- }
-- Opisuje cały stan, więc przy poprawce trzeba podać wszystkie pola.
CREATE FUNCTION media.polacz_fakture(p_faktura_id uuid, p_wydatek jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = media, budzet, public AS $$
DECLARE
  v_hh          uuid := media.moje_gospodarstwo();
  v_tryb        text := p_wydatek ->> 'tryb';
  v_tx_id       uuid := (p_wydatek ->> 'id')::uuid;
  v_pelna       numeric := round((p_wydatek ->> 'kwota_pelna')::numeric, 2);
  v_udzial      text := NULLIF(p_wydatek ->> 'udzial', '');
  v_termin      date := (p_wydatek ->> 'termin')::date;
  v_wystawienie date := (p_wydatek ->> 'data_wystawienia')::date;
  v_osoba       text := NULLIF(btrim(p_wydatek ->> 'osoba'), '');
  v_kontrahent  text := NULLIF(lower(btrim(p_wydatek ->> 'kontrahent')), '');
  v_dokument    text;
  v_komentarz   text;
  v_f           media.faktury;
  v_t           budzet.transakcje;
  v_z           budzet.zobowiazania;
  v_inne        budzet.zobowiazania;
  v_bez_banku   boolean := COALESCE((p_wydatek ->> 'bez_banku')::boolean, false);
  v_bank        boolean := false;
BEGIN
  IF v_tryb IS NULL OR v_tryb NOT IN ('nowy', 'istniejacy') OR v_tx_id IS NULL THEN
    RAISE EXCEPTION 'Wydatek wymaga pól tryb (nowy, istniejacy) i id' USING ERRCODE = 'MD001';
  END IF;
  IF v_udzial IS NOT NULL AND (v_udzial !~ '^[1-9][0-9]{0,3}/[1-9][0-9]{0,3}$'
      OR split_part(v_udzial, '/', 1)::int > split_part(v_udzial, '/', 2)::int) THEN
    RAISE EXCEPTION 'Udział musi być ułamkiem nie większym niż 1, np. 1/2' USING ERRCODE = 'MD001';
  END IF;

  PERFORM media.zablokuj_zobowiazania(p_faktura_id, v_tx_id);
  SELECT * INTO v_f FROM media.faktury WHERE id = p_faktura_id AND household_id = v_hh FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faktura nie istnieje' USING ERRCODE = 'P0002';
  END IF;
  IF v_f.transakcja_id IS DISTINCT FROM v_tx_id AND v_f.transakcja_id IS NOT NULL THEN
    RAISE EXCEPTION 'Faktura ma już inny wydatek' USING ERRCODE = 'MD004', DETAIL = v_f.transakcja_id::text;
  END IF;
  v_dokument := COALESCE(btrim(v_f.numer), 'bez numeru ' || v_f.id);

  SELECT * INTO v_t FROM budzet.transakcje WHERE id = v_tx_id AND household_id = v_hh FOR UPDATE;

  IF v_tryb = 'istniejacy' THEN
    IF v_t.id IS NULL OR v_t.typ <> 'Wydatek' THEN
      RAISE EXCEPTION 'Wydatek nie istnieje' USING ERRCODE = '23503';
    END IF;
    IF EXISTS (SELECT 1 FROM media.faktury WHERE transakcja_id = v_tx_id AND id <> v_f.id) THEN
      RAISE EXCEPTION 'Wydatek należy już do innej faktury' USING ERRCODE = 'MD005';
    END IF;
    v_bank := media.potwierdzony_przez_bank(v_tx_id);
    -- Wydatek wpisany już po podziale: dopisujemy pełną kwotę, z której liczy się cena.
    IF v_t.kwota_pelna IS NULL AND v_udzial IS NOT NULL AND v_t.kwota = media.kwota_udzialu(v_pelna, v_udzial) THEN
      UPDATE budzet.transakcje SET kwota_pelna = v_pelna, udzial = v_udzial WHERE id = v_tx_id;
    END IF;
    v_termin := COALESCE(v_termin, v_t.data);
  ELSE
    IF v_pelna IS NULL OR v_pelna <= 0 OR v_osoba IS NULL OR v_termin IS NULL OR v_kontrahent IS NULL THEN
      RAISE EXCEPTION 'Nowy wydatek wymaga kwoty większej od zera, osoby, terminu i sprzedawcy' USING ERRCODE = 'MD001';
    END IF;
    v_komentarz := 'Faktura ' || COALESCE(btrim(v_f.numer) || ', ', 'za ') || lower(media.podkategoria(v_f.rodzaj))
      || CASE WHEN v_udzial IS NULL THEN ''
              ELSE ' [udział ' || v_udzial || ' z ' || replace(v_pelna::text, '.', ',') || ' zł]' END;
    IF v_t.id IS NULL THEN
      INSERT INTO budzet.transakcje
        (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz, kwota_pelna, udzial, created_by)
      VALUES (v_tx_id, v_hh, v_termin, 'Wydatek', media.kwota_udzialu(v_pelna, v_udzial), 'Mieszkanie',
              media.podkategoria(v_f.rodzaj), v_osoba, v_komentarz,
              CASE WHEN v_udzial IS NOT NULL THEN v_pelna END, v_udzial, auth.uid());
    ELSIF v_f.transakcja_id IS NULL THEN
      RAISE EXCEPTION 'Wydatek o tym id już istnieje i nie należy do tej faktury' USING ERRCODE = 'MD004';
    ELSE
      -- Ponowienie albo poprawka. Po potwierdzeniu kwotę i datę wyznacza bank: kwotę można
      -- zmienić już tylko na tę z wyciągu.
      v_bank := media.potwierdzony_przez_bank(v_tx_id);
      IF v_bank AND COALESCE(v_t.kwota_pelna, v_t.kwota) <> v_pelna
         AND NOT EXISTS (SELECT 1 FROM budzet.transakcje_dowody d WHERE d.transakcja_id = v_tx_id
                          AND d.zrodlo IN ('millennium', 'pko', 'revolut', 'csv') AND abs(d.kwota_pelna) = v_pelna) THEN
        RAISE EXCEPTION 'Wydatek potwierdził już bank, kwoty nie da się zmienić' USING ERRCODE = 'MD003';
      END IF;
      UPDATE budzet.transakcje
         SET data = CASE WHEN v_bank THEN v_t.data ELSE v_termin END,
             kwota = media.kwota_udzialu(v_pelna, v_udzial),
             kwota_pelna = CASE WHEN v_udzial IS NOT NULL THEN v_pelna END, udzial = v_udzial,
             podkategoria = CASE WHEN media.rodzaj_wydatku(v_t.kategoria, v_t.podkategoria) IS NULL
                                 THEN v_t.podkategoria ELSE media.podkategoria(v_f.rodzaj) END,
             osoba = v_osoba,
             -- Komentarza zmienionego ręcznie w Miesiącu nie nadpisujemy.
             komentarz = CASE WHEN v_t.komentarz LIKE 'Faktura %' THEN v_komentarz ELSE v_t.komentarz END
       WHERE id = v_tx_id;
    END IF;
  END IF;

  -- Zobowiązanie: po nim wyciąg znajdzie ten wydatek, a radar Gmail nie doda faktury drugi raz.
  SELECT * INTO v_z FROM budzet.zobowiazania
   WHERE household_id = v_hh AND (id = v_f.zobowiazanie_id OR transakcja_id = v_tx_id)
   ORDER BY (id = v_f.zobowiazanie_id) DESC NULLS LAST, created_at, id LIMIT 1 FOR UPDATE;
  IF v_kontrahent IS NOT NULL THEN
    SELECT * INTO v_inne FROM budzet.zobowiazania
     WHERE household_id = v_hh AND kontrahent = v_kontrahent AND dokument = v_dokument
       AND id IS DISTINCT FROM v_z.id FOR UPDATE;
  END IF;
  IF v_inne.id IS NOT NULL AND (v_z.id IS NULL OR v_inne.transakcja_id IS NULL OR v_inne.transakcja_id = v_tx_id) THEN
    -- Właściwy dokument już jest, np. z radaru, a faktura miała dotąd inny numer albo sprzedawcę:
    -- przejmujemy go, bo dwa zobowiązania za jeden rachunek dałyby dwa wydatki.
    IF v_z.id IS NOT NULL THEN
      UPDATE media.faktury SET zobowiazanie_id = v_inne.id WHERE id = v_f.id;
      IF v_z.gmail_thread IS NULL AND v_z.id = v_f.zobowiazanie_id THEN
        DELETE FROM budzet.zobowiazania WHERE id = v_z.id;
      ELSE
        UPDATE budzet.zobowiazania SET transakcja_id = NULL, czeka_na_bank = false WHERE id = v_z.id;
      END IF;
      v_f.zobowiazanie_id := v_inne.id;
    END IF;
    v_z := v_inne;
  ELSIF v_inne.id IS NOT NULL AND v_inne.transakcja_id <> v_tx_id THEN
    RAISE EXCEPTION 'Ten dokument ma już wydatek' USING ERRCODE = 'MD002', DETAIL = v_inne.transakcja_id::text;
  END IF;
  IF v_z.transakcja_id IS NOT NULL AND v_z.transakcja_id <> v_tx_id THEN
    RAISE EXCEPTION 'Ten dokument ma już wydatek' USING ERRCODE = 'MD002', DETAIL = v_z.transakcja_id::text;
  END IF;

  IF v_z.id IS NOT NULL THEN
    UPDATE budzet.zobowiazania
       SET transakcja_id = v_tx_id, czeka_na_bank = NOT (v_bank OR v_bez_banku),
           status = CASE WHEN v_bank OR v_bez_banku THEN 'oplacone' WHEN status = 'anulowane' THEN 'otwarte' ELSE status END,
           -- Dokument i sprzedawcę poprawiamy tylko we własnym zobowiązaniu, nie w tym z maila.
           kontrahent = CASE WHEN gmail_thread IS NULL THEN COALESCE(v_kontrahent, kontrahent) ELSE kontrahent END,
           dokument = CASE WHEN gmail_thread IS NULL AND id = v_f.zobowiazanie_id THEN v_dokument ELSE dokument END,
           kwota_pelna = COALESCE(v_pelna, kwota_pelna),
           -- Gdyby wydatek usunięto, wyciąg odtworzy go z tych pól, więc mają być takie jak w fakturze.
           udzial = CASE WHEN v_tryb = 'nowy' THEN v_udzial ELSE COALESCE(v_udzial, udzial) END,
           kategoria = 'Mieszkanie', podkategoria = media.podkategoria(v_f.rodzaj),
           data_wystawienia = COALESCE(v_wystawienie, data_wystawienia), termin = COALESCE((p_wydatek ->> 'termin')::date, termin, v_termin)
     WHERE id = v_z.id;
  ELSIF v_kontrahent IS NOT NULL THEN
    INSERT INTO budzet.zobowiazania
      (household_id, kontrahent, dokument, kwota_pelna, data_wystawienia, termin, kategoria, podkategoria, udzial,
       status, transakcja_id, czeka_na_bank)
    VALUES (v_hh, v_kontrahent, v_dokument,
            COALESCE(v_pelna, (SELECT COALESCE(t.kwota_pelna, t.kwota) FROM budzet.transakcje t WHERE t.id = v_tx_id)),
            v_wystawienie, v_termin, 'Mieszkanie', media.podkategoria(v_f.rodzaj), v_udzial,
            CASE WHEN v_bank OR v_bez_banku THEN 'oplacone' ELSE 'otwarte' END, v_tx_id, NOT (v_bank OR v_bez_banku))
    RETURNING * INTO v_z;
  ELSIF NOT (v_bank OR v_bez_banku) THEN
    -- Bez zobowiązania wyciąg nie znalazłby tego wydatku i utworzył drugi.
    RAISE EXCEPTION 'Wydatek, którego nie potwierdził bank, wymaga sprzedawcy' USING ERRCODE = 'MD001';
  END IF;

  UPDATE media.faktury SET transakcja_id = v_tx_id, zobowiazanie_id = v_z.id WHERE id = v_f.id;
  RETURN jsonb_build_object('faktura_id', v_f.id, 'transakcja_id', v_tx_id, 'zobowiazanie_id', v_z.id,
                            'czeka_na_bank', v_z.id IS NOT NULL AND NOT (v_bank OR v_bez_banku));
END $$;

-- ═══════════════════════════════════════════
-- 8. RPC: zapisz_fakture
-- ═══════════════════════════════════════════
-- p = { id, rodzaj, numer?, okres_od, okres_do, typ?, zuzycie_m3?, zuzycie_kwh?, wspolczynnik?, uwagi?,
--       wydatek: {…} jak w polacz_fakture | null — null zapisuje samą fakturę i nie rusza połączenia }
-- To samo id = ta sama faktura, więc zapis można ponowić po zerwanym połączeniu, także z poprawkami.
CREATE FUNCTION media.zapisz_fakture(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = media, budzet, public AS $$
DECLARE
  v_hh uuid := media.moje_gospodarstwo();
  v_id uuid := (p ->> 'id')::uuid;
  v_f  media.faktury;
BEGIN
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Faktura wymaga id' USING ERRCODE = 'MD001';
  END IF;
  PERFORM media.zablokuj_zobowiazania(v_id, (p #>> '{wydatek,id}')::uuid);
  v_f := jsonb_populate_record(NULL::media.faktury,
    p - ARRAY['household_id', 'transakcja_id', 'zobowiazanie_id', 'created_at', 'wydatek']);

  INSERT INTO media.faktury (id, household_id, rodzaj, numer, okres_od, okres_do, typ, zuzycie_m3, zuzycie_kwh, wspolczynnik, uwagi)
  VALUES (v_id, v_hh, v_f.rodzaj, NULLIF(btrim(v_f.numer), ''), v_f.okres_od, v_f.okres_do, COALESCE(v_f.typ, 'rozliczenie'),
          v_f.zuzycie_m3, v_f.zuzycie_kwh, v_f.wspolczynnik, NULLIF(btrim(v_f.uwagi), ''))
  ON CONFLICT (id) DO UPDATE
    SET rodzaj = EXCLUDED.rodzaj, numer = EXCLUDED.numer, okres_od = EXCLUDED.okres_od, okres_do = EXCLUDED.okres_do,
        typ = EXCLUDED.typ, zuzycie_m3 = EXCLUDED.zuzycie_m3, zuzycie_kwh = EXCLUDED.zuzycie_kwh,
        wspolczynnik = EXCLUDED.wspolczynnik, uwagi = EXCLUDED.uwagi
  RETURNING * INTO v_f;

  IF NULLIF(p -> 'wydatek', 'null'::jsonb) IS NOT NULL THEN
    RETURN media.polacz_fakture(v_id, p -> 'wydatek');
  END IF;
  RETURN jsonb_build_object('faktura_id', v_id, 'transakcja_id', v_f.transakcja_id, 'zobowiazanie_id', v_f.zobowiazanie_id,
    'czeka_na_bank', EXISTS (SELECT 1 FROM budzet.zobowiazania z WHERE z.id = v_f.zobowiazanie_id AND z.czeka_na_bank));
END $$;

-- ═══════════════════════════════════════════
-- 9. RPC: rozlacz_fakture, usun_fakture
-- ═══════════════════════════════════════════
-- Wydatek zostaje i nadal czeka na bank, więc wyciąg dołączy się do niego, a nie utworzy drugi.
CREATE FUNCTION media.rozlacz_fakture(p_faktura_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = media, public AS $$
BEGIN
  UPDATE media.faktury SET transakcja_id = NULL, zobowiazanie_id = NULL
   WHERE id = p_faktura_id AND household_id = media.moje_gospodarstwo();
  RETURN FOUND;
END $$;

-- p_usun_wydatek: razem z wydatkiem. Wydatku potwierdzonego przez bank nie usuwa (MD003).
-- Zwraca false, gdy faktury już nie ma (ponowienie).
CREATE FUNCTION media.usun_fakture(p_faktura_id uuid, p_usun_wydatek boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = media, budzet, public AS $$
DECLARE
  v_hh uuid := media.moje_gospodarstwo();
  v_f  media.faktury;
BEGIN
  PERFORM media.zablokuj_zobowiazania(p_faktura_id, NULL);
  SELECT * INTO v_f FROM media.faktury WHERE id = p_faktura_id AND household_id = v_hh FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_usun_wydatek AND v_f.transakcja_id IS NOT NULL THEN
    PERFORM 1 FROM budzet.transakcje WHERE id = v_f.transakcja_id FOR UPDATE;
    IF media.potwierdzony_przez_bank(v_f.transakcja_id) THEN
      RAISE EXCEPTION 'Wydatek potwierdził już bank, więc zostaje' USING ERRCODE = 'MD003';
    END IF;
    -- Zobowiązanie z maila zostaje otwarte: to osobny ślad, że jest co zapłacić.
    UPDATE budzet.zobowiazania
       SET czeka_na_bank = false, transakcja_id = NULL,
           status = CASE WHEN gmail_thread IS NULL THEN 'anulowane' ELSE 'otwarte' END
     WHERE transakcja_id = v_f.transakcja_id AND household_id = v_hh;
    DELETE FROM media.faktury WHERE id = v_f.id;
    DELETE FROM budzet.transakcje WHERE id = v_f.transakcja_id AND household_id = v_hh;
  ELSE
    DELETE FROM media.faktury WHERE id = v_f.id;
  END IF;
  RETURN true;
END $$;

-- ═══════════════════════════════════════════
-- 10. v_koszty_miesieczne: koszty z wydatków, każdy raz
-- ═══════════════════════════════════════════
-- Wydatek z podkategorii modułu albo połączony z jego fakturą. Połączenie ma pierwszeństwo:
-- wydatek z „Wody” przy fakturze za ścieki liczy się tylko do ścieków.
CREATE VIEW media.v_koszty_miesieczne WITH (security_invoker = true) AS
SELECT tr.household_id,
       r.rodzaj,
       date_trunc('month', tr.data)::date AS miesiac,
       round(sum(tr.kwota), 2) AS koszt,
       count(*)::int AS liczba_wydatkow,
       (count(*) FILTER (WHERE f.id IS NULL))::int AS wydatki_bez_faktury,
       (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM budzet.zobowiazania z
                                        WHERE z.transakcja_id = tr.id AND z.czeka_na_bank)))::int AS czekaja_na_bank
  FROM budzet.transakcje tr
  LEFT JOIN media.faktury f ON f.transakcja_id = tr.id AND f.household_id = tr.household_id
 CROSS JOIN LATERAL (SELECT COALESCE(f.rodzaj, media.rodzaj_wydatku(tr.kategoria, tr.podkategoria)) AS rodzaj) r
 WHERE tr.typ = 'Wydatek' AND r.rodzaj IS NOT NULL
 GROUP BY tr.household_id, r.rodzaj, date_trunc('month', tr.data)::date;
COMMENT ON VIEW media.v_koszty_miesieczne IS 'Koszt gazu, wody i ścieków po miesiącach, wyłącznie z budzet.transakcje';
REVOKE ALL ON media.v_koszty_miesieczne FROM PUBLIC, anon;
GRANT SELECT ON media.v_koszty_miesieczne TO authenticated, service_role;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA media FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION media.podkategoria(text), media.rodzaj_wydatku(text, text), media.kwota_udzialu(numeric, text),
  media.sam_numer(text), media.potwierdzony_przez_bank(uuid), media.moje_gospodarstwo(),
  media.zablokuj_zobowiazania(uuid, uuid), media.kandydaci_wydatku(text, numeric, text, date, date, text), media.polacz_fakture(uuid, jsonb),
  media.zapisz_fakture(jsonb), media.rozlacz_fakture(uuid), media.usun_fakture(uuid, boolean)
  TO authenticated, service_role;
