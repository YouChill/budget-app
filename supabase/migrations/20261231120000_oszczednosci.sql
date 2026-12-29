-- Oszczędności: konta i salda wpisywane raz w miesiącu (#291, epik #283).
--
-- Salda to stan kont, nie przychody ani wydatki: nic tu nie łączy się
-- z budzet.transakcje i nie wchodzi do sum Miesiąca i Roku.
--
-- Decyzje właściciela (2026-12-29): salda widzi całe gospodarstwo, tylko PLN,
-- a konta dodane i zamknięte są osobną pozycją obok przyrostu. W co włożono
-- pieniądze (rodzaj) i w jakim programie emerytalnym (opakowanie) to dwa osobne
-- pola, bo np. ETF może być w IKE. Złoto czy akcje też mają saldo w złotych.
--
-- Tylko dodaje obiekty, więc działająca aplikacja nic nie zauważy.
-- Rollback: supabase/rollbacks/20261231120000_oszczednosci.sql.

-- ═══════════════════════════════════════════
-- 1. Konta
-- ═══════════════════════════════════════════
CREATE TABLE budzet.konta_oszczednosci (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id  uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  nazwa         text NOT NULL CHECK (btrim(nazwa) <> ''),
  rodzaj        text NOT NULL DEFAULT 'konto' CHECK (rodzaj IN (
                  'konto', 'lokata', 'obligacje', 'akcje', 'etf', 'fundusz', 'zloto', 'srebro', 'mieszane', 'inne')),
  opakowanie    text CHECK (opakowanie IN ('ike', 'ikze', 'ppe', 'ppk')),
  kolejnosc     integer NOT NULL DEFAULT 0,
  zamkniete_od  date CHECK (extract(day FROM zamkniete_od) = 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- cel klucza obcego z sald: saldo i konto zawsze z tego samego gospodarstwa
  CONSTRAINT konta_oszczednosci_id_household UNIQUE (id, household_id)
);
COMMENT ON TABLE budzet.konta_oszczednosci IS 'Konta oszczędnościowe gospodarstwa (PLN). Bez numerów kont';
COMMENT ON COLUMN budzet.konta_oszczednosci.rodzaj IS 'W co włożone są pieniądze; mieszane = kilka rzeczy na jednym koncie';
COMMENT ON COLUMN budzet.konta_oszczednosci.opakowanie IS 'Program emerytalny; NULL = zwykłe konto, bez opakowania';
COMMENT ON COLUMN budzet.konta_oszczednosci.zamkniete_od IS
  'Pierwszy miesiąc bez konta (1. dzień miesiąca); NULL = otwarte. Salda od tego miesiąca widoki pomijają';

-- Dwa otwarte konta o tej samej nazwie byłyby nie do odróżnienia w formularzu.
-- Nazwa zamkniętego jest wolna (kolejna „Lokata 3 mies.”).
CREATE UNIQUE INDEX konta_oszczednosci_nazwa_uniq
  ON budzet.konta_oszczednosci (household_id, lower(btrim(nazwa))) WHERE zamkniete_od IS NULL;

-- ═══════════════════════════════════════════
-- 2. Salda
-- ═══════════════════════════════════════════
CREATE TABLE budzet.salda_oszczednosci (
  household_id  uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  konto_id      uuid NOT NULL,
  miesiac       date NOT NULL CHECK (extract(day FROM miesiac) = 1),
  saldo         numeric(14,2) NOT NULL CHECK (saldo >= 0),
  uwagi         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (konto_id, miesiac),
  -- Bez CASCADE: konta z historią nie da się usunąć, można je zamknąć.
  CONSTRAINT salda_oszczednosci_konto FOREIGN KEY (konto_id, household_id)
    REFERENCES budzet.konta_oszczednosci (id, household_id)
);
CREATE INDEX salda_oszczednosci_household_idx ON budzet.salda_oszczednosci (household_id, miesiac);
COMMENT ON TABLE budzet.salda_oszczednosci IS 'Saldo konta na koniec miesiąca (PLN). Brak wiersza = nie wpisano, a nie 0';
COMMENT ON COLUMN budzet.salda_oszczednosci.miesiac IS 'Pierwszy dzień miesiąca, na którego koniec jest saldo';

-- ═══════════════════════════════════════════
-- 3. RLS i uprawnienia
-- ═══════════════════════════════════════════
DO $$
DECLARE
  t  text;
  hh constant text := 'household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid()))';
BEGIN
  FOREACH t IN ARRAY ARRAY['konta_oszczednosci', 'salda_oszczednosci'] LOOP
    EXECUTE format('ALTER TABLE budzet.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON budzet.%I FOR SELECT TO authenticated USING (%s)', t || '_select_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON budzet.%I FOR INSERT TO authenticated WITH CHECK (%s)', t || '_insert_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON budzet.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t || '_update_household', t, hh, hh);
    EXECUTE format('CREATE POLICY %I ON budzet.%I FOR DELETE TO authenticated USING (%s)', t || '_delete_household', t, hh);
  END LOOP;
END $$;

REVOKE ALL ON budzet.konta_oszczednosci, budzet.salda_oszczednosci FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON budzet.konta_oszczednosci, budzet.salda_oszczednosci TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- 4. v_oszczednosci_konta: konto × miesiąc
-- ═══════════════════════════════════════════
-- Konto istnieje od pierwszego wpisanego salda do miesiąca przed zamkniete_od.
-- W miesiącu bez wpisu obowiązuje ostatnie znane saldo, z datą w saldo_z_miesiaca.
-- Miesiące idą po kolei, od pierwszego salda w gospodarstwie do ostatniego salda
-- albo zamknięcia. Zamknięcie zaplanowane na przyszłość jeszcze się nie liczy.
CREATE VIEW budzet.v_oszczednosci_konta WITH (security_invoker = true) AS
WITH konta AS (
  SELECT k.household_id, k.id AS konto_id, k.zamkniete_od, min(s.miesiac) AS od, max(s.miesiac) AS ostatnie
    FROM budzet.konta_oszczednosci k
    JOIN budzet.salda_oszczednosci s ON s.konto_id = k.id AND (k.zamkniete_od IS NULL OR s.miesiac < k.zamkniete_od)
   GROUP BY k.id
), zakres AS (
  SELECT household_id,
         greatest(max(ostatnie),
                  max(zamkniete_od) FILTER (WHERE zamkniete_od <= (now() AT TIME ZONE 'Europe/Warsaw')::date)) AS do_miesiaca
    FROM konta GROUP BY household_id
)
SELECT k.household_id, k.konto_id, m.miesiac::date AS miesiac,
       z.saldo, z.miesiac AS saldo_z_miesiaca,
       z.miesiac = m.miesiac::date AS wpisane
  FROM konta k
  JOIN zakres r USING (household_id)
 CROSS JOIN LATERAL generate_series(k.od::timestamp, r.do_miesiaca::timestamp, interval '1 month') AS m(miesiac)
 CROSS JOIN LATERAL (
   SELECT s.saldo, s.miesiac FROM budzet.salda_oszczednosci s
    WHERE s.konto_id = k.konto_id AND s.miesiac <= m.miesiac::date
    ORDER BY s.miesiac DESC LIMIT 1) z
 WHERE k.zamkniete_od IS NULL OR m.miesiac::date < k.zamkniete_od;
COMMENT ON VIEW budzet.v_oszczednosci_konta IS
  'Saldo konta w każdym miesiącu; bez wpisu ostatnie znane (wpisane = false, data w saldo_z_miesiaca)';

-- ═══════════════════════════════════════════
-- 5. v_oszczednosci_miesieczne: stan łączny i przyrost
-- ═══════════════════════════════════════════
-- Zawsze: stan − poprzedni stan = przyrost + dodane − zamkniete.
--   przyrost   konta obecne w tym i w poprzednim miesiącu. To wpłaty, wypłaty,
--              odsetki i zmiana wyceny razem, więc nie „odłożono”.
--   dodane     pierwsze saldo kont, które pojawiły się w tym miesiącu
--   zamkniete  ostatnie saldo kont, których od tego miesiąca nie ma
-- Konto bez wpisu ma w tym miesiącu przyrost 0, a cała zmiana trafia do miesiąca
-- następnego wpisu. przyrost_pewny = false oznacza oba takie miesiące.
-- Konto, które nie ma jeszcze żadnego salda, w ogóle się nie liczy i nie psuje
-- `komplet`: baza nie wie, od kiedy istnieje. Pilnuje tego aplikacja (#292).
CREATE VIEW budzet.v_oszczednosci_miesieczne WITH (security_invoker = true) AS
WITH zmiany AS (
  -- Konto w swoim miesiącu (teraz) i to samo konto miesiąc później (poprzednio).
  SELECT household_id, konto_id, miesiac, saldo AS teraz, NULL::numeric AS poprzednio, saldo_z_miesiaca, wpisane
    FROM budzet.v_oszczednosci_konta
  UNION ALL
  SELECT household_id, konto_id, (miesiac + interval '1 month')::date, NULL, saldo, NULL, NULL
    FROM budzet.v_oszczednosci_konta
), konta AS (
  SELECT household_id, konto_id, miesiac, max(teraz) AS teraz, max(poprzednio) AS poprzednio,
         max(saldo_z_miesiaca) AS saldo_z_miesiaca, bool_or(wpisane) AS wpisane
    FROM zmiany GROUP BY household_id, konto_id, miesiac
), granice AS (
  SELECT k.household_id, min(s.miesiac) AS od_miesiaca,
         greatest(max(s.miesiac),
                  max(k.zamkniete_od) FILTER (WHERE k.zamkniete_od <= (now() AT TIME ZONE 'Europe/Warsaw')::date)) AS do_miesiaca
    FROM budzet.konta_oszczednosci k
    JOIN budzet.salda_oszczednosci s ON s.konto_id = k.id AND (k.zamkniete_od IS NULL OR s.miesiac < k.zamkniete_od)
   GROUP BY k.household_id
), miesiace AS (
  SELECT g.household_id, m.miesiac::date AS miesiac,
         COALESCE(sum(k.teraz), 0) AS stan,
         sum(k.teraz - k.poprzednio) AS roznica,
         COALESCE(sum(k.teraz) FILTER (WHERE k.poprzednio IS NULL), 0) AS dodane,
         COALESCE(sum(k.poprzednio) FILTER (WHERE k.teraz IS NULL), 0) AS zamkniete,
         count(k.teraz)::int AS konta,
         (count(*) FILTER (WHERE k.wpisane))::int AS konta_z_wpisem,
         min(k.saldo_z_miesiaca) AS najstarsze_saldo
    FROM granice g
   CROSS JOIN LATERAL generate_series(g.od_miesiaca::timestamp, g.do_miesiaca::timestamp, interval '1 month') AS m(miesiac)
    LEFT JOIN konta k ON k.household_id = g.household_id AND k.miesiac = m.miesiac::date
   GROUP BY g.household_id, m.miesiac
)
SELECT household_id, miesiac, stan,
       CASE WHEN lag(miesiac) OVER w IS NOT NULL THEN COALESCE(roznica, 0) END AS przyrost,
       dodane, zamkniete, konta, konta_z_wpisem,
       konta_z_wpisem = konta AS komplet,
       COALESCE(konta_z_wpisem = konta AND lag(konta_z_wpisem = konta) OVER w, false) AS przyrost_pewny,
       najstarsze_saldo
  FROM miesiace
WINDOW w AS (PARTITION BY household_id ORDER BY miesiac);
COMMENT ON VIEW budzet.v_oszczednosci_miesieczne IS
  'Stan łączny i przyrost po miesiącach. komplet = false: część sald to ostatnie znane (kont bez żadnego salda nie liczy). przyrost NULL w pierwszym miesiącu';

REVOKE ALL ON budzet.v_oszczednosci_konta, budzet.v_oszczednosci_miesieczne FROM PUBLIC, anon;
GRANT SELECT ON budzet.v_oszczednosci_konta, budzet.v_oszczednosci_miesieczne TO authenticated, service_role;
