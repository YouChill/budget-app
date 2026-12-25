-- Model zwrotu inwestycji PV + pompa ciepła (#169, epik #172) — wzory 1:1
-- z arkusza właściciela (zakładki „Parametry” i „Roczne”). Bez cache: każda
-- zmiana w energia.inwestycja / taryfy / ceny_wegla od razu zmienia wynik.
--
-- Podział (rdzeń nie czyta tabel — da się go zasilić dowolnymi wartościami rocznymi):
--   model_zwrotu_rdzen(…)               wartości roczne + parametry → model rok po roku
--   model_zwrotu_podsumowanie_rdzen(…)  model → data zwrotu, okres, krotność, przepływy
--   model_zwrotu_dane_roczne()          odczyty z bazy → sumy roczne i ich kompletność
--   model_zwrotu_ceny_pradu()           taryfy → cena kWh dla każdego roku
--   model_zwrotu(p_horyzont)            to, co woła front: dane + ceny + rdzeń
--   model_zwrotu_podsumowanie(p_horyzont)
--
-- Wszystkie: SECURITY INVOKER (RLS tabel bazowych), search_path pusty, EXECUTE
-- tylko authenticated i service_role. Gospodarstwo z public.profiles po auth.uid();
-- wywołanie bez zalogowanego użytkownika zwraca 0 wierszy.
-- jit = off w funkcjach czytających tabele: przy ~41 tys. godzin sama kompilacja
-- JIT trwa ok. 2 s, a zapytanie bez niej ok. 0,1 s.
-- Rollback: supabase/rollbacks/20261225160000_energia_model_zwrotu.sql.

-- ═══════════════════════════════════════════
-- 1. Rdzeń: wartości roczne → model rok po roku
-- ═══════════════════════════════════════════
-- p_lata: tablica JSON obiektów {rok, pobor, produkcja, oddanie, cena_kwh, cena_wegla};
-- każde pole poza rok może być puste. Rok z poborem i oddaniem = „Dane”; pozostałe
-- lata to prognoza ze średniej z p_lata_sredniej ostatnich lat z danymi (AVG pomija
-- puste, jak ŚREDNIA w arkuszu). Ceny po ostatnim roku ze znaną ceną: cena tego
-- roku × (1 + wzrost)^n; wzrost w procentach (5 = 5%), NULL = 0. Luka w cenach
-- wcześniej zostaje pusta. p_rok_pompy: pierwszy rok liczony z pompą, NULL = bez pompy.
CREATE OR REPLACE FUNCTION energia.model_zwrotu_rdzen(
  p_lata              jsonb,
  p_rok_od            int,
  p_horyzont          int,
  p_koszt_netto       numeric,
  p_wspolczynnik      numeric,
  p_lata_sredniej     int,
  p_rok_pompy         int,
  p_zuzycie_bazowe    numeric,
  p_wegiel_t_rok      numeric,
  p_wzrost_cen_pradu  numeric,
  p_wzrost_cen_wegla  numeric
) RETURNS TABLE (
  rok int, czy_prognoza boolean,
  pobor numeric, produkcja numeric, oddanie numeric,
  cena_kwh numeric, cena_wegla numeric,
  rachunek numeric, rachunek_bez numeric, wegiel numeric,
  oszczednosc numeric, skumulowana numeric, pozostalo numeric,
  autokonsumpcja numeric, zuzycie numeric, z_pompa boolean
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH wej AS (
    SELECT x.*
    FROM jsonb_to_recordset(coalesce(p_lata, '[]'::jsonb))
      AS x(rok int, pobor numeric, produkcja numeric, oddanie numeric, cena_kwh numeric, cena_wegla numeric)
  ),
  dane AS (
    SELECT w.rok, w.pobor, w.produkcja, w.oddanie FROM wej w
    WHERE w.pobor IS NOT NULL AND w.oddanie IS NOT NULL AND w.rok >= p_rok_od
  ),
  srednia AS (
    SELECT avg(o.pobor) AS pobor, avg(o.produkcja) AS produkcja, avg(o.oddanie) AS oddanie
    FROM (SELECT * FROM dane d ORDER BY d.rok DESC LIMIT p_lata_sredniej) o
  ),
  prad_ost  AS (SELECT w.rok, w.cena_kwh   FROM wej w WHERE w.cena_kwh   IS NOT NULL ORDER BY w.rok DESC LIMIT 1),
  wegiel_ost AS (SELECT w.rok, w.cena_wegla FROM wej w WHERE w.cena_wegla IS NOT NULL ORDER BY w.rok DESC LIMIT 1),
  lata AS (
    SELECT g.rok,
           d.rok IS NULL AS czy_prognoza,
           CASE WHEN d.rok IS NULL THEN s.pobor     ELSE d.pobor     END AS pobor,
           CASE WHEN d.rok IS NULL THEN s.produkcja ELSE d.produkcja END AS produkcja,
           CASE WHEN d.rok IS NULL THEN s.oddanie   ELSE d.oddanie   END AS oddanie,
           CASE WHEN g.rok > po.rok
                THEN po.cena_kwh * (1 + coalesce(p_wzrost_cen_pradu, 0) / 100) ^ (g.rok - po.rok)
                ELSE w.cena_kwh END AS cena_kwh,
           CASE WHEN g.rok > wo.rok
                THEN wo.cena_wegla * (1 + coalesce(p_wzrost_cen_wegla, 0) / 100) ^ (g.rok - wo.rok)
                ELSE w.cena_wegla END AS cena_wegla,
           coalesce(g.rok >= p_rok_pompy, false) AS z_pompa
    -- NULL = domyślny horyzont; górna granica 2100 jak w CHECK na ceny_wegla.rok
    FROM generate_series(p_rok_od, least(coalesce(p_horyzont, 2035), 2100)) AS g(rok)
    CROSS JOIN srednia s
    LEFT JOIN dane d ON d.rok = g.rok
    LEFT JOIN wej w ON w.rok = g.rok
    LEFT JOIN prad_ost po ON true
    LEFT JOIN wegiel_ost wo ON true
  ),
  zuz AS (
    SELECT l.*, l.produkcja - l.oddanie AS autokonsumpcja, l.pobor + l.produkcja - l.oddanie AS zuzycie
    FROM lata l
  ),
  kwoty AS (
    SELECT z.*,
           -- nie greatest(0, …): pomija NULL, więc brak danych dałby rachunek 0 zł
           CASE WHEN z.pobor < z.oddanie * p_wspolczynnik THEN 0
                ELSE z.pobor - z.oddanie * p_wspolczynnik END * z.cena_kwh AS rachunek,
           z.cena_kwh * CASE WHEN z.z_pompa THEN p_zuzycie_bazowe
                             ELSE coalesce(z.zuzycie, z.pobor) END AS rachunek_bez,
           CASE WHEN z.z_pompa THEN p_wegiel_t_rok * z.cena_wegla ELSE 0 END AS wegiel
    FROM zuz z
  ),
  oszcz AS (
    SELECT k.*, (k.rachunek_bez - k.rachunek) + k.wegiel AS oszczednosc FROM kwoty k
  ),
  narast AS (
    -- brak ceny lub parametru w którymś roku → od niego suma jest pusta, nie zaniżona
    SELECT o.*, CASE WHEN bool_or(o.oszczednosc IS NULL) OVER w THEN NULL
                     ELSE sum(o.oszczednosc) OVER w END AS skumulowana
    FROM oszcz o WINDOW w AS (ORDER BY o.rok)
  )
  SELECT n.rok, n.czy_prognoza, n.pobor, n.produkcja, n.oddanie, n.cena_kwh, n.cena_wegla,
         n.rachunek, n.rachunek_bez, n.wegiel, n.oszczednosc, n.skumulowana,
         p_koszt_netto - n.skumulowana, n.autokonsumpcja, n.zuzycie, n.z_pompa
  FROM narast n
  ORDER BY n.rok
$$;

-- ═══════════════════════════════════════════
-- 2. Rdzeń podsumowania: model → data zwrotu i wskaźniki
-- ═══════════════════════════════════════════
-- p_model: jsonb_agg(to_jsonb(m)) z wierszy model_zwrotu_rdzen / model_zwrotu.
-- Zwrot następuje w pierwszym roku, w którym suma narastająca pokrywa koszt;
-- część roku = brakująca kwota z początku roku / oszczędność tego roku.
-- data_zwrotu = 1 stycznia tego roku + część roku × 365 dni; okres_zwrotu_lat =
-- dni od uruchomienia / 365,25. Obie NULL, gdy zwrotu nie ma do horyzontu; data nie
-- jest wcześniejsza niż uruchomienie.
-- lat_prognozy_w_historii: ile lat przed ostatnim rokiem danych to prognoza (rok
-- niepełny w środku historii) — tyle lat szacunku jest w zaoszczedzone.
-- IRR liczy front (#169, #170) z tablicy przeplywy: [−koszt, oszczędność roku 1, 2, …].
CREATE OR REPLACE FUNCTION energia.model_zwrotu_podsumowanie_rdzen(
  p_model              jsonb,
  p_koszt_netto        numeric,
  p_data_uruchomienia  date,
  p_lata_sredniej      int
) RETURNS TABLE (
  koszt_netto numeric, ostatni_rok_danych int, zaoszczedzone numeric, pozostalo numeric,
  data_zwrotu date, okres_zwrotu_lat numeric, oszczednosc_roczna numeric,
  krotnosc numeric, przeplywy numeric[], lat_prognozy_w_historii int
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH m AS (
    SELECT x.*
    FROM jsonb_to_recordset(coalesce(p_model, '[]'::jsonb))
      AS x(rok int, czy_prognoza boolean, oszczednosc numeric, skumulowana numeric)
  ),
  ostatni AS (
    SELECT d.rok, d.skumulowana FROM m d WHERE NOT d.czy_prognoza ORDER BY d.rok DESC LIMIT 1
  ),
  zwrot AS (
    SELECT z.rok,
           coalesce((p_koszt_netto - (z.skumulowana - z.oszczednosc)) / nullif(z.oszczednosc, 0), 0) AS czesc
    FROM m z WHERE z.skumulowana >= p_koszt_netto ORDER BY z.rok LIMIT 1
  )
  SELECT p_koszt_netto,
         o.rok,
         o.skumulowana,
         p_koszt_netto - o.skumulowana,
         d.data_zwrotu,
         round((d.data_zwrotu - p_data_uruchomienia) / 365.25, 2),
         (SELECT avg(a.oszczednosc)
          FROM (SELECT d.oszczednosc FROM m d WHERE NOT d.czy_prognoza ORDER BY d.rok DESC LIMIT p_lata_sredniej) a),
         (SELECT k.skumulowana FROM m k ORDER BY k.rok DESC LIMIT 1) / nullif(p_koszt_netto, 0),
         (SELECT -p_koszt_netto || array_agg(f.oszczednosc ORDER BY f.rok) FROM m f),
         (SELECT count(*)::int FROM m h WHERE h.czy_prognoza AND h.rok < o.rok)
  FROM (SELECT 1) jeden
  LEFT JOIN ostatni o ON true
  LEFT JOIN (SELECT greatest(make_date(z.rok, 1, 1) + round(z.czesc * 365)::int, p_data_uruchomienia) AS data_zwrotu
             FROM zwrot z) d ON true
$$;

-- ═══════════════════════════════════════════
-- 3. Dane roczne z bazy
-- ═══════════════════════════════════════════
-- Granica źródeł (#166): miesiące do 2022-03 z odczyty_miesieczne, od 2022-04
-- pobór i oddanie WYŁĄCZNIE z licznika po bilansowaniu (podstawa rozliczenia);
-- produkcja zawsze z odczyty_miesieczne. Nic nie jest liczone dwa razy.
--
-- Miesiąc pełny:
--   * do 2022-03: są pobór i oddanie,
--   * od 2022-04: wartości po bilansowaniu sięgają od pierwszej do ostatniej
--     godziny miesiąca (miesiąc w toku nigdy nie jest pełny), a w środku brakuje
--     najwyżej 72 godzin. Szacunki i dni bez wartości surowych się liczą;
--     brakująca godzina jesiennej zmiany czasu mieści się w limicie.
-- Rok pełny = 12 pełnych miesięcy i najwyżej 168 brakujących godzin łącznie.
-- godzin_bez_odczytu obejmuje też miesiące bez żadnego wiersza, do końca ostatniego
-- miesiąca z danymi licznika. Dla niepełnego roku pobor/oddanie to suma tego,
-- co jest (kontrola danych) — model ich nie używa. Produkcja tylko z 12 miesięcy.
CREATE OR REPLACE FUNCTION energia.model_zwrotu_dane_roczne()
RETURNS TABLE (
  rok int, pelny boolean, pobor numeric, produkcja numeric, oddanie numeric,
  miesiecy_pelnych int, miesiecy_produkcji int, godzin_bez_odczytu int, godzin_szacunku int
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET jit = off AS $$
  WITH gosp AS (
    SELECT p.household_id FROM public.profiles p WHERE p.id = (SELECT auth.uid())
  ),
  godziny AS (
    SELECT l.od, l.pobor_bil_kwh, l.oddanie_bil_kwh, l.szacunek,
           date_trunc('month', l.od AT TIME ZONE 'Europe/Warsaw')::date AS miesiac
    FROM energia.licznik_godzinowy l
    WHERE l.household_id = (SELECT g.household_id FROM gosp g)
      AND l.od >= timestamp '2022-04-01' AT TIME ZONE 'Europe/Warsaw'
      AND l.pobor_bil_kwh IS NOT NULL AND l.oddanie_bil_kwh IS NOT NULL
  ),
  z_licznika AS (
    SELECT h.miesiac, sum(h.pobor_bil_kwh) AS pobor, sum(h.oddanie_bil_kwh) AS oddanie,
           count(*) AS godzin, count(*) FILTER (WHERE h.szacunek) AS szacunku,
           min(h.od) AS pierwsza, max(h.od) AS ostatnia
    FROM godziny h GROUP BY h.miesiac
  ),
  zakres AS (
    SELECT min(z.pierwsza) AS pierwsza, max(z.ostatnia) AS ostatnia,
           greatest(date '2022-04-01', date_trunc('year', min(z.miesiac)::timestamp)::date) AS od_miesiaca,
           max(z.miesiac) AS do_miesiaca
    FROM z_licznika z
  ),
  kalendarz AS (
    SELECT g.m::date AS miesiac
    FROM zakres q CROSS JOIN LATERAL generate_series(q.od_miesiaca::timestamp, q.do_miesiaca::timestamp, interval '1 month') AS g(m)
  ),
  miesiace AS (
    SELECT c.miesiac, z.pobor, z.oddanie, coalesce(z.szacunku, 0) AS szacunku, b.brak,
           q.pierwsza <= b.poczatek AND q.ostatnia >= b.koniec - interval '1 hour' AND b.brak <= 72 AS pelny
    FROM kalendarz c
    LEFT JOIN z_licznika z ON z.miesiac = c.miesiac
    CROSS JOIN zakres q
    CROSS JOIN LATERAL (
      SELECT k.poczatek, k.koniec, extract(epoch FROM k.koniec - k.poczatek) / 3600 - coalesce(z.godzin, 0) AS brak
      FROM (SELECT c.miesiac::timestamp AT TIME ZONE 'Europe/Warsaw' AS poczatek,
                   (c.miesiac + interval '1 month') AT TIME ZONE 'Europe/Warsaw' AS koniec) k
    ) b
    UNION ALL
    SELECT o.miesiac, o.pobor_kwh, o.oddanie_kwh, 0, 0,
           o.pobor_kwh IS NOT NULL AND o.oddanie_kwh IS NOT NULL
    FROM energia.odczyty_miesieczne o
    WHERE o.household_id = (SELECT g.household_id FROM gosp g) AND o.miesiac < date '2022-04-01'
  ),
  siec AS (
    SELECT extract(year FROM m.miesiac)::int AS rok, sum(m.pobor) AS pobor, sum(m.oddanie) AS oddanie,
           count(*) FILTER (WHERE m.pelny)::int AS pelnych, sum(m.brak)::int AS brak, sum(m.szacunku)::int AS szacunku
    FROM miesiace m GROUP BY 1
  ),
  pv AS (
    SELECT extract(year FROM o.miesiac)::int AS rok, sum(o.produkcja_kwh) AS produkcja,
           count(o.produkcja_kwh)::int AS miesiecy
    FROM energia.odczyty_miesieczne o
    WHERE o.household_id = (SELECT g.household_id FROM gosp g)
    GROUP BY 1
  )
  SELECT s.rok, s.pelnych = 12 AND s.brak <= 168, s.pobor, CASE WHEN pv.miesiecy = 12 THEN pv.produkcja END, s.oddanie,
         s.pelnych, coalesce(pv.miesiecy, 0), s.brak, s.szacunku
  FROM siec s LEFT JOIN pv ON pv.rok = s.rok
  ORDER BY s.rok
$$;

-- ═══════════════════════════════════════════
-- 4. Cena kWh w roku
-- ═══════════════════════════════════════════
-- Jedna cena roku dla obu rachunków (z instalacją i bez), średnia ważona z okresów
-- taryf przypadających na dany rok. Waga okresu zależy od roku (kolumna metoda):
--   limit — w roku jest taryfa z limitem mrożenia: cena hipotetycznego domu BEZ
--           instalacji („wariant B” z arkusza). zuzycie_bazowe_kwh rozłożone równo
--           na 12 miesięcy (miesiąc częściowy wg dni); w okresie taryfy zużycie do
--           limitu po cenie podstawowej, reszta po cenie ponad limit. Obejmuje cały
--           rok, także okresy bez limitu;
--   pobor — rok pełny: faktyczny pobór dzień po dniu (do 2022-03 miesięczny,
--           równo na dni miesiąca);
--   dni   — rok prognozy: liczba dni.
-- Taryfa bez daty końca jest znana do końca bieżącego roku; dalsze lata wylicza
-- rdzeń ze wzrostu cen. Limit okresu przechodzącego przez Nowy Rok dzieli się
-- proporcjonalnie do miesięcy, a limit taryfy bez daty końca obowiązuje co rok.
-- dni_bez_taryfy > 0: cena roku pochodzi tylko z dni objętych taryfą (rok w całości
-- bez taryfy między taryfami ma cenę NULL).
CREATE OR REPLACE FUNCTION energia.model_zwrotu_ceny_pradu()
RETURNS TABLE (rok int, cena_kwh numeric, metoda text, dni_bez_taryfy int)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET jit = off AS $$
  WITH gosp AS (
    SELECT p.household_id FROM public.profiles p WHERE p.id = (SELECT auth.uid())
  ),
  pelne AS MATERIALIZED (
    SELECT d.rok FROM energia.model_zwrotu_dane_roczne() d WHERE d.pelny
  ),
  okresy AS (
    SELECT y.rok, k.od, k.do_, t.cena_kwh_brutto AS cena, t.cena_ponad_limit_brutto AS cena_ponad,
           k.miesiecy,
           CASE WHEN t."do" IS NULL THEN t.limit_kwh ELSE t.limit_kwh * k.miesiecy / sum(k.miesiecy) OVER (PARTITION BY t.id) END AS limit_kwh,
           CASE WHEN bool_or(t.limit_kwh IS NOT NULL) OVER (PARTITION BY y.rok) THEN 'limit'
                WHEN y.rok IN (SELECT p.rok FROM pelne p) THEN 'pobor'
                ELSE 'dni' END AS metoda
    FROM energia.taryfy t
    CROSS JOIN LATERAL (SELECT coalesce(t."do", make_date(greatest(
        extract(year FROM t.od), extract(year FROM now() AT TIME ZONE 'Europe/Warsaw'))::int, 12, 31)) AS koniec) e
    CROSS JOIN LATERAL generate_series(extract(year FROM t.od)::int, extract(year FROM e.koniec)::int) AS y(rok)
    -- długość okresu w miesiącach: różnica numerów miesięcy z częścią ułamkową wg dni
    CROSS JOIN LATERAL (
      SELECT o.od, o.do_, n2.nr - n1.nr AS miesiecy
      FROM (SELECT greatest(t.od, make_date(y.rok, 1, 1)) AS od, least(e.koniec, make_date(y.rok, 12, 31)) AS do_) o
      CROSS JOIN LATERAL (SELECT extract(year FROM o.od) * 12 + extract(month FROM o.od) + (extract(day FROM o.od) - 1)
        / extract(day FROM date_trunc('month', o.od::timestamp) + interval '1 month - 1 day') AS nr) n1
      CROSS JOIN LATERAL (SELECT extract(year FROM o.do_) * 12 + extract(month FROM o.do_) + extract(day FROM o.do_)
        / extract(day FROM date_trunc('month', o.do_::timestamp) + interval '1 month - 1 day') AS nr) n2
    ) k
    WHERE t.household_id = (SELECT g.household_id FROM gosp g)
  ),
  dni AS MATERIALIZED (
    SELECT (l.od AT TIME ZONE 'Europe/Warsaw')::date AS dzien, sum(l.pobor_bil_kwh) AS kwh
    FROM energia.licznik_godzinowy l
    WHERE l.household_id = (SELECT g.household_id FROM gosp g)
      AND l.od >= timestamp '2022-04-01' AT TIME ZONE 'Europe/Warsaw'
    GROUP BY 1
  ),
  wagi AS (
    SELECT o.*,
           CASE o.metoda
             WHEN 'limit' THEN (SELECT i.zuzycie_bazowe_kwh FROM energia.inwestycja i
                                WHERE i.household_id = (SELECT g.household_id FROM gosp g)) * o.miesiecy / 12
             WHEN 'dni' THEN o.do_ - o.od + 1
             ELSE coalesce((SELECT sum(x.kwh) FROM dni x WHERE x.dzien BETWEEN o.od AND o.do_), 0)
                + coalesce((SELECT sum(m.pobor_kwh * (least(o.do_, z.koniec) - greatest(o.od, m.miesiac) + 1)
                                       / (z.koniec - m.miesiac + 1))
                            FROM energia.odczyty_miesieczne m
                            CROSS JOIN LATERAL (SELECT (m.miesiac + interval '1 month')::date - 1 AS koniec) z
                            WHERE m.household_id = (SELECT g.household_id FROM gosp g)
                              AND m.miesiac < date '2022-04-01'
                              AND m.miesiac <= o.do_ AND z.koniec >= o.od), 0)
           END AS kwh
    FROM okresy o
  )
  SELECT y.rok,
         sum(CASE WHEN w.kwh > w.limit_kwh THEN w.limit_kwh * w.cena + (w.kwh - w.limit_kwh) * w.cena_ponad
                  ELSE w.kwh * w.cena END) / nullif(sum(w.kwh), 0),
         min(w.metoda),
         (extract(doy FROM make_date(y.rok, 12, 31)) - coalesce(sum(w.do_ - w.od + 1), 0))::int
  FROM (SELECT min(k.rok) AS od, max(k.rok) AS do_ FROM wagi k) z
  CROSS JOIN LATERAL generate_series(z.od, z.do_) AS y(rok)
  LEFT JOIN wagi w ON w.rok = y.rok
  GROUP BY y.rok ORDER BY y.rok
$$;

-- ═══════════════════════════════════════════
-- 5. Model na danych gospodarstwa
-- ═══════════════════════════════════════════
-- Lata sprzed uruchomienia pomija rdzeń. Rok pompy: rok montażu z energia.instalacja,
-- a przy montażu po 30.06 — następny.
CREATE OR REPLACE FUNCTION energia.model_zwrotu(p_horyzont int DEFAULT 2035)
RETURNS TABLE (
  rok int, czy_prognoza boolean,
  pobor numeric, produkcja numeric, oddanie numeric,
  cena_kwh numeric, cena_wegla numeric,
  rachunek numeric, rachunek_bez numeric, wegiel numeric,
  oszczednosc numeric, skumulowana numeric, pozostalo numeric,
  autokonsumpcja numeric, zuzycie numeric, z_pompa boolean
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET jit = off AS $$
  WITH i AS (
    SELECT v.*,
           (SELECT extract(year FROM min(s.od) + interval '6 months')::int
            FROM energia.instalacja s
            WHERE s.household_id = v.household_id AND s.typ = 'pompa') AS rok_pompy
    FROM energia.inwestycja v
    WHERE v.household_id = (SELECT p.household_id FROM public.profiles p WHERE p.id = (SELECT auth.uid()))
      AND v.data_uruchomienia IS NOT NULL
  ),
  wegiel AS (
    SELECT c.rok::int AS rok, c.cena_t_brutto FROM i JOIN energia.ceny_wegla c ON c.household_id = i.household_id
  ),
  wejscie AS (
    SELECT jsonb_agg(jsonb_build_object('rok', rok, 'pobor', d.pobor, 'produkcja', d.produkcja, 'oddanie', d.oddanie,
                                        'cena_kwh', c.cena_kwh, 'cena_wegla', w.cena_t_brutto)) AS lata
    FROM (SELECT * FROM energia.model_zwrotu_dane_roczne() r WHERE r.pelny) d
    FULL JOIN energia.model_zwrotu_ceny_pradu() c USING (rok)
    FULL JOIN wegiel w USING (rok)
  )
  SELECT r.*
  FROM i CROSS JOIN wejscie w
  CROSS JOIN LATERAL energia.model_zwrotu_rdzen(
    w.lata, extract(year FROM i.data_uruchomienia)::int, p_horyzont, i.koszt_netto, i.wspolczynnik_netmetering,
    i.lata_sredniej::int, i.rok_pompy, i.zuzycie_bazowe_kwh, i.wegiel_t_rok, i.wzrost_cen_pradu, i.wzrost_cen_wegla) r
  ORDER BY r.rok
$$;

CREATE OR REPLACE FUNCTION energia.model_zwrotu_podsumowanie(p_horyzont int DEFAULT 2035)
RETURNS TABLE (
  koszt_netto numeric, ostatni_rok_danych int, zaoszczedzone numeric, pozostalo numeric,
  data_zwrotu date, okres_zwrotu_lat numeric, oszczednosc_roczna numeric,
  krotnosc numeric, przeplywy numeric[], lat_prognozy_w_historii int
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET jit = off AS $$
  SELECT s.*
  FROM energia.inwestycja i
  CROSS JOIN LATERAL energia.model_zwrotu_podsumowanie_rdzen(
    (SELECT jsonb_agg(to_jsonb(m)) FROM energia.model_zwrotu(p_horyzont) m),
    i.koszt_netto, i.data_uruchomienia, i.lata_sredniej::int) s
  WHERE i.household_id = (SELECT p.household_id FROM public.profiles p WHERE p.id = (SELECT auth.uid()))
    AND i.data_uruchomienia IS NOT NULL
$$;

COMMENT ON FUNCTION energia.model_zwrotu(int) IS 'Model zwrotu PV + pompa rok po roku do horyzontu (#169)';
COMMENT ON FUNCTION energia.model_zwrotu_podsumowanie(int) IS 'Data zwrotu, okres, oszczędność roczna, krotność i przepływy do IRR (#169)';
COMMENT ON FUNCTION energia.model_zwrotu_dane_roczne() IS 'Sumy roczne poboru, oddania i produkcji z kompletnością danych (#169)';
COMMENT ON FUNCTION energia.model_zwrotu_ceny_pradu() IS 'Cena kWh w roku i metoda ważenia taryf: limit / pobor / dni (#169)';

-- ═══════════════════════════════════════════
-- 6. Uprawnienia
-- ═══════════════════════════════════════════
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'energia'::regnamespace AND p.proname LIKE 'model\_zwrotu%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
