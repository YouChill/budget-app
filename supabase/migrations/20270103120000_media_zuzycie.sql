-- Zużycie gazu, wody i ścieków po miesiącach oraz ceny z faktur (#286, #297, epik #283).
-- Widoki, funkcje i zakres dat w tabelach z #300, bez nowych tabel i danych. Rollback: supabase/rollbacks/20270103120000_media_zuzycie.sql.
--
-- Zasady:
--  * Faktura mówi, ile zużyto, a odczyty, kiedy. Suma w okresie rozliczenia jest z faktury,
--    a odczyty tylko rozkładają ją na doby. Nic nie liczy się więc dwa razy.
--  * Poza okresami faktur zużycie jest z odczytów: odczyt, którego część okresu obejmuje faktura,
--    oddaje na pozostałe dni resztę. Prognoza wypełnia tylko dni, dla których nie ma nic innego.
--  * Gdy rozliczenia nachodzą na siebie, wpisane później (korekta) ma pierwszeństwo, a wcześniejsze
--    oddaje resztę na swoje pozostałe dni.
--  * Odczyt niższy od poprzedniego to wymiana licznika: ten okres nie ma zużycia z odczytów
--    (może je mieć z faktury), nigdy ujemnego. Nowego licznika ze stanem wyższym od starego
--    nie da się odróżnić od zużycia.
--  * Ścieki nie mają licznika, więc pochodzą tylko z faktur. Każdy rodzaj liczony jest osobno.
--  * NULL = brak danych, nie 0.
--  * Cena liczy się z pełnej kwoty rachunku, także gdy do wydatków wszedł tylko udział.

-- Zużycie liczymy doba po dobie, więc literówka w roku (0026, 20260) zablokowałaby cały widok.
ALTER TABLE media.faktury ADD CONSTRAINT faktury_zakres_dat CHECK (okres_od >= DATE '2000-01-01' AND okres_do <= DATE '2100-12-31');
ALTER TABLE media.odczyty ADD CONSTRAINT odczyty_zakres_dat CHECK (data BETWEEN DATE '2000-01-01' AND DATE '2100-12-31');

-- ═══════════════════════════════════════════
-- 1. Pełna kwota rachunku z wydatku
-- ═══════════════════════════════════════════
-- Edycja kwoty w Miesiącu zmienia kwota, ale nie kwota_pelna ani udzial. Gdy przestały do siebie
-- pasować, wierzymy kwocie i odtwarzamy pełną z udziału, chyba że ktoś wpisał po prostu całość.
-- Bez udziału nie wiadomo, skąd różnica, więc zostaje kwota_pelna, o ile nie jest mniejsza.
CREATE FUNCTION media.pelna_kwota(p_kwota numeric, p_kwota_pelna numeric, p_udzial text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS
$$ SELECT CASE
     WHEN p_kwota_pelna IS NULL AND p_udzial IS NULL THEN p_kwota
     WHEN p_udzial IS NULL THEN GREATEST(p_kwota, p_kwota_pelna)
     WHEN p_kwota = p_kwota_pelna THEN p_kwota_pelna
     WHEN p_kwota_pelna IS NOT NULL AND p_kwota = media.kwota_udzialu(p_kwota_pelna, p_udzial) THEN p_kwota_pelna
     ELSE round(p_kwota * split_part(p_udzial, '/', 2)::numeric / split_part(p_udzial, '/', 1)::numeric, 2) END $$;
REVOKE ALL ON FUNCTION media.pelna_kwota(numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION media.pelna_kwota(numeric, numeric, text) TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- 2. v_faktury: faktura z wydatkiem i ceną
-- ═══════════════════════════════════════════
-- Rozliczenie bywa pomniejszone o zapłacone prognozy, więc koszt okresu to rozliczenie razem
-- z prognozami, które się w nim mieszczą. Gdy któraś nie ma wydatku albo wystaje poza okres,
-- ceny nie da się policzyć i jest NULL. Tak samo, gdy na okres nachodzi inne rozliczenie: nie
-- wiadomo, czy korekta niesie dopłatę, czy całą nową kwotę. Prognoza sama ceny nie ma.
CREATE VIEW media.v_faktury WITH (security_invoker = true) AS
SELECT f.id, f.household_id, f.rodzaj, f.numer, f.okres_od, f.okres_do, f.typ,
       f.zuzycie_m3, f.zuzycie_kwh, f.wspolczynnik, f.uwagi, f.transakcja_id, f.zobowiazanie_id, f.created_at,
       t.data AS wydatek_data, t.kwota AS wydatek_kwota, t.udzial, t.osoba,
       media.pelna_kwota(t.kwota, t.kwota_pelna, t.udzial) AS kwota_pelna,
       z.kontrahent, z.termin, z.data_wystawienia,
       COALESCE(z.czeka_na_bank AND z.transakcja_id = f.transakcja_id, false) AS czeka_na_bank,
       f.transakcja_id IS NOT NULL AND media.potwierdzony_przez_bank(f.transakcja_id) AS potwierdzony,
       CASE WHEN f.typ = 'rozliczenie' THEN p.ile END AS prognozy_w_okresie,
       n.nachodzi AS nachodzi_rozliczenie,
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
    SELECT f.typ = 'rozliczenie' AND EXISTS (SELECT 1 FROM media.faktury x
             WHERE x.household_id = f.household_id AND x.rodzaj = f.rodzaj AND x.typ = 'rozliczenie' AND x.id <> f.id
               AND (x.okres_od < f.okres_do AND x.okres_do > f.okres_od OR (x.okres_od, x.okres_do) = (f.okres_od, f.okres_do))) AS nachodzi
  ) n
 CROSS JOIN LATERAL (
    SELECT CASE WHEN f.typ = 'rozliczenie' AND NOT n.nachodzi AND COALESCE(p.komplet, true)
                THEN media.pelna_kwota(t.kwota, t.kwota_pelna, t.udzial) + COALESCE(p.kwota, 0) END AS koszt_okresu
  ) k;
COMMENT ON VIEW media.v_faktury IS 'Faktury z wydatkiem, stanem płatności i ceną z pełnej kwoty (razem z prognozami z tego okresu)';

-- ═══════════════════════════════════════════
-- 3. Zużycie na doby
-- ═══════════════════════════════════════════
-- Osobno dla m³ i kWh (miara), bo faktura bywa tylko z jedną z nich. Brakującą uzupełnia
-- przelicznik: własny faktury, a bez niego z faktury najbliższej w czasie.
-- okres_dni: na ile kolejnych dni rozłożono po równo; szacowana: prognoza, ponad 45 dni albo
-- odczyty wyraźnie przeczą fakturze:
--   * różnią się od niej o ponad 20% i 2 m³ (odczyt dłuższy od faktury porównujemy z sumą faktur),
--   * dają więcej niż ona, choć nie pokrywają całego okresu,
--   * dają mniej, a najwyżej 10 dni bez odczytu musiałoby zużywać ponad 3 razy więcej (albo mniej)
--     niż reszta; przy dłuższej przerwie taki skok to zwykła sezonowość,
--   * inne źródła zabrały więcej, niż to miało, więc jego pozostałe dni dostały zero.
--
-- Cztery przebiegi po dobach jednego rodzaju i miary:
--   1. odczyty     → kształt: ile wypada na dobę według licznika,
--   2. rozliczenia → wynik: kształt dopasowany do sumy z faktury, a doby bez odczytów dostają resztę,
--   3. odczyty     → doby poza fakturami: odczyt minus to, co w jego okresie dały faktury,
--   4. prognozy    → doby, które zostały puste.
CREATE FUNCTION media.zuzycie_dobowe()
RETURNS TABLE (household_id uuid, rodzaj text, miara text, dzien date, ilosc double precision,
               zrodlo text, okres_dni integer, szacowana boolean)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = media, public AS $$
#variable_conflict use_column
DECLARE
  s         record;
  v_klucz   text;
  v_hh      uuid;
  v_rodzaj  text;
  v_miara   text;
  v_pocz    date;
  v_ilosc   double precision[];
  v_zrodlo  text[];
  v_okres   integer[];
  v_szac    boolean[];
  v_ksztalt double precision[];
  v_kokres  integer[];
  v_wolne   integer;
  v_zksz    integer;
  v_ksuma   double precision;
  v_cel     double precision;
  v_mnoznik double precision;
  v_prog    double precision;
  v_dlugi   boolean;
  v_pierw   integer;
  v_ostat   integer;
  v_uzyte   double precision;
  v_stawka  double precision;
  v_szacuj  boolean;
  i         integer;
BEGIN
  FOR s IN
    WITH f AS (
      SELECT f.*,
             COALESCE(f.wspolczynnik, NULLIF(f.zuzycie_kwh / NULLIF(f.zuzycie_m3, 0), 0)) AS przelicznik,
             -- Faktury stykające się dniem („do 1.03”, następna „od 1.03”): wspólny dzień należy do następnej.
             -- Ostatnia w takim ciągu kończy się tak samo, chyba że w ostatnim dniu miesiąca.
             f.okres_do + CASE WHEN f.okres_do > f.okres_od AND EXISTS (
               SELECT 1 FROM media.faktury n
                WHERE n.household_id = f.household_id AND n.rodzaj = f.rodzaj AND n.typ = f.typ AND n.id <> f.id
                  AND (n.zuzycie_m3 IS NOT NULL OR n.zuzycie_kwh IS NOT NULL)
                  AND (n.okres_od = f.okres_do OR (n.okres_do = f.okres_od AND n.okres_do > n.okres_od
                                                   AND extract(day FROM f.okres_do + 1) <> 1))) THEN 0 ELSE 1 END AS do_wyl
        FROM media.faktury f
    ), o AS (
      SELECT o.household_id, o.licznik AS rodzaj, o.id, o.created_at, o.data AS od, o.stan_m3,
             lead(o.data) OVER w AS do_wyl, lead(o.stan_m3) OVER w AS nastepny
        FROM media.odczyty o WINDOW w AS (PARTITION BY o.household_id, o.licznik ORDER BY o.data)
    ), z AS (
      SELECT f.household_id, f.rodzaj, f.id, f.created_at, f.okres_od AS od, f.do_wyl, f.zuzycie_m3 AS m3, f.zuzycie_kwh AS kwh, f.przelicznik,
             CASE f.typ WHEN 'prognoza' THEN 'prognoza' ELSE 'faktura' END AS zrodlo
        FROM f WHERE f.zuzycie_m3 IS NOT NULL OR f.zuzycie_kwh IS NOT NULL
      UNION ALL
      SELECT o.household_id, o.rodzaj, o.id, o.created_at, o.od, o.do_wyl, o.nastepny - o.stan_m3, NULL, NULL, 'odczyt'
        FROM o WHERE o.do_wyl IS NOT NULL AND o.nastepny >= o.stan_m3
    ), p AS (
      SELECT z.*, CASE WHEN z.rodzaj = 'gaz' THEN COALESCE(z.przelicznik,
               (SELECT f.przelicznik FROM f WHERE f.household_id = z.household_id AND f.rodzaj = 'gaz' AND f.przelicznik IS NOT NULL
                 ORDER BY abs((f.okres_od - z.od) + (f.do_wyl - z.do_wyl)), f.okres_od DESC, f.id LIMIT 1)) END AS prz
        FROM z
    ), m AS (
      SELECT p.*, x.miara, x.razem
        FROM p CROSS JOIN LATERAL (VALUES ('m3', COALESCE(p.m3, p.kwh / p.prz)), ('kwh', COALESCE(p.kwh, p.m3 * p.prz))) x(miara, razem)
       WHERE x.razem IS NOT NULL
    )
    SELECT m.*, x.przebieg, min(m.od) OVER g AS pocz, max(m.do_wyl) OVER g AS koniec
      FROM m CROSS JOIN LATERAL unnest(CASE m.zrodlo WHEN 'odczyt' THEN ARRAY[1, 3] WHEN 'faktura' THEN ARRAY[2] ELSE ARRAY[4] END) x(przebieg)
    WINDOW g AS (PARTITION BY m.household_id, m.rodzaj, m.miara)
     ORDER BY m.household_id, m.rodzaj, m.miara, x.przebieg, m.created_at DESC, m.id -- najnowsze pierwsze: korekta
  LOOP
    IF v_klucz IS DISTINCT FROM concat(s.household_id, s.rodzaj, s.miara) THEN
      IF v_klucz IS NOT NULL THEN
        RETURN QUERY SELECT v_hh, v_rodzaj, v_miara, v_pocz + d.nr::int - 1, d.a, d.b, d.c, d.e
          FROM unnest(v_ilosc, v_zrodlo, v_okres, v_szac) WITH ORDINALITY d(a, b, c, e, nr) WHERE d.a IS NOT NULL;
      END IF;
      v_klucz := concat(s.household_id, s.rodzaj, s.miara);
      v_hh := s.household_id; v_rodzaj := s.rodzaj; v_miara := s.miara; v_pocz := s.pocz;
      v_ilosc := array_fill(NULL::double precision, ARRAY[s.koniec - s.pocz]);
      v_ksztalt := v_ilosc;
      v_kokres := array_fill(NULL::integer, ARRAY[s.koniec - s.pocz]);
      v_zrodlo := array_fill(NULL::text, ARRAY[s.koniec - s.pocz]);
      v_okres := array_fill(NULL::integer, ARRAY[s.koniec - s.pocz]);
      v_szac := array_fill(NULL::boolean, ARRAY[s.koniec - s.pocz]);
    END IF;

    IF s.przebieg = 1 THEN
      FOR i IN s.od - v_pocz + 1 .. s.do_wyl - v_pocz LOOP
        v_ksztalt[i] := s.razem / (s.do_wyl - s.od);
        v_kokres[i] := s.do_wyl - s.od;
      END LOOP;
      CONTINUE;
    END IF;

    -- Doby wolne (w tym z kształtem z odczytów) i to, co w tym okresie policzyły wcześniejsze źródła.
    v_wolne := 0; v_zksz := 0; v_ksuma := 0; v_uzyte := 0; v_pierw := NULL; v_dlugi := false;
    FOR i IN s.od - v_pocz + 1 .. s.do_wyl - v_pocz LOOP
      IF v_ilosc[i] IS NOT NULL THEN
        v_uzyte := v_uzyte + v_ilosc[i];
      ELSIF s.przebieg = 2 AND v_ksztalt[i] IS NOT NULL THEN
        v_zksz := v_zksz + 1;
        v_ksuma := v_ksuma + v_ksztalt[i];
        v_dlugi := v_dlugi OR v_kokres[i] > s.do_wyl - s.od;
      ELSE
        v_wolne := v_wolne + 1;
        v_pierw := COALESCE(v_pierw, i);
        v_ostat := i;
      END IF;
    END LOOP;
    v_prog := 2 * CASE WHEN s.miara = 'kwh' THEN COALESCE(s.prz, 11) ELSE 1 END; -- 2 m³, także w kWh
    IF s.przebieg = 3 AND v_wolne = 0 AND abs(v_uzyte - s.razem) > GREATEST(v_prog, 0.2 * v_uzyte) THEN
      -- Faktury pokryły cały okres odczytu i razem mówią co innego niż licznik.
      FOR i IN s.od - v_pocz + 1 .. s.do_wyl - v_pocz LOOP v_szac[i] := true; END LOOP;
    END IF;
    CONTINUE WHEN v_wolne + v_zksz = 0;

    v_cel := GREATEST(0, s.razem - v_uzyte);
    v_mnoznik := 1;
    v_szacuj := false;
    IF s.przebieg = 4 THEN
      v_stawka := s.razem / (s.do_wyl - s.od); -- prognoza to średnia, nie rozlicza się jej co do reszty
    ELSIF v_wolne > 0 AND v_ksuma <= v_cel + 0.001 * v_prog THEN -- luz na zaokrąglenia sumy ułamków
      v_stawka := GREATEST(0, v_cel - v_ksuma) / v_wolne;
      v_szacuj := v_zksz > 0 AND v_wolne <= 10 AND NOT v_dlugi
                  AND (v_stawka > 3 * v_ksuma / v_zksz OR v_stawka < v_ksuma / v_zksz / 3)
                  AND abs(v_stawka - v_ksuma / v_zksz) * v_wolne > v_prog;
    ELSIF v_ksuma > 0 THEN
      -- Odczyty pokrywają cały okres albo dają więcej niż faktura: zostaje ich rozkład, suma z faktury,
      -- a na dni bez odczytu nie ma już czego dać.
      v_stawka := 0;
      v_mnoznik := v_cel / v_ksuma;
      v_szacuj := (NOT v_dlugi AND abs(v_ksuma - v_cel) > GREATEST(v_prog, 0.2 * v_cel))
                  OR (v_wolne > 0 AND v_ksuma - v_cel > 0.01 * v_prog);
    ELSE
      -- Według odczytów zero, według faktury nie: nie ma czego skalować.
      v_stawka := v_cel / (v_wolne + v_zksz);
      v_mnoznik := NULL;
      v_szacuj := v_cel > v_prog;
    END IF;
    v_szacuj := v_szacuj OR v_uzyte > s.razem + 0.01 * v_prog;
    -- Odczyt wystaje za faktury o kilka dni, a te musiałyby zużyć ponad 3 razy więcej niż reszta:
    -- różnica to sprzeczność z fakturami, więc oznaczamy cały okres odczytu.
    IF s.przebieg = 3 AND v_wolne <= 10
       AND v_stawka > 3 * v_uzyte / NULLIF(s.do_wyl - s.od - v_wolne, 0)
       AND (v_stawka - v_uzyte / NULLIF(s.do_wyl - s.od - v_wolne, 0)) * v_wolne > v_prog THEN
      v_szacuj := true;
      FOR i IN s.od - v_pocz + 1 .. s.do_wyl - v_pocz LOOP v_szac[i] := true; END LOOP;
    END IF;

    FOR i IN s.od - v_pocz + 1 .. s.do_wyl - v_pocz LOOP
      CONTINUE WHEN v_ilosc[i] IS NOT NULL;
      IF s.przebieg = 2 AND v_ksztalt[i] IS NOT NULL THEN
        v_ilosc[i] := COALESCE(v_ksztalt[i] * v_mnoznik, v_stawka);
        v_zrodlo[i] := 'odczyt'; v_okres[i] := LEAST(v_kokres[i], s.do_wyl - s.od);
      ELSE
        v_ilosc[i] := v_stawka;
        v_zrodlo[i] := s.zrodlo; v_okres[i] := v_ostat - v_pierw + 1;
      END IF;
      v_szac[i] := v_szacuj OR s.przebieg = 4 OR v_okres[i] > 45;
    END LOOP;
  END LOOP;
  IF v_klucz IS NOT NULL THEN
    RETURN QUERY SELECT v_hh, v_rodzaj, v_miara, v_pocz + d.nr::int - 1, d.a, d.b, d.c, d.e
      FROM unnest(v_ilosc, v_zrodlo, v_okres, v_szac) WITH ORDINALITY d(a, b, c, e, nr) WHERE d.a IS NOT NULL;
  END IF;
END $$;
REVOKE ALL ON FUNCTION media.zuzycie_dobowe() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION media.zuzycie_dobowe() TO authenticated, service_role;

-- ═══════════════════════════════════════════
-- 4. v_zuzycie_miesieczne
-- ═══════════════════════════════════════════
-- Opis danych (dni, źródła, oznaczenia) dotyczy m³, a w miesiącu bez żadnych m³ kWh.
-- kWh za inną liczbę dni niż m³ jest NULL: w tabeli nie staną obok siebie różne okresy.
CREATE VIEW media.v_zuzycie_miesieczne WITH (security_invoker = true) AS
WITH miary AS (
  SELECT household_id, rodzaj, miara, date_trunc('month', dzien::timestamp)::date AS miesiac,
         sum(ilosc) AS ilosc, count(*)::int AS dni,
         (count(*) FILTER (WHERE zrodlo = 'odczyt'))::int AS dni_z_odczytow,
         (count(*) FILTER (WHERE zrodlo = 'prognoza'))::int AS dni_z_prognozy,
         max(okres_dni) AS najdluzszy_okres_dni, bool_or(szacowana) AS szacowany
    FROM media.zuzycie_dobowe() GROUP BY 1, 2, 3, 4
), glowna AS (
  SELECT DISTINCT ON (household_id, rodzaj, miesiac) * FROM miary
   ORDER BY household_id, rodzaj, miesiac, (miara = 'm3') DESC
)
SELECT g.household_id, g.rodzaj, g.miesiac,
       CASE WHEN g.miara = 'm3' THEN round(g.ilosc::numeric, 3) END AS zuzycie_m3,
       round(k.ilosc::numeric, 1) AS zuzycie_kwh,
       g.dni AS dni_z_danymi,
       (g.miesiac + interval '1 month')::date - g.miesiac AS dni_miesiaca,
       g.dni_z_odczytow, g.dni_z_prognozy, g.najdluzszy_okres_dni,
       g.dni = (g.miesiac + interval '1 month')::date - g.miesiac AS pelny,
       g.szacowany OR COALESCE(k.szacowany, false) AS szacowany
  FROM glowna g
  LEFT JOIN miary k ON k.household_id = g.household_id AND k.rodzaj = g.rodzaj AND k.miesiac = g.miesiac
                   AND k.miara = 'kwh' AND k.dni = g.dni;
COMMENT ON VIEW media.v_zuzycie_miesieczne IS
  'Zużycie gazu, wody i ilość ścieków po miesiącach, zgodne z sumami faktur. pelny = dane z każdego dnia; szacowany = prognoza, ponad 45 dni rozłożone po równo albo odczyty przeczą fakturze';

REVOKE ALL ON media.v_faktury, media.v_zuzycie_miesieczne FROM PUBLIC, anon;
GRANT SELECT ON media.v_faktury, media.v_zuzycie_miesieczne TO authenticated, service_role;
