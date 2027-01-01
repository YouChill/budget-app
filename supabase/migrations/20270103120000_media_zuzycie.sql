-- Zużycie gazu, wody i ścieków po miesiącach oraz ceny z faktur (#286, #297, epik #283).
-- Tylko widoki i funkcje, bez nowych tabel i danych. Rollback: supabase/rollbacks/20270103120000_media_zuzycie.sql.
--
-- Zasady:
--  * Zużycie rozkładamy na doby, a każda doba ma jedno źródło, więc odczyty, faktury, korekty
--    i prognozy nie liczą się dwa razy. Wygrywa źródło o krótszym okresie (dokładniejsze), przy
--    równych odczyt przed fakturą. Prognoza liczy się tylko tam, gdzie nie ma nic innego.
--  * Odczyt niższy od poprzedniego to wymiana licznika: ten okres nie ma zużycia z odczytów
--    (może je mieć z faktury), nigdy ujemnego.
--  * Ścieki nie mają licznika, więc pochodzą tylko z faktur. Każdy rodzaj liczony jest osobno.
--  * NULL = brak danych, nie 0.
--  * Cena liczy się z pełnej kwoty rachunku, także gdy do wydatków wszedł tylko udział.

-- ═══════════════════════════════════════════
-- 1. Pełna kwota rachunku z wydatku
-- ═══════════════════════════════════════════
-- Edycja kwoty w Miesiącu zmienia kwota, ale nie kwota_pelna. Gdy przestały do siebie pasować,
-- wierzymy kwocie i odtwarzamy pełną z udziału.
CREATE FUNCTION media.pelna_kwota(p_kwota numeric, p_kwota_pelna numeric, p_udzial text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS
$$ SELECT CASE
     WHEN p_kwota_pelna IS NULL AND p_udzial IS NULL THEN p_kwota
     WHEN p_udzial IS NULL THEN p_kwota_pelna
     WHEN p_kwota_pelna IS NOT NULL AND p_kwota = media.kwota_udzialu(p_kwota_pelna, p_udzial) THEN p_kwota_pelna
     ELSE round(p_kwota * split_part(p_udzial, '/', 2)::numeric / split_part(p_udzial, '/', 1)::numeric, 2) END $$;
REVOKE ALL ON FUNCTION media.pelna_kwota(numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION media.pelna_kwota(numeric, numeric, text) TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- 2. v_faktury: faktura z wydatkiem i ceną
-- ═══════════════════════════════════════════
-- Rozliczenie bywa pomniejszone o zapłacone prognozy, więc koszt okresu to rozliczenie razem
-- z prognozami, które się w nim mieszczą. Gdy któraś nie ma wydatku albo wystaje poza okres,
-- ceny nie da się policzyć i jest NULL. Prognoza sama ceny nie ma.
CREATE VIEW media.v_faktury WITH (security_invoker = true) AS
SELECT f.id, f.household_id, f.rodzaj, f.numer, f.okres_od, f.okres_do, f.typ,
       f.zuzycie_m3, f.zuzycie_kwh, f.wspolczynnik, f.uwagi, f.transakcja_id, f.zobowiazanie_id, f.created_at,
       t.data AS wydatek_data, t.kwota AS wydatek_kwota, t.udzial, t.osoba,
       media.pelna_kwota(t.kwota, t.kwota_pelna, t.udzial) AS kwota_pelna,
       z.kontrahent, z.termin, z.data_wystawienia,
       COALESCE(z.czeka_na_bank AND z.transakcja_id = f.transakcja_id, false) AS czeka_na_bank,
       f.transakcja_id IS NOT NULL AND media.potwierdzony_przez_bank(f.transakcja_id) AS potwierdzony,
       CASE WHEN f.typ = 'rozliczenie' THEN p.ile END AS prognozy_w_okresie,
       k.koszt_okresu,
       round(k.koszt_okresu / NULLIF(f.zuzycie_m3, 0), 4) AS cena_m3,
       round(k.koszt_okresu / NULLIF(f.zuzycie_kwh, 0), 4) AS cena_kwh
  FROM media.faktury f
  LEFT JOIN budzet.transakcje t ON t.id = f.transakcja_id AND t.household_id = f.household_id
  LEFT JOIN budzet.zobowiazania z ON z.id = f.zobowiazanie_id AND z.household_id = f.household_id
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS ile,
           sum(media.pelna_kwota(pt.kwota, pt.kwota_pelna, pt.udzial)) AS kwota,
           bool_and(pt.id IS NOT NULL AND pf.okres_od >= f.okres_od AND pf.okres_do <= f.okres_do) AS komplet
      FROM media.faktury pf
      LEFT JOIN budzet.transakcje pt ON pt.id = pf.transakcja_id AND pt.household_id = pf.household_id
     WHERE f.typ = 'rozliczenie' AND pf.typ = 'prognoza'
       AND pf.household_id = f.household_id AND pf.rodzaj = f.rodzaj
       -- wspólny sam dzień graniczny to nie nakładanie się okresów
       AND pf.okres_od < f.okres_do AND pf.okres_do > f.okres_od
  ) p ON true
 CROSS JOIN LATERAL (
    SELECT CASE WHEN f.typ = 'rozliczenie' AND COALESCE(p.komplet, true)
                THEN media.pelna_kwota(t.kwota, t.kwota_pelna, t.udzial) + COALESCE(p.kwota, 0) END AS koszt_okresu
  ) k;
COMMENT ON VIEW media.v_faktury IS 'Faktury z wydatkiem, stanem płatności i ceną z pełnej kwoty (razem z prognozami z tego okresu)';

-- ═══════════════════════════════════════════
-- 3. v_zuzycie_miesieczne
-- ═══════════════════════════════════════════
CREATE VIEW media.v_zuzycie_miesieczne WITH (security_invoker = true) AS
WITH faktury AS (
  -- Gdy następna faktura zaczyna się w dniu, w którym kończy się ta, ten dzień należy do następnej.
  SELECT f.*, f.okres_do + CASE WHEN f.okres_do > f.okres_od AND EXISTS (
             SELECT 1 FROM media.faktury n WHERE n.household_id = f.household_id AND n.rodzaj = f.rodzaj
                AND n.typ = f.typ AND n.okres_od = f.okres_do AND n.id <> f.id) THEN 0 ELSE 1 END AS do_wyl,
         COALESCE(f.wspolczynnik, f.zuzycie_kwh / NULLIF(f.zuzycie_m3, 0)) AS przelicznik
    FROM media.faktury f
), odczyty AS (
  SELECT household_id, licznik AS rodzaj, id, created_at, data AS od, stan_m3,
         lead(data) OVER w AS do_wyl, lead(stan_m3) OVER w AS nastepny
    FROM media.odczyty WINDOW w AS (PARTITION BY household_id, licznik ORDER BY data)
), okresy AS (
  SELECT household_id, rodzaj, id, created_at, CASE typ WHEN 'prognoza' THEN 'prognoza' ELSE 'faktura' END AS zrodlo,
         okres_od AS od, do_wyl, do_wyl - okres_od AS dni, zuzycie_m3 AS m3,
         COALESCE(zuzycie_kwh, zuzycie_m3 * przelicznik) AS kwh
    FROM faktury WHERE zuzycie_m3 IS NOT NULL OR zuzycie_kwh IS NOT NULL
  UNION ALL
  SELECT o.household_id, o.rodzaj, o.id, o.created_at, 'odczyt', o.od, o.do_wyl, o.do_wyl - o.od, o.nastepny - o.stan_m3,
         -- kWh z odczytu gazu: przelicznik z faktury najbliższej w czasie
         (o.nastepny - o.stan_m3) * (SELECT f.przelicznik FROM faktury f
            WHERE o.rodzaj = 'gaz' AND f.household_id = o.household_id AND f.rodzaj = 'gaz' AND f.przelicznik IS NOT NULL
            ORDER BY abs((f.okres_od - o.od) + (f.okres_do - o.do_wyl)), f.okres_od DESC, f.id LIMIT 1)
    FROM odczyty o WHERE o.do_wyl IS NOT NULL AND o.nastepny >= o.stan_m3
), doby AS (
  SELECT DISTINCT ON (o.household_id, o.rodzaj, d.dzien)
         o.household_id, o.rodzaj, d.dzien::date AS dzien, o.zrodlo, o.dni, o.m3 / o.dni AS m3, o.kwh / o.dni AS kwh
    FROM okresy o CROSS JOIN LATERAL generate_series(o.od::timestamp, o.do_wyl::timestamp - interval '1 day', interval '1 day') d(dzien)
   ORDER BY o.household_id, o.rodzaj, d.dzien, (o.zrodlo = 'prognoza'), o.dni, (o.zrodlo = 'odczyt') DESC, o.created_at DESC, o.id
), miesiace AS (
  SELECT household_id, rodzaj, date_trunc('month', dzien::timestamp)::date AS miesiac,
         CASE WHEN bool_and(m3 IS NOT NULL) THEN round(sum(m3), 3) END AS zuzycie_m3,
         CASE WHEN bool_and(kwh IS NOT NULL) THEN round(sum(kwh), 1) END AS zuzycie_kwh,
         count(*)::int AS dni_z_danymi,
         (count(*) FILTER (WHERE zrodlo = 'odczyt'))::int AS dni_z_odczytow,
         (count(*) FILTER (WHERE zrodlo = 'prognoza'))::int AS dni_z_prognozy,
         max(dni) AS najdluzszy_okres_dni
    FROM doby GROUP BY 1, 2, 3
)
SELECT household_id, rodzaj, miesiac, zuzycie_m3, zuzycie_kwh, dni_z_danymi,
       (miesiac + interval '1 month')::date - miesiac AS dni_miesiaca,
       dni_z_odczytow, dni_z_prognozy, najdluzszy_okres_dni,
       dni_z_danymi = (miesiac + interval '1 month')::date - miesiac AS pelny,
       -- Okres dłuższy niż 45 dni rozłożyliśmy po równo na kilka miesięcy, więc podział jest szacunkiem.
       dni_z_prognozy > 0 OR najdluzszy_okres_dni > 45 AS szacowany
  FROM miesiace;
COMMENT ON VIEW media.v_zuzycie_miesieczne IS
  'Zużycie gazu, wody i ilość ścieków po miesiącach; każda doba z jednego źródła. pelny = dane z każdego dnia, szacowany = prognoza albo okres ponad 45 dni';

REVOKE ALL ON media.v_faktury, media.v_zuzycie_miesieczne FROM PUBLIC, anon;
GRANT SELECT ON media.v_faktury, media.v_zuzycie_miesieczne TO authenticated, service_role;
