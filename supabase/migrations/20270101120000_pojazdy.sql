-- Paliwo: schemat pojazdy z autami, tankowaniami i widokami spalania (#288, epik #283).
--
-- Zasady modelu (ustalenia właściciela 2026-12-26 / 2026-12-29):
--  * Kwoty wydatków żyją wyłącznie w budzet.transakcje. Ten schemat dokłada auta,
--    litry i przebiegi oraz wskazuje wydatek przez transakcja_id.
--  * kwota_paragonu służy do późniejszego parowania z wydatkiem (#290) oraz — dopiero
--    po spięciu transakcja_id — do kosztu kilometra (żeby inne zakupy na stacji nie
--    zawyżały zł/km). Nigdy nie wchodzi do sum wydatków.
--  * Spalanie l/100 km liczy się wyłącznie od pełna do pełna (między tankowaniami
--    z do_pelna = true i wpisanym przebieg_km). Tankowania częściowe i bez przebiegu
--    wchodzą litrami do najbliższego kolejnego domknięcia do pełna.
--  * pominieto_poprzednie = true na dowolnym wpisie wewnątrz odcinka przerywa ten
--    odcinek (spalanie i koszt km są NULL), a następne tankowanie do pełna z przebiegiem
--    otwiera nowy, czysty pomiar.
--
-- Krok ręczny na produkcji po wdrożeniu tej migracji (przed wdrożeniem frontu #289):
--   Supabase → Project Settings → Data API → Exposed schemas → dopisz `pojazdy`
--   na końcu listy (`public` musi zostać pierwszy).
-- Rollback: supabase/rollbacks/20270101120000_pojazdy.sql.

CREATE SCHEMA IF NOT EXISTS pojazdy;
COMMENT ON SCHEMA pojazdy IS 'Moduł Paliwo (#288, epik #283): auta, tankowania, spalanie od pełna do pełna i sumy miesięczne';

-- ═══════════════════════════════════════════
-- 1. Auta
-- ═══════════════════════════════════════════
CREATE TABLE pojazdy.auta (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id  uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  nazwa         text NOT NULL CHECK (btrim(nazwa) <> ''),
  paliwo        text NOT NULL DEFAULT 'benzyna'
                CHECK (paliwo IN ('benzyna', 'diesel', 'lpg', 'inne')),
  aktywne_od    date,
  aktywne_do    date,
  kolejnosc     integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auta_okres CHECK (aktywne_do IS NULL OR aktywne_od IS NULL OR aktywne_do >= aktywne_od),
  -- cel klucza obcego z tankowań: auto i tankowanie zawsze z tego samego gospodarstwa
  CONSTRAINT auta_id_household UNIQUE (id, household_id)
);
CREATE INDEX auta_household_idx ON pojazdy.auta (household_id, kolejnosc);
-- Dwa aktywne auta o tej samej nazwie byłyby nie do odróżnienia; po zamknięciu nazwa wraca do puli.
CREATE UNIQUE INDEX auta_nazwa_aktywne_uniq
  ON pojazdy.auta (household_id, lower(btrim(nazwa))) WHERE aktywne_do IS NULL;

COMMENT ON TABLE pojazdy.auta IS 'Auta gospodarstwa. Bez numerów rejestracyjnych i VIN';
COMMENT ON COLUMN pojazdy.auta.paliwo IS 'Rodzaj paliwa auta (domyślnie benzyna)';
COMMENT ON COLUMN pojazdy.auta.aktywne_do IS 'Data zakończenia używania auta; NULL = auto aktywne';

-- ═══════════════════════════════════════════
-- 2. Tankowania
-- ═══════════════════════════════════════════
CREATE TABLE pojazdy.tankowania (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id         uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  auto_id              uuid NOT NULL,
  data                 date NOT NULL,
  litry                numeric(7,2) NOT NULL CHECK (litry > 0),
  przebieg_km          integer CHECK (przebieg_km > 0),
  do_pelna             boolean NOT NULL DEFAULT true,
  pominieto_poprzednie boolean NOT NULL DEFAULT false,
  kwota_paragonu       numeric(10,2) CHECK (kwota_paragonu > 0),
  transakcja_id        uuid,
  uwagi                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  -- Bez CASCADE: auta z historią tankowań nie da się usunąć, można ustawić aktywne_do.
  CONSTRAINT tankowania_auto_fkey FOREIGN KEY (auto_id, household_id)
    REFERENCES pojazdy.auta (id, household_id),
  -- Usunięcie wydatku z budzet.transakcje tylko rozpina parę, nie kasuje tankowania.
  CONSTRAINT tankowania_transakcja_fkey FOREIGN KEY (transakcja_id, household_id)
    REFERENCES budzet.transakcje (id, household_id) ON DELETE SET NULL (transakcja_id),
  -- Jeden wydatek łączy się najwyżej z jednym tankowaniem (wiele NULL jest dozwolone).
  CONSTRAINT tankowania_transakcja_uniq UNIQUE (transakcja_id)
);
CREATE INDEX tankowania_household_data_idx ON pojazdy.tankowania (household_id, data DESC);
CREATE INDEX tankowania_auto_porzadek_idx ON pojazdy.tankowania (household_id, auto_id, data, created_at);

COMMENT ON TABLE pojazdy.tankowania IS 'Tankowania aut gospodarstwa. Kwota wydatku żyje w budzet.transakcje (transakcja_id)';
COMMENT ON COLUMN pojazdy.tankowania.kwota_paragonu IS
  'Kwota paliwa z paragonu: tylko do dopasowania wydatku i kosztu km po spięciu transakcja_id; nie wchodzi do sum wydatków';
COMMENT ON COLUMN pojazdy.tankowania.pominieto_poprzednie IS
  'Oznacza brakujące wcześniejsze tankowanie: przerywa bieżący odcinek spalania, żeby nie zaniżyć l/100 km';

-- ═══════════════════════════════════════════
-- 3. RLS i uprawnienia tabel
-- ═══════════════════════════════════════════
DO $$
DECLARE
  t  text;
  hh constant text := 'household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid()))';
BEGIN
  FOREACH t IN ARRAY ARRAY['auta', 'tankowania'] LOOP
    EXECUTE format('ALTER TABLE pojazdy.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON pojazdy.%I FOR SELECT TO authenticated USING (%s)', t || '_select_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON pojazdy.%I FOR INSERT TO authenticated WITH CHECK (%s)', t || '_insert_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON pojazdy.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t || '_update_household', t, hh, hh);
    EXECUTE format('CREATE POLICY %I ON pojazdy.%I FOR DELETE TO authenticated USING (%s)', t || '_delete_household', t, hh);
  END LOOP;
END $$;

REVOKE ALL ON SCHEMA pojazdy FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA pojazdy TO authenticated, service_role;

REVOKE ALL ON pojazdy.auta, pojazdy.tankowania FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON pojazdy.auta, pojazdy.tankowania TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- 4. v_tankowania: odcinki spalania od pełna do pełna i koszt km
-- ═══════════════════════════════════════════
CREATE VIEW pojazdy.v_tankowania WITH (security_invoker = true) AS
WITH porzadek AS (
  SELECT t.*,
         tr.kwota AS wydatek_kwota,
         tr.data  AS wydatek_data,
         CASE WHEN tr.id IS NOT NULL
              THEN COALESCE(t.kwota_paragonu, tr.kwota)
         END AS koszt_paliwa,
         t.do_pelna AND t.przebieg_km IS NOT NULL AS czy_kotwica,
         -- Dwa tankowania tego samego dnia: gdy oba mają przebieg, porządkuje licznik;
         -- gdy któregoś przebiegu brak, decyduje kolejność zapisu (created_at, przebieg NULLS FIRST, id).
         CASE WHEN count(*) FILTER (WHERE t.przebieg_km IS NULL)
                     OVER (PARTITION BY t.household_id, t.auto_id, t.data) = 0
              THEN t.przebieg_km
         END AS sort_przebieg
    FROM pojazdy.tankowania t
    LEFT JOIN budzet.transakcje tr
      ON tr.id = t.transakcja_id AND tr.household_id = t.household_id AND tr.typ = 'Wydatek'
), szeregi AS (
  SELECT p.*,
         -- Liczba kotwic ściśle przed bieżącym wierszem: spina przedział (kotwica_{k-1}, kotwica_k]
         -- pod jednym nr_odcinka = k >= 1. Przed pierwszą kotwicą i na niej samej nr_odcinka = 0.
         COALESCE(
           count(*) FILTER (WHERE p.czy_kotwica)
             OVER (
               PARTITION BY p.household_id, p.auto_id
               ORDER BY p.data, p.sort_przebieg, p.created_at, p.przebieg_km NULLS FIRST, p.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ),
           0
         )::int AS nr_odcinka
    FROM porzadek p
), kotwice AS (
  SELECT household_id, auto_id, nr_odcinka + 1 AS otwiera_odcinek, przebieg_km AS przebieg_start_km
    FROM szeregi
   WHERE czy_kotwica
), odcinki AS (
  SELECT s.household_id,
         s.auto_id,
         s.nr_odcinka,
         sum(s.litry) AS litry_odcinka,
         count(*)::int AS tankowania_w_odcinku,
         bool_or(s.pominieto_poprzednie) AS odcinek_przerwany,
         bool_and(s.koszt_paliwa IS NOT NULL) AS koszt_kompletny,
         round(sum(s.koszt_paliwa), 2) AS suma_kosztu_paliwa
    FROM szeregi s
   WHERE s.nr_odcinka >= 1
   GROUP BY s.household_id, s.auto_id, s.nr_odcinka
)
SELECT s.id,
       s.household_id,
       s.auto_id,
       s.data,
       s.litry,
       s.przebieg_km,
       s.do_pelna,
       s.pominieto_poprzednie,
       s.kwota_paragonu,
       s.transakcja_id,
       s.uwagi,
       s.created_at,
       s.wydatek_kwota,
       s.wydatek_data,
       CASE WHEN v.wazny THEN k.przebieg_start_km END AS przebieg_start_odcinka_km,
       CASE WHEN v.wazny THEN s.przebieg_km - k.przebieg_start_km END AS dystans_odcinka_km,
       CASE WHEN v.wazny THEN o.litry_odcinka END AS litry_odcinka,
       CASE WHEN v.wazny THEN o.tankowania_w_odcinku END AS tankowania_w_odcinku,
       CASE WHEN s.czy_kotwica AND s.nr_odcinka >= 1 THEN COALESCE(o.odcinek_przerwany, false) END AS odcinek_przerwany,
       CASE WHEN v.wazny THEN round(o.litry_odcinka * 100.0 / (s.przebieg_km - k.przebieg_start_km), 2) END AS spalanie_l_100km,
       CASE WHEN v.wazny THEN o.koszt_kompletny END AS koszt_odcinka_kompletny,
       CASE WHEN v.wazny AND o.koszt_kompletny THEN o.suma_kosztu_paliwa END AS koszt_odcinka,
       CASE WHEN v.wazny AND o.koszt_kompletny
            THEN round(o.suma_kosztu_paliwa / (s.przebieg_km - k.przebieg_start_km), 4)
       END AS koszt_km
  FROM szeregi s
  LEFT JOIN kotwice k
    ON s.czy_kotwica
   AND k.household_id = s.household_id
   AND k.auto_id = s.auto_id
   AND k.otwiera_odcinek = s.nr_odcinka
  LEFT JOIN odcinki o
    ON s.czy_kotwica
   AND o.household_id = s.household_id
   AND o.auto_id = s.auto_id
   AND o.nr_odcinka = s.nr_odcinka
 CROSS JOIN LATERAL (
   SELECT s.czy_kotwica
      AND s.nr_odcinka >= 1
      AND k.przebieg_start_km IS NOT NULL
      AND NOT COALESCE(o.odcinek_przerwany, false)
      AND s.przebieg_km > k.przebieg_start_km AS wazny
 ) v;

COMMENT ON VIEW pojazdy.v_tankowania IS
  'Tankowania ze spalaniem l/100 km (od pełna do pełna) i kosztem km (tylko gdy cały odcinek ma spięte wydatki)';

-- ═══════════════════════════════════════════
-- 5. v_miesieczne: koszty z wydatków, litry, spalanie i koszt km
-- ═══════════════════════════════════════════
-- Koszty pochodzą wyłącznie z budzet.transakcje (Transport → Paliwo oraz wydatki
-- wskazane przez tankowania.transakcja_id, każdy policzony najwyżej raz).
-- Wskaźniki spalania i kosztu km ważone są dystansem; licznik i mianownik kosztu km
-- obejmują wyłącznie te same odcinki z kompletem spiętych wydatków.
CREATE VIEW pojazdy.v_miesieczne WITH (security_invoker = true) AS
WITH wydatki AS (
  SELECT tr.household_id,
         date_trunc('month', tr.data)::date AS miesiac,
         round(sum(tr.kwota), 2) AS koszt_wydatkow,
         count(*)::int AS liczba_wydatkow,
         (count(*) FILTER (WHERE t.id IS NULL))::int AS wydatki_bez_tankowania
    FROM budzet.transakcje tr
    LEFT JOIN pojazdy.tankowania t
      ON t.transakcja_id = tr.id AND t.household_id = tr.household_id
   WHERE tr.typ = 'Wydatek'
     AND ((tr.kategoria = 'Transport' AND tr.podkategoria = 'Paliwo') OR t.id IS NOT NULL)
   GROUP BY tr.household_id, date_trunc('month', tr.data)::date
), tankowania AS (
  SELECT vt.household_id,
         date_trunc('month', vt.data)::date AS miesiac,
         sum(vt.litry) AS litry,
         count(*)::int AS liczba_tankowan,
         (count(*) FILTER (WHERE vt.wydatek_kwota IS NULL))::int AS tankowania_bez_wydatku,
         (count(*) FILTER (WHERE vt.dystans_odcinka_km IS NOT NULL))::int AS liczba_odcinkow,
         sum(vt.dystans_odcinka_km) AS dystans_odcinkow_km,
         sum(vt.litry_odcinka) AS litry_odcinkow,
         CASE WHEN sum(vt.dystans_odcinka_km) > 0
              THEN round(sum(vt.litry_odcinka) * 100.0 / sum(vt.dystans_odcinka_km), 2)
         END AS spalanie_l_100km,
         (count(*) FILTER (WHERE vt.koszt_odcinka_kompletny))::int AS odcinki_z_kosztem,
         sum(vt.dystans_odcinka_km) FILTER (WHERE vt.koszt_odcinka_kompletny) AS dystans_z_kosztem_km,
         round(sum(vt.koszt_odcinka) FILTER (WHERE vt.koszt_odcinka_kompletny), 2) AS koszt_odcinkow,
         CASE WHEN sum(vt.dystans_odcinka_km) FILTER (WHERE vt.koszt_odcinka_kompletny) > 0
              THEN round(
                (sum(vt.koszt_odcinka) FILTER (WHERE vt.koszt_odcinka_kompletny))
                / (sum(vt.dystans_odcinka_km) FILTER (WHERE vt.koszt_odcinka_kompletny)),
                4
              )
         END AS koszt_km
    FROM pojazdy.v_tankowania vt
   GROUP BY vt.household_id, date_trunc('month', vt.data)::date
)
SELECT household_id,
       miesiac,
       round(COALESCE(w.koszt_wydatkow, 0), 2) AS koszt_wydatkow,
       COALESCE(w.liczba_wydatkow, 0) AS liczba_wydatkow,
       COALESCE(w.wydatki_bez_tankowania, 0) AS wydatki_bez_tankowania,
       t.litry,
       COALESCE(t.liczba_tankowan, 0) AS liczba_tankowan,
       COALESCE(t.tankowania_bez_wydatku, 0) AS tankowania_bez_wydatku,
       COALESCE(t.liczba_odcinkow, 0) AS liczba_odcinkow,
       t.dystans_odcinkow_km,
       t.litry_odcinkow,
       t.spalanie_l_100km,
       COALESCE(t.odcinki_z_kosztem, 0) AS odcinki_z_kosztem,
       t.dystans_z_kosztem_km,
       t.koszt_odcinkow,
       t.koszt_km
  FROM wydatki w
  FULL JOIN tankowania t USING (household_id, miesiac);

COMMENT ON VIEW pojazdy.v_miesieczne IS
  'Podsumowanie miesięczne paliwa: koszt z budzet.transakcje (bez kwota_paragonu), litry, ważone spalanie l/100 km i koszt km';

REVOKE ALL ON pojazdy.v_tankowania, pojazdy.v_miesieczne FROM PUBLIC, anon;
GRANT SELECT ON pojazdy.v_tankowania, pojazdy.v_miesieczne TO authenticated, service_role;
