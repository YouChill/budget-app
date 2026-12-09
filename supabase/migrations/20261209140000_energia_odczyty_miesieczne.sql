-- Miesięczne odczyty sprzed eLicznika (#166, epik #172): pobór, produkcja PV
-- i oddanie za lata 2019 – 03.2022 przepisane z arkusza. Model zwrotu (#169)
-- liczy z tej tabeli lata, dla których nie ma danych godzinowych.
--
-- Wzorzec jak 20261209130000_schemat_energia.sql: household_id → households
-- ON DELETE CASCADE, RLS po household_id z profiles z (SELECT auth.uid()),
-- polityki TO authenticated, jawne GRANT. Rollback:
-- supabase/rollbacks/20261209140000_energia_odczyty_miesieczne.sql.

CREATE TABLE IF NOT EXISTS energia.odczyty_miesieczne (
  household_id    uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  miesiac         date NOT NULL,
  pobor_kwh       numeric(9,1) CHECK (pobor_kwh >= 0),
  produkcja_kwh   numeric(9,1) CHECK (produkcja_kwh >= 0),
  oddanie_kwh     numeric(9,1) CHECK (oddanie_kwh >= 0),
  uwagi           text,
  zaktualizowano  timestamptz DEFAULT now(),
  -- klucz naturalny pod idempotentny upsert importu
  PRIMARY KEY (household_id, miesiac),
  CONSTRAINT odczyty_miesieczne_pierwszy_dzien CHECK (extract(day FROM miesiac) = 1)
);
COMMENT ON TABLE energia.odczyty_miesieczne IS 'Miesięczne sumy kWh sprzed danych godzinowych (arkusz, 2019 – 03.2022)';
COMMENT ON COLUMN energia.odczyty_miesieczne.miesiac IS 'Pierwszy dzień miesiąca';
COMMENT ON COLUMN energia.odczyty_miesieczne.pobor_kwh IS 'Pobór z sieci w miesiącu; NULL = brak odczytu (nie 0)';
COMMENT ON COLUMN energia.odczyty_miesieczne.produkcja_kwh IS 'Produkcja PV w miesiącu; NULL = brak odczytu (nie 0)';
COMMENT ON COLUMN energia.odczyty_miesieczne.oddanie_kwh IS 'Oddanie do sieci w miesiącu; NULL = brak odczytu (nie 0)';

-- funkcja energia.ustaw_zaktualizowano() z 20261209130000
DROP TRIGGER IF EXISTS odczyty_miesieczne_zaktualizowano ON energia.odczyty_miesieczne;
CREATE TRIGGER odczyty_miesieczne_zaktualizowano BEFORE UPDATE ON energia.odczyty_miesieczne
  FOR EACH ROW EXECUTE FUNCTION energia.ustaw_zaktualizowano();

ALTER TABLE energia.odczyty_miesieczne ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS odczyty_miesieczne_select_household ON energia.odczyty_miesieczne;
DROP POLICY IF EXISTS odczyty_miesieczne_insert_household ON energia.odczyty_miesieczne;
DROP POLICY IF EXISTS odczyty_miesieczne_update_household ON energia.odczyty_miesieczne;
DROP POLICY IF EXISTS odczyty_miesieczne_delete_household ON energia.odczyty_miesieczne;
CREATE POLICY odczyty_miesieczne_select_household ON energia.odczyty_miesieczne FOR SELECT TO authenticated
  USING (household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid())));
CREATE POLICY odczyty_miesieczne_insert_household ON energia.odczyty_miesieczne FOR INSERT TO authenticated
  WITH CHECK (household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid())));
CREATE POLICY odczyty_miesieczne_update_household ON energia.odczyty_miesieczne FOR UPDATE TO authenticated
  USING (household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid())))
  WITH CHECK (household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid())));
CREATE POLICY odczyty_miesieczne_delete_household ON energia.odczyty_miesieczne FOR DELETE TO authenticated
  USING (household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid())));

REVOKE ALL ON energia.odczyty_miesieczne FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON energia.odczyty_miesieczne TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- Faktury bez numeru — klucz naturalny (decyzja właściciela 2026-12-09)
-- ═══════════════════════════════════════════
-- Dokumenty z numerem: UNIQUE (household_id, numer) z #165. Bez numeru:
-- (typ, data wystawienia, okres); okres_od/okres_do bywają NULL → NULLS NOT DISTINCT.
-- Zabezpieczenie przed duplikatem: import (scripts/energia) szuka dokumentu po
-- tym kluczu i robi PATCH albo POST — upsert PostgREST nie poda predykatu
-- WHERE, a bez niego ON CONFLICT nie trafia w indeks częściowy.
-- W SQL: ON CONFLICT (household_id, typ, data_wystawienia, okres_od, okres_do)
--        WHERE numer IS NULL DO UPDATE …
CREATE UNIQUE INDEX IF NOT EXISTS faktury_bez_numeru_uniq
  ON energia.faktury (household_id, typ, data_wystawienia, okres_od, okres_do) NULLS NOT DISTINCT
  WHERE numer IS NULL;
