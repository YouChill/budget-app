-- Widoki analityczne modułu Prąd (#168, epik #172): doby, miesiące, sezony,
-- profil doby, efekt zmian ustawień i „Wydajność” (wersja przybliżona).
-- Tylko odczyt — bez nowych tabel i danych.
--
-- Zasady wspólne:
--  * security_invoker = true → RLS z tabel bazowych, każdy widok niesie household_id;
--  * doba i miesiąc w strefie Europe/Warsaw (doby 23/25 h przy zmianie czasu);
--  * NULL = brak odczytu, nie 0. UWAGA: GREATEST/LEAST pomijają NULL
--    (GREATEST(0, NULL) = 0), dlatego przed każdym jest sprawdzenie NULL;
--  * granica źródeł (#166): pobór i oddanie do 2022-03 z odczyty_miesieczne,
--    od 2022-04-01 WYŁĄCZNIE z licznik_godzinowy (od tej daty są wartości po
--    bilansowaniu). Z odczytów od 2022-04 brana jest tylko produkcja PV, o ile jest;
--  * wskaźniki pompy liczone tylko z dni, w których są jednocześnie dane pompy
--    i pogody — licznik i mianownik obejmują te same dni;
--  * temperatura: stopniodni i dni grzewcze z pogody (ERA5), regresja i efekt
--    zmian z czujnika pompy (jak w arkuszu). Bez pogody wskaźniki są NULL.
--
-- Progi (świadomie w jednym opisie, w SQL są literałami):
--   12°C   — dzień grzewczy (regresja, profil doby, efekt zmian),
--   50/300 — minimum stopniodni w miesiącu / sezonie dla kWh na stopniodzień,
--   20     — minimum dni regresji,
--   95%    — udział dni z danymi, od którego sezon jest „pełny” (i minimum dni
--            pompy w miesiącu dla udziału w zużyciu domu),
--   99%    — minimum godzin licznika w miesiącu dla autokonsumpcji i zużycia domu
--            (produkcja obejmuje cały miesiąc, więc luka w liczniku je zawyża),
--   30     — minimum wspólnych dni w porównaniu CWU i PV sezon do sezonu.
--
-- Rollback: supabase/rollbacks/20261225150000_energia_widoki.sql.

-- ═══════════════════════════════════════════
-- 1. v_dzienne — jedna doba
-- ═══════════════════════════════════════════
-- Wiersz powstaje, gdy dla doby jest cokolwiek: licznik, pompa albo pogoda.
CREATE OR REPLACE VIEW energia.v_dzienne WITH (security_invoker = true) AS
WITH licznik AS (
  SELECT household_id,
         (od AT TIME ZONE 'Europe/Warsaw')::date AS data,
         sum(pobor_kwh)       AS pobor_kwh,
         sum(oddanie_kwh)     AS oddanie_kwh,
         sum(pobor_bil_kwh)   AS pobor_bil_kwh,
         sum(oddanie_bil_kwh) AS oddanie_bil_kwh,
         count(*) FILTER (WHERE pobor_kwh IS NOT NULL AND oddanie_kwh IS NOT NULL)         AS godziny_z_odczytem,
         count(*) FILTER (WHERE pobor_bil_kwh IS NOT NULL AND oddanie_bil_kwh IS NOT NULL) AS godziny_bil,
         count(*) FILTER (WHERE szacunek) AS godziny_szacowane
  FROM energia.licznik_godzinowy
  GROUP BY 1, 2
), zmiany AS MATERIALIZED (
  -- pierwsza i ostatnia doba lokalna, w której zmiana obowiązuje; NULL = nadal
  SELECT id, household_id, od,
         (od AT TIME ZONE 'Europe/Warsaw')::date AS od_dnia,
         (("do" AT TIME ZONE 'Europe/Warsaw') - interval '1 microsecond')::date AS do_dnia
  FROM energia.zmiany_ustawien
), dni AS (
  SELECT household_id, data,
         l.pobor_kwh, l.oddanie_kwh, l.pobor_bil_kwh, l.oddanie_bil_kwh,
         coalesce(l.godziny_z_odczytem, 0)::int AS godziny_z_odczytem,
         coalesce(l.godziny_bil, 0)::int        AS godziny_bil,
         coalesce(l.godziny_szacowane, 0)::int  AS godziny_szacowane,
         p.ogrzewanie_kwh, p.cwu_kwh, p.chlodzenie_kwh, p.temp_zewn_c,
         w.temp_sr_c, w.temp_min_c, w.temp_max_c, w.naslonecznienie_kwh_m2,
         (extract(epoch FROM ((data + 1)::timestamp AT TIME ZONE 'Europe/Warsaw')
                           - (data::timestamp AT TIME ZONE 'Europe/Warsaw')) / 3600)::int AS godziny_doby,
         make_date(extract(year FROM data)::int - (extract(month FROM data) < 7)::int, 7, 1) AS sezon_od
  FROM licznik l
  FULL JOIN energia.pompa_dzienna  p USING (household_id, data)
  FULL JOIN energia.pogoda_dzienna w USING (household_id, data)
)
SELECT d.household_id,
       d.data,
       d.sezon_od,
       to_char(d.sezon_od, 'YYYY') || '/' || to_char(d.sezon_od + interval '1 year', 'YY') AS sezon,
       d.pobor_kwh, d.oddanie_kwh, d.pobor_bil_kwh, d.oddanie_bil_kwh,
       d.godziny_doby,
       d.godziny_z_odczytem,
       d.godziny_doby - d.godziny_z_odczytem AS godziny_brak_odczytu,
       d.godziny_bil,
       -- przed 2022-04-01 bilansowania godzinowego nie było — to nie jest brak
       CASE WHEN d.data >= DATE '2022-04-01' THEN d.godziny_doby - d.godziny_bil END AS godziny_brak_bil,
       d.godziny_szacowane,
       d.ogrzewanie_kwh, d.cwu_kwh, d.chlodzenie_kwh,
       d.temp_sr_c, d.temp_min_c, d.temp_max_c,
       d.temp_zewn_c AS temp_pompy_c,
       CASE WHEN d.temp_sr_c IS NOT NULL
            THEN greatest(0, coalesce(i.temp_bazowa_hdd, 18) - d.temp_sr_c) END AS stopniodni,
       d.naslonecznienie_kwh_m2,
       (SELECT z.id FROM zmiany z
        WHERE z.household_id = d.household_id AND z.od_dnia <= d.data AND (z.do_dnia IS NULL OR z.do_dnia >= d.data)
        ORDER BY z.od DESC, z.id LIMIT 1) AS aktywna_zmiana_ustawien,
       ARRAY(SELECT z.id FROM zmiany z
             WHERE z.household_id = d.household_id AND z.od_dnia <= d.data AND (z.do_dnia IS NULL OR z.do_dnia >= d.data)
             ORDER BY z.od DESC, z.id) AS aktywne_zmiany_ustawien
FROM dni d
LEFT JOIN energia.inwestycja i ON i.household_id = d.household_id;

COMMENT ON VIEW energia.v_dzienne IS 'Doba (Europe/Warsaw): kWh z licznika i pompy, pogoda, stopniodni, kompletność. NULL = brak danych';
COMMENT ON COLUMN energia.v_dzienne.sezon_od IS 'Pierwszy dzień sezonu lipiec–czerwiec';
COMMENT ON COLUMN energia.v_dzienne.godziny_doby IS 'Liczba godzin doby: 24, przy zmianie czasu 23 albo 25';
COMMENT ON COLUMN energia.v_dzienne.godziny_z_odczytem IS 'Godziny z surowym poborem i oddaniem';
COMMENT ON COLUMN energia.v_dzienne.godziny_bil IS 'Godziny z poborem i oddaniem po bilansowaniu';
COMMENT ON COLUMN energia.v_dzienne.stopniodni IS '°C·d: max(0, temp_bazowa_hdd − temp_sr_c); bez wiersza inwestycja baza 18°C';
COMMENT ON COLUMN energia.v_dzienne.temp_pompy_c IS 'Średnia z czujnika zewnętrznego pompy — podstawa regresji';
COMMENT ON COLUMN energia.v_dzienne.aktywne_zmiany_ustawien IS 'id wszystkich zmian obowiązujących w tej dobie, od najpóźniej rozpoczętej; pusta tablica = żadna';
COMMENT ON COLUMN energia.v_dzienne.aktywna_zmiana_ustawien IS 'Pierwszy element aktywne_zmiany_ustawien (najpóźniej rozpoczęta) albo NULL';

-- ═══════════════════════════════════════════
-- 2. v_miesieczne — miesiąc z rozliczeniem
-- ═══════════════════════════════════════════
-- Cena miesiąca = cena_kwh_brutto (gdy taryfa zmienia się w środku miesiąca —
-- średnia ważona poborem). Limit mrożenia odnosi się do salda netto po
-- net-meteringu, narastająco od początku okresu taryfy; tylko część rozliczenia
-- ponad limit_kwh ma cenę cena_ponad_limit_brutto. (Cena roku w #169 dotyczy
-- hipotetycznego domu bez instalacji — celowo inna zasada.)
-- rozliczenie_kwh nie sumuje się do roku (MAX na granicy miesiąca gubi nadwyżki) —
-- do sum rocznych służy saldo_rozliczenia_kwh.
-- Zużycie domu = pobór + (produkcja − oddanie). Różnica pobór − oddanie jest taka
-- sama przed i po bilansowaniu, więc przy lukach w surowych liczona jest z bilansu.
CREATE OR REPLACE VIEW energia.v_miesieczne WITH (security_invoker = true) AS
WITH d AS MATERIALIZED (
  -- bez aktywna_zmiana_ustawien: podzapytanie na każdą dobę to większość kosztu v_dzienne
  SELECT household_id, data, date_trunc('month', data::timestamp)::date AS miesiac,
         pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh,
         godziny_z_odczytem, godziny_brak_odczytu, godziny_bil, godziny_szacowane,
         ogrzewanie_kwh, cwu_kwh, chlodzenie_kwh, temp_sr_c, stopniodni, naslonecznienie_kwh_m2
  FROM energia.v_dzienne
), dni AS (
  SELECT household_id, miesiac,
         sum(pobor_kwh) AS pobor_kwh, sum(oddanie_kwh) AS oddanie_kwh,
         sum(pobor_bil_kwh) AS pobor_bil_kwh, sum(oddanie_bil_kwh) AS oddanie_bil_kwh,
         sum(godziny_z_odczytem)::int AS godziny_z_odczytem,
         sum(godziny_bil)::int AS godziny_bil,
         sum(godziny_szacowane)::int AS godziny_szacowane,
         sum(ogrzewanie_kwh) AS ogrzewanie_kwh, sum(cwu_kwh) AS cwu_kwh, sum(chlodzenie_kwh) AS chlodzenie_kwh,
         count(ogrzewanie_kwh)::int AS dni_ogrzewanie,
         count(cwu_kwh)::int AS dni_cwu,
         count(temp_sr_c)::int AS dni_pogoda,
         avg(temp_sr_c) AS temp_sr_c,
         sum(stopniodni) AS stopniodni,
         sum(stopniodni) FILTER (WHERE ogrzewanie_kwh IS NOT NULL) AS stopniodni_pompa,
         sum(ogrzewanie_kwh) FILTER (WHERE stopniodni IS NOT NULL) AS ogrzewanie_wsk,
         -- udział pompy: tylko doby z kompletem godzin licznika i danymi pompy
         sum(ogrzewanie_kwh + cwu_kwh + coalesce(chlodzenie_kwh, 0))
           FILTER (WHERE godziny_brak_odczytu = 0) AS pompa_wsk,
         sum(pobor_kwh) FILTER (WHERE godziny_brak_odczytu = 0 AND ogrzewanie_kwh IS NOT NULL
                                  AND cwu_kwh IS NOT NULL) AS pobor_wsk,
         count(*) FILTER (WHERE godziny_brak_odczytu = 0 AND ogrzewanie_kwh IS NOT NULL
                            AND cwu_kwh IS NOT NULL)::int AS dni_udzialu_pompy,
         sum(naslonecznienie_kwh_m2) AS naslonecznienie_kwh_m2,
         count(naslonecznienie_kwh_m2)::int AS dni_naslonecznienia,
         -- dni z kompletem danych pompy (ogrzewanie i CWU)
         sum(ogrzewanie_kwh + cwu_kwh + coalesce(chlodzenie_kwh, 0)) AS pompa_kwh,
         count(ogrzewanie_kwh + cwu_kwh)::int AS dni_pompa,
         -- PV: tylko doby z kompletem godzin i nasłonecznieniem
         sum(oddanie_kwh) FILTER (WHERE godziny_brak_odczytu = 0 AND naslonecznienie_kwh_m2 IS NOT NULL) AS oddanie_wsk,
         sum(naslonecznienie_kwh_m2) FILTER (WHERE godziny_brak_odczytu = 0) AS naslonecznienie_wsk,
         count(*) FILTER (WHERE godziny_brak_odczytu = 0 AND naslonecznienie_kwh_m2 IS NOT NULL)::int AS dni_pv
  FROM d
  GROUP BY 1, 2
), ceny_dni AS (
  SELECT x.*,
         -- przyrost części salda ponad limit w tej dobie (ze znakiem; sumuje się teleskopowo)
         CASE WHEN x.limit_kwh IS NOT NULL
              THEN greatest(0, x.narast - x.limit_kwh) - greatest(0, x.narast - x.saldo - x.limit_kwh)
              ELSE 0 END AS ponad
  FROM (
    SELECT d.household_id, d.miesiac, d.pobor_bil_kwh AS pobor, t.id AS taryfa_id,
           t.cena_kwh_brutto AS cena, t.cena_ponad_limit_brutto AS cena_ponad, t.limit_kwh, k.saldo,
           sum(k.saldo) OVER (PARTITION BY d.household_id, t.id ORDER BY d.data) AS narast
    FROM d
    LEFT JOIN energia.inwestycja i ON i.household_id = d.household_id
    LEFT JOIN energia.taryfy t
      ON t.household_id = d.household_id AND d.data >= t.od AND (t."do" IS NULL OR d.data <= t."do")
    CROSS JOIN LATERAL (
      SELECT coalesce(d.pobor_bil_kwh - coalesce(i.wspolczynnik_netmetering, 0.8) * d.oddanie_bil_kwh, 0) AS saldo) k
    WHERE d.data >= DATE '2022-04-01' AND d.pobor_bil_kwh IS NOT NULL
  ) x
), ceny_licznik AS (
  -- choć jeden dzień z poborem bez taryfy → cena NULL (nie zaniżamy kosztu)
  SELECT household_id, miesiac,
         CASE WHEN count(*) = count(cena) THEN
           CASE WHEN sum(pobor) > 0 THEN sum(pobor * cena) / sum(pobor) ELSE avg(cena) END
         END AS cena_kwh,
         sum(greatest(0, ponad)) AS ponad_kwh,
         sum(greatest(0, ponad) * doplata) AS doplata_zl
  FROM (
    SELECT household_id, miesiac, pobor, cena,
           -- część ponad limit na poziomie (miesiąc, taryfa), zapisana przy jednym wierszu
           CASE WHEN row_number() OVER w = 1 THEN sum(ponad) OVER w ELSE 0 END AS ponad,
           coalesce(cena_ponad - cena, 0) AS doplata
    FROM ceny_dni
    WINDOW w AS (PARTITION BY household_id, miesiac, taryfa_id)
  ) y
  GROUP BY 1, 2
), odczyty AS (
  SELECT o.household_id, o.miesiac, o.pobor_kwh, o.oddanie_kwh, o.produkcja_kwh, c.cena_kwh
  FROM energia.odczyty_miesieczne o
  -- brak dni w odczytach miesięcznych → cena ważona liczbą dni obowiązywania taryfy
  LEFT JOIN LATERAL (
    SELECT CASE WHEN sum(x.dni) = (o.miesiac + interval '1 month')::date - o.miesiac
                THEN sum(x.dni * x.cena_kwh_brutto) / sum(x.dni) END AS cena_kwh
    FROM (SELECT t.cena_kwh_brutto,
                 least(coalesce(t."do", DATE 'infinity'), (o.miesiac + interval '1 month')::date - 1)
                   - greatest(t.od, o.miesiac) + 1 AS dni
          FROM energia.taryfy t
          WHERE t.household_id = o.household_id
            AND t.od < (o.miesiac + interval '1 month')::date
            AND (t."do" IS NULL OR t."do" >= o.miesiac)) x
  ) c ON o.miesiac < DATE '2022-04-01'
), pv AS (
  -- instalacja.moc_kw = łączna moc od daty `od`; okres trwa do następnego wpisu
  SELECT household_id, od, moc_kw,
         lead(od) OVER (PARTITION BY household_id ORDER BY od) AS do_wyl
  FROM energia.instalacja
  WHERE typ = 'pv' AND moc_kw IS NOT NULL
), m AS (
  SELECT household_id, miesiac,
         miesiac >= DATE '2022-04-01' AS z_licznika,
         (miesiac + interval '1 month')::date - miesiac AS dni_miesiaca,
         (extract(epoch FROM ((miesiac + interval '1 month') AT TIME ZONE 'Europe/Warsaw')
                           - (miesiac::timestamp AT TIME ZONE 'Europe/Warsaw')) / 3600)::int AS godziny_miesiaca,
         -- od 2022-04 odczyt niesie tylko produkcję, pobór i oddanie są z licznika
         o.household_id IS NOT NULL AS jest_odczyt,
         o.produkcja_kwh,
         CASE WHEN miesiac >= DATE '2022-04-01' THEN n.pobor_kwh   ELSE o.pobor_kwh   END AS pobor_kwh,
         CASE WHEN miesiac >= DATE '2022-04-01' THEN n.oddanie_kwh ELSE o.oddanie_kwh END AS oddanie_kwh,
         CASE WHEN miesiac >= DATE '2022-04-01' THEN n.pobor_bil_kwh   END AS pobor_bil_kwh,
         CASE WHEN miesiac >= DATE '2022-04-01' THEN n.oddanie_bil_kwh END AS oddanie_bil_kwh,
         CASE WHEN miesiac >= DATE '2022-04-01' THEN n.pobor_bil_kwh   ELSE o.pobor_kwh   END AS pobor_rozl,
         CASE WHEN miesiac >= DATE '2022-04-01' THEN n.oddanie_bil_kwh ELSE o.oddanie_kwh END AS oddanie_rozl,
         coalesce(c.cena_kwh, o.cena_kwh) AS cena_kwh,
         coalesce(c.ponad_kwh, 0) AS ponad_kwh, coalesce(c.doplata_zl, 0) AS doplata_zl,
         n.godziny_z_odczytem, n.godziny_bil, n.godziny_szacowane,
         n.ogrzewanie_kwh, n.cwu_kwh, n.chlodzenie_kwh, n.dni_ogrzewanie, n.dni_cwu, n.dni_pogoda,
         n.temp_sr_c, n.stopniodni, n.stopniodni_pompa, n.ogrzewanie_wsk,
         n.pompa_wsk, n.pobor_wsk, n.dni_udzialu_pompy,
         n.pompa_kwh, n.dni_pompa, n.dni_naslonecznienia,
         n.naslonecznienie_kwh_m2, n.oddanie_wsk, n.naslonecznienie_wsk, n.dni_pv
  FROM dni n
  FULL JOIN odczyty o USING (household_id, miesiac)
  LEFT JOIN ceny_licznik c USING (household_id, miesiac)
), r AS (
  SELECT m.*,
         m.pobor_rozl - coalesce(i.wspolczynnik_netmetering, 0.8) * m.oddanie_rozl AS saldo,
         CASE WHEN NOT m.z_licznika OR m.godziny_z_odczytem >= 0.99 * m.godziny_miesiaca
              THEN m.produkcja_kwh - m.oddanie_kwh END AS autokonsumpcja,
         m.produkcja_kwh
           + CASE WHEN NOT m.z_licznika OR m.godziny_z_odczytem >= 0.99 * m.godziny_miesiaca THEN m.pobor_kwh - m.oddanie_kwh
                  WHEN m.godziny_bil >= 0.99 * m.godziny_miesiaca THEN m.pobor_bil_kwh - m.oddanie_bil_kwh END AS zuzycie_domu,
         (SELECT sum(q.moc_kw * q.dni) / sum(q.dni)
          FROM (SELECT p.moc_kw,
                       least(coalesce(p.do_wyl, DATE 'infinity'), m.miesiac + m.dni_miesiaca) - greatest(p.od, m.miesiac) AS dni
                FROM pv p
                WHERE p.household_id = m.household_id
                  AND p.od < m.miesiac + m.dni_miesiaca AND (p.do_wyl IS NULL OR p.do_wyl > m.miesiac)) q) AS moc_pv
  FROM m LEFT JOIN energia.inwestycja i ON i.household_id = m.household_id
)
SELECT household_id,
       miesiac,
       CASE WHEN z_licznika THEN 'licznik_godzinowy' WHEN jest_odczyt THEN 'odczyty_miesieczne' END AS zrodlo,
       pobor_kwh, oddanie_kwh, produkcja_kwh, pobor_bil_kwh, oddanie_bil_kwh,
       round(saldo, 3) AS saldo_rozliczenia_kwh,
       CASE WHEN saldo IS NOT NULL THEN round(greatest(0, saldo), 3) END AS rozliczenie_kwh,
       round(cena_kwh, 4) AS cena_kwh_sr,
       CASE WHEN saldo IS NOT NULL THEN round(least(ponad_kwh, greatest(0, saldo)), 3) END AS ponad_limit_kwh,
       CASE WHEN saldo IS NOT NULL
            THEN round(greatest(0, saldo) * cena_kwh
                       + doplata_zl * least(1, greatest(0, saldo) / coalesce(nullif(ponad_kwh, 0), 1)), 2) END AS koszt_zl,
       -- kompletność licznika; miesiące z odczytów miesięcznych nie mają godzin → NULL
       CASE WHEN z_licznika THEN godziny_miesiaca END AS godziny_miesiaca,
       CASE WHEN z_licznika THEN coalesce(godziny_z_odczytem, 0) END AS godziny_z_odczytem,
       CASE WHEN z_licznika THEN godziny_miesiaca - coalesce(godziny_z_odczytem, 0) END AS godziny_brak_odczytu,
       CASE WHEN z_licznika THEN coalesce(godziny_bil, 0) END AS godziny_bil,
       CASE WHEN z_licznika THEN godziny_miesiaca - coalesce(godziny_bil, 0) END AS godziny_brak_bil,
       CASE WHEN z_licznika THEN coalesce(godziny_szacowane, 0) END AS godziny_szacowane,
       CASE WHEN z_licznika THEN round(100.0 * coalesce(godziny_z_odczytem, 0) / godziny_miesiaca, 1) END AS kompletnosc_odczytu_proc,
       CASE WHEN z_licznika THEN round(100.0 * coalesce(godziny_bil, 0) / godziny_miesiaca, 1) END AS kompletnosc_bil_proc,
       ogrzewanie_kwh, cwu_kwh, chlodzenie_kwh,
       dni_miesiaca,
       coalesce(dni_ogrzewanie, 0) AS dni_ogrzewanie,
       coalesce(dni_cwu, 0) AS dni_cwu,
       coalesce(dni_pogoda, 0) AS dni_pogoda,
       round(temp_sr_c, 1) AS temp_sr_c,
       stopniodni, stopniodni_pompa,
       CASE WHEN stopniodni_pompa >= 50 THEN round(ogrzewanie_wsk / stopniodni_pompa, 3) END AS kwh_na_stopniodzien,
       CASE WHEN z_licznika THEN round(100 * pompa_wsk / nullif(pobor_wsk, 0), 1) END AS udzial_pompy_w_poborze_proc,
       CASE WHEN z_licznika THEN coalesce(dni_udzialu_pompy, 0) END AS dni_udzialu_pompy,
       naslonecznienie_kwh_m2,
       CASE WHEN z_licznika THEN round(oddanie_wsk / nullif(naslonecznienie_wsk, 0), 3) END AS oddanie_na_naslonecznienie,
       CASE WHEN z_licznika THEN coalesce(dni_pv, 0) END AS dni_pv,
       -- z produkcją PV (odczyty miesięczne); bez produkcji → NULL
       round(autokonsumpcja, 1) AS autokonsumpcja_kwh,
       round(zuzycie_domu, 1) AS zuzycie_domu_kwh,
       CASE WHEN dni_pompa >= 0.95 * dni_miesiaca
            THEN round(100 * pompa_kwh / nullif(zuzycie_domu, 0), 1) END AS udzial_pompy_w_zuzyciu_proc,
       round(moc_pv, 3) AS moc_pv_kwp,
       round(produkcja_kwh / moc_pv, 1) AS uzysk_kwh_kwp,
       -- produkcja obejmuje cały miesiąc, więc nasłonecznienie też musi
       CASE WHEN dni_naslonecznienia = dni_miesiaca
            THEN round(produkcja_kwh / nullif(naslonecznienie_kwh_m2, 0), 3) END AS produkcja_na_naslonecznienie
FROM r;

COMMENT ON VIEW energia.v_miesieczne IS 'Miesiąc: licznik (do 2022-03 z odczyty_miesieczne), rozliczenie, pompa, PV i kompletność';
COMMENT ON COLUMN energia.v_miesieczne.saldo_rozliczenia_kwh IS 'pobór − współczynnik × oddanie, ze znakiem; można sumować do roku. Od 2022-04 po bilansowaniu, wcześniej z odczytów';
COMMENT ON COLUMN energia.v_miesieczne.rozliczenie_kwh IS 'max(0, saldo) — nie sumować do roku (gubi nadwyżki)';
COMMENT ON COLUMN energia.v_miesieczne.cena_kwh_sr IS 'zł/kWh brutto do limitu, ważona poborem przy zmianie taryfy w miesiącu; NULL, gdy jakiś dzień nie ma taryfy';
COMMENT ON COLUMN energia.v_miesieczne.ponad_limit_kwh IS 'Część rozliczenie_kwh ponad limit mrożenia (saldo netto narastająco w okresie taryfy)';
COMMENT ON COLUMN energia.v_miesieczne.koszt_zl IS 'rozliczenie_kwh × cena, część ponad limit po cena_ponad_limit_brutto';
COMMENT ON COLUMN energia.v_miesieczne.zrodlo IS 'Źródło poboru i oddania; produkcja PV zawsze z odczyty_miesieczne';
COMMENT ON COLUMN energia.v_miesieczne.autokonsumpcja_kwh IS 'produkcja − surowe oddanie; NULL bez produkcji albo poniżej 99% godzin z odczytem';
COMMENT ON COLUMN energia.v_miesieczne.zuzycie_domu_kwh IS 'pobór + autokonsumpcja; NULL bez produkcji albo poniżej 99% godzin';
COMMENT ON COLUMN energia.v_miesieczne.udzial_pompy_w_zuzyciu_proc IS 'Pompa / zużycie domu (jak w arkuszu); NULL poniżej 95% dni z danymi pompy';
COMMENT ON COLUMN energia.v_miesieczne.moc_pv_kwp IS 'Moc PV średnia z dni miesiąca, w których instalacja działała';
COMMENT ON COLUMN energia.v_miesieczne.uzysk_kwh_kwp IS 'produkcja / moc_pv_kwp';
COMMENT ON COLUMN energia.v_miesieczne.kwh_na_stopniodzien IS 'Ogrzewanie / stopniodni z dni z danymi pompy i pogody; NULL poniżej 50 stopniodni';
COMMENT ON COLUMN energia.v_miesieczne.udzial_pompy_w_poborze_proc IS 'Pompa / surowy pobór z sieci (nie zużycie domu); latem może przekroczyć 100';
COMMENT ON COLUMN energia.v_miesieczne.oddanie_na_naslonecznienie IS 'Surowe oddanie kWh na 1 kWh/m² nasłonecznienia, z dób z kompletem godzin';

-- ═══════════════════════════════════════════
-- 3. v_sezony — pompa w sezonie lipiec–czerwiec
-- ═══════════════════════════════════════════
-- Regresja dobowego ogrzewania względem temperatury z czujnika pompy (dni < 12°C):
--   kwadratowa   główna, jak w arkuszu: ogrzewanie = c + b·t + a·t² (najmniejsze
--                kwadraty z kowariancji; poniżej 3 różnych temperatur NULL),
--   liniowa      pomocnicza: ogrzewanie = wyraz_wolny + nachylenie·t.
-- regresja_temp_min_c / _max_c — zakres dopasowania; poza nim to ekstrapolacja.
CREATE OR REPLACE VIEW energia.v_sezony WITH (security_invoker = true) AS
WITH d AS (
  SELECT v.*,
         CASE WHEN temp_pompy_c < 12 AND ogrzewanie_kwh IS NOT NULL THEN temp_pompy_c::float8 END AS t,
         CASE WHEN temp_pompy_c < 12 THEN ogrzewanie_kwh::float8 END AS y
  FROM energia.v_dzienne v
), s AS (
  SELECT household_id, sezon_od, sezon,
         (sezon_od + interval '1 year')::date - sezon_od AS dni_sezonu,
         sum(ogrzewanie_kwh) AS ogrzewanie_kwh, sum(cwu_kwh) AS cwu_kwh, sum(chlodzenie_kwh) AS chlodzenie_kwh,
         count(ogrzewanie_kwh)::int AS dni_ogrzewanie,
         count(cwu_kwh)::int AS dni_cwu,
         count(temp_sr_c)::int AS dni_pogoda,
         count(*) FILTER (WHERE ogrzewanie_kwh IS NOT NULL AND stopniodni IS NOT NULL)::int AS dni_wskaznika,
         sum(stopniodni) AS stopniodni,
         sum(stopniodni) FILTER (WHERE ogrzewanie_kwh IS NOT NULL) AS stopniodni_pompa,
         sum(ogrzewanie_kwh) FILTER (WHERE stopniodni IS NOT NULL) AS ogrzewanie_wsk,
         avg(cwu_kwh) AS cwu_kwh_dobe,
         count(t)::int AS n, min(t) AS tmin, max(t) AS tmax,
         regr_slope(y, t) AS a1, regr_intercept(y, t) AS a0, regr_r2(y, t) AS r2,
         avg(t) AS mt, avg(t * t) AS mz, avg(y) AS my,
         var_pop(t) AS stt, var_pop(t * t) AS szz, var_pop(y) AS syy,
         covar_pop(t, t * t) AS stz, covar_pop(y, t) AS syt, covar_pop(y, t * t) AS syz
  FROM d
  GROUP BY 1, 2, 3
  HAVING count(ogrzewanie_kwh) + count(cwu_kwh) > 0
), w AS (
  -- wyznacznik względem iloczynu wariancji: przy < 3 różnych temperaturach jest zerem
  -- z dokładnością do zaokrągleń, więc sprawdzenie = 0 nie wystarczy
  SELECT s.*, CASE WHEN stt * szz - stz * stz > 1e-9 * stt * szz THEN stt * szz - stz * stz END AS det FROM s
), k AS (
  SELECT w.*, (syz * stt - syt * stz) / det AS k2, (syt * szz - syz * stz) / det AS k1 FROM w
)
SELECT household_id, sezon_od, sezon,
       ogrzewanie_kwh, cwu_kwh, chlodzenie_kwh,
       dni_sezonu, dni_ogrzewanie,
       dni_sezonu - dni_ogrzewanie AS dni_brak_ogrzewania,
       dni_cwu, dni_pogoda, dni_wskaznika,
       round(100.0 * dni_ogrzewanie / dni_sezonu, 1) AS kompletnosc_pompy_proc,
       round(100.0 * dni_wskaznika / dni_sezonu, 1) AS kompletnosc_wskaznika_proc,
       dni_ogrzewanie >= 0.95 * dni_sezonu AS pompa_pelny_sezon,
       dni_wskaznika >= 0.95 * dni_sezonu AS wskaznik_pelny_sezon,
       stopniodni, stopniodni_pompa,
       CASE WHEN stopniodni_pompa >= 300 THEN round(ogrzewanie_wsk / stopniodni_pompa, 3) END AS kwh_na_stopniodzien,
       round(cwu_kwh_dobe, 2) AS cwu_kwh_dobe,
       n AS regresja_dni,
       round(tmin::numeric, 1) AS regresja_temp_min_c,
       round(tmax::numeric, 1) AS regresja_temp_max_c,
       CASE WHEN n >= 20 THEN round(a1::numeric, 4) END AS liniowa_nachylenie,
       CASE WHEN n >= 20 THEN round(a0::numeric, 3) END AS liniowa_wyraz_wolny,
       CASE WHEN n >= 20 THEN round(r2::numeric, 3) END AS liniowa_r2,
       CASE WHEN n >= 20 THEN round(a0::numeric, 2) END AS liniowa_kwh_przy_0c,
       CASE WHEN n >= 20 THEN round((a0 - 5 * a1)::numeric, 2) END AS liniowa_kwh_przy_minus_5c,
       CASE WHEN n >= 20 THEN round(k2::numeric, 5) END AS kwadratowa_a,
       CASE WHEN n >= 20 THEN round(k1::numeric, 4) END AS kwadratowa_b,
       CASE WHEN n >= 20 THEN round((my - k1 * mt - k2 * mz)::numeric, 3) END AS kwadratowa_c,
       CASE WHEN n >= 20 THEN round(((k1 * syt + k2 * syz) / nullif(syy, 0))::numeric, 3) END AS kwadratowa_r2,
       CASE WHEN n >= 20 THEN round((my - k1 * mt - k2 * mz)::numeric, 2) END AS kwadratowa_kwh_przy_0c,
       CASE WHEN n >= 20 THEN round((my - k1 * mt - k2 * mz - 5 * k1 + 25 * k2)::numeric, 2) END AS kwadratowa_kwh_przy_minus_5c
FROM k;

COMMENT ON VIEW energia.v_sezony IS 'Pompa ciepła w sezonie lipiec–czerwiec: zużycie, stopniodni, kWh/stopniodzień, regresja liniowa i kwadratowa ogrzewania od temperatury z czujnika pompy';
COMMENT ON COLUMN energia.v_sezony.dni_wskaznika IS 'Dni z danymi pompy i pogody — podstawa kwh_na_stopniodzien';
COMMENT ON COLUMN energia.v_sezony.pompa_pelny_sezon IS 'Co najmniej 95% dni sezonu ma dane pompy';
COMMENT ON COLUMN energia.v_sezony.wskaznik_pelny_sezon IS 'Co najmniej 95% dni sezonu ma dane pompy i pogody';
COMMENT ON COLUMN energia.v_sezony.stopniodni IS 'Ze wszystkich dni z pogodą — nie dzielić przez to ogrzewania';
COMMENT ON COLUMN energia.v_sezony.stopniodni_pompa IS 'Tylko z dni z danymi pompy — mianownik kwh_na_stopniodzien';
COMMENT ON COLUMN energia.v_sezony.regresja_dni IS 'Dni < 12°C (czujnik pompy) z ogrzewaniem; poniżej 20 obie regresje NULL';
COMMENT ON COLUMN energia.v_sezony.liniowa_nachylenie IS 'kWh/dobę na 1°C';
COMMENT ON COLUMN energia.v_sezony.kwadratowa_a IS 'Współczynnik przy t² (kWh/dobę/°C²)';

-- ═══════════════════════════════════════════
-- 4. v_profil_godzinowy — średni pobór w godzinie doby
-- ═══════════════════════════════════════════
-- Dni grzewcze: temp. średnia < 12°C; mroźne: < 0°C. Punkt wyjścia to pełny
-- kalendarz godzin tych dni, więc brak wiersza w liczniku też jest liczony jako
-- brak. Godziny szacowane (powielone doby Taurona) nie wchodzą do średnich.
-- godzina = godzina lokalna; jesienią „2” występuje w dobie dwa razy, wiosną wcale.
CREATE OR REPLACE VIEW energia.v_profil_godzinowy WITH (security_invoker = true) AS
WITH godziny AS (
  SELECT w.household_id, w.data, w.temp_sr_c < 0 AS mrozny, g.od
  FROM energia.pogoda_dzienna w
  CROSS JOIN LATERAL generate_series(w.data::timestamp AT TIME ZONE 'Europe/Warsaw',
                                     ((w.data + 1)::timestamp AT TIME ZONE 'Europe/Warsaw') - interval '1 hour',
                                     interval '1 hour') AS g(od)
  WHERE w.temp_sr_c < 12 AND w.data >= DATE '2022-04-01'
), h AS (
  SELECT g.household_id, g.mrozny,
         make_date(extract(year FROM g.data)::int - (extract(month FROM g.data) < 7)::int, 7, 1) AS sezon_od,
         extract(hour FROM g.od AT TIME ZONE 'Europe/Warsaw')::int AS godzina,
         coalesce(l.szacunek, false) AS szacunek,
         CASE WHEN NOT l.szacunek THEN l.pobor_kwh END AS pobor,
         CASE WHEN NOT l.szacunek THEN l.pobor_bil_kwh END AS pobor_bil
  FROM godziny g
  LEFT JOIN energia.licznik_godzinowy l ON l.household_id = g.household_id AND l.od = g.od
)
SELECT household_id, sezon_od,
       to_char(sezon_od, 'YYYY') || '/' || to_char(sezon_od + interval '1 year', 'YY') AS sezon,
       godzina,
       round(avg(pobor), 3) AS pobor_sr_grzewcze_kwh,
       round(avg(pobor) FILTER (WHERE mrozny), 3) AS pobor_sr_mrozne_kwh,
       round(avg(pobor_bil), 3) AS pobor_bil_sr_grzewcze_kwh,
       round(avg(pobor_bil) FILTER (WHERE mrozny), 3) AS pobor_bil_sr_mrozne_kwh,
       count(*)::int AS godziny_grzewcze,
       count(pobor)::int AS godziny_grzewcze_z_odczytem,
       count(*) FILTER (WHERE szacunek)::int AS godziny_grzewcze_szacowane,
       count(*) FILTER (WHERE pobor IS NULL AND NOT szacunek)::int AS godziny_grzewcze_brak,
       count(*) FILTER (WHERE mrozny)::int AS godziny_mrozne,
       count(pobor) FILTER (WHERE mrozny)::int AS godziny_mrozne_z_odczytem
FROM h
GROUP BY household_id, sezon_od, godzina
HAVING count(pobor) + count(pobor_bil) > 0;

COMMENT ON VIEW energia.v_profil_godzinowy IS 'Średni pobór (kWh/h) w godzinie doby dla dni grzewczych (< 12°C) i mroźnych (< 0°C) w sezonie; bez godzin szacowanych';

-- ═══════════════════════════════════════════
-- 5. zmiany_efekt / v_zmiany_efekt — efekt zmian ustawień
-- ═══════════════════════════════════════════
-- Porównanie p_dni dób przed i po zmianie. Doba zmiany jest pomijana, chyba że
-- zmiana weszła o północy. Okno „po” kończy się przed końcem obowiązywania.
-- Ogrzewanie sprowadzone do wspólnej temperatury regresją sezonu f(t):
--   średnia − (średnia f(t) w oknie − f(temp. odniesienia)),
-- temp. odniesienia = średnia z dni obu okien. Temperatura z czujnika pompy, dni < 12°C (jak regresja).
-- Wybór f (kolumna model):
--   kwadratowa — gdy temperatury obu okien mieszczą się w zakresie dopasowania
--                sezonu i parabola w całym tym przedziale nie rośnie z temperaturą
--                (za wierzchołkiem „cieplej = więcej ogrzewania” to artefakt),
--   liniowa    — w pozostałych przypadkach, o ile jej nachylenie jest ujemne,
--   NULL       — gdy żadna nie ma sensu fizycznego; wtedy bez wyniku.
-- CWU bez normalizacji. Różnica % dopiero, gdy każde okno ma ≥ połowę dni.
CREATE OR REPLACE FUNCTION energia.zmiany_efekt(p_dni int DEFAULT 14)
RETURNS TABLE (
  household_id uuid, zmiana_id uuid, od timestamptz, "do" timestamptz, kategoria text, opis text,
  okno_dni int, model text, temp_odniesienia_c numeric,
  ogrzewanie_dni_przed int, ogrzewanie_dni_po int,
  ogrzewanie_przed_kwh_dobe numeric, ogrzewanie_po_kwh_dobe numeric, ogrzewanie_zmiana_proc numeric,
  cwu_dni_przed int, cwu_dni_po int,
  cwu_przed_kwh_dobe numeric, cwu_po_kwh_dobe numeric, cwu_zmiana_proc numeric,
  inne_zmiany_w_oknie int
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
WITH z AS (
  SELECT u.id, u.household_id, u.od, u."do", u.kategoria, u.opis, k.dzien,
         k.dzien - p_dni AS przed_od,
         k.po_od,
         -- LEAST pomija NULL: zmiana bez końca ma pełne okno
         least(k.po_od + p_dni - 1, (u."do" AT TIME ZONE 'Europe/Warsaw')::date - 1) AS po_do,
         make_date(extract(year FROM k.dzien)::int - (extract(month FROM k.dzien) < 7)::int, 7, 1) AS sezon_od
  FROM energia.zmiany_ustawien u
  CROSS JOIN LATERAL (
    SELECT x.lok::date AS dzien, x.lok::date + (x.lok::time > TIME '00:00')::int AS po_od
    FROM (SELECT u.od AT TIME ZONE 'Europe/Warsaw' AS lok) x
  ) k
  WHERE p_dni > 0
), d AS MATERIALIZED (
  SELECT v.household_id, v.data, v.cwu_kwh, v.temp_pompy_c,
         CASE WHEN v.temp_pompy_c < 12 THEN v.ogrzewanie_kwh END AS ogrz
  FROM energia.v_dzienne v
  WHERE v.ogrzewanie_kwh IS NOT NULL OR v.cwu_kwh IS NOT NULL
), o AS (
  SELECT z.id,
         count(d.ogrz) FILTER (WHERE d.data < z.po_od)::int AS n_przed,
         count(d.ogrz) FILTER (WHERE d.data >= z.po_od)::int AS n_po,
         avg(d.ogrz) FILTER (WHERE d.data < z.po_od) AS q_przed,
         avg(d.ogrz) FILTER (WHERE d.data >= z.po_od) AS q_po,
         avg(d.temp_pompy_c) FILTER (WHERE d.ogrz IS NOT NULL AND d.data < z.po_od) AS t_przed,
         avg(d.temp_pompy_c) FILTER (WHERE d.ogrz IS NOT NULL AND d.data >= z.po_od) AS t_po,
         avg(d.temp_pompy_c) FILTER (WHERE d.ogrz IS NOT NULL) AS t_ref,
         avg(d.temp_pompy_c ^ 2) FILTER (WHERE d.ogrz IS NOT NULL AND d.data < z.po_od) AS t2_przed,
         avg(d.temp_pompy_c ^ 2) FILTER (WHERE d.ogrz IS NOT NULL AND d.data >= z.po_od) AS t2_po,
         min(d.temp_pompy_c) FILTER (WHERE d.ogrz IS NOT NULL) AS t_min,
         max(d.temp_pompy_c) FILTER (WHERE d.ogrz IS NOT NULL) AS t_max,
         count(d.cwu_kwh) FILTER (WHERE d.data < z.po_od)::int AS cn_przed,
         count(d.cwu_kwh) FILTER (WHERE d.data >= z.po_od)::int AS cn_po,
         avg(d.cwu_kwh) FILTER (WHERE d.data < z.po_od) AS c_przed,
         avg(d.cwu_kwh) FILTER (WHERE d.data >= z.po_od) AS c_po
  FROM z
  JOIN d ON d.household_id = z.household_id
        AND ((d.data >= z.przed_od AND d.data < z.dzien) OR (d.data >= z.po_od AND d.data <= z.po_do))
  GROUP BY z.id
), n AS (
  SELECT z.*, o.n_przed, o.n_po, o.cn_przed, o.cn_po, o.c_przed, o.c_po, o.t_ref, f.model,
         o.q_przed - f.a * (o.t2_przed - o.t_ref ^ 2) - f.b * (o.t_przed - o.t_ref) AS ogrz_przed,
         o.q_po    - f.a * (o.t2_po    - o.t_ref ^ 2) - f.b * (o.t_po    - o.t_ref) AS ogrz_po
  FROM z
  LEFT JOIN o ON o.id = z.id
  LEFT JOIN energia.v_sezony s ON s.household_id = z.household_id AND s.sezon_od = z.sezon_od
  -- pochodna 2at + b jest liniowa, więc wystarczy znak na obu końcach przedziału
  LEFT JOIN LATERAL (
    SELECT 'kwadratowa' AS model, s.kwadratowa_a AS a, s.kwadratowa_b AS b
    WHERE o.t_min >= s.regresja_temp_min_c AND o.t_max <= s.regresja_temp_max_c
      AND 2 * s.kwadratowa_a * o.t_min + s.kwadratowa_b <= 0
      AND 2 * s.kwadratowa_a * o.t_max + s.kwadratowa_b <= 0
    UNION ALL
    SELECT 'liniowa', 0, s.liniowa_nachylenie WHERE s.liniowa_nachylenie < 0 AND o.t_ref IS NOT NULL
    LIMIT 1
  ) f ON true
)
SELECT n.household_id, n.id, n.od, n."do", n.kategoria, n.opis,
       p_dni, n.model, round(n.t_ref, 1),
       coalesce(n.n_przed, 0), coalesce(n.n_po, 0),
       round(n.ogrz_przed, 2), round(n.ogrz_po, 2),
       CASE WHEN 2 * least(n.n_przed, n.n_po) >= p_dni AND n.ogrz_przed > 0 AND n.ogrz_po >= 0
            THEN round(100 * (n.ogrz_po / n.ogrz_przed - 1), 1) END,
       coalesce(n.cn_przed, 0), coalesce(n.cn_po, 0),
       round(n.c_przed, 2), round(n.c_po, 2),
       CASE WHEN 2 * least(n.cn_przed, n.cn_po) >= p_dni AND n.c_przed > 0
            THEN round(100 * (n.c_po / n.c_przed - 1), 1) END,
       (SELECT count(*)::int FROM energia.zmiany_ustawien i
        WHERE i.household_id = n.household_id AND i.id <> n.id
          AND ((i.od   AT TIME ZONE 'Europe/Warsaw')::date BETWEEN n.przed_od AND n.po_do
            OR (i."do" AT TIME ZONE 'Europe/Warsaw')::date BETWEEN n.przed_od AND n.po_do))
FROM n
$$;
COMMENT ON FUNCTION energia.zmiany_efekt(int) IS 'Efekt zmian ustawień: kWh/dobę przed i po zmianie (okno p_dni), ogrzewanie w tej samej temperaturze';

CREATE OR REPLACE VIEW energia.v_zmiany_efekt WITH (security_invoker = true) AS
SELECT * FROM energia.zmiany_efekt();
COMMENT ON VIEW energia.v_zmiany_efekt IS 'energia.zmiany_efekt() z oknem 14 dni';
COMMENT ON COLUMN energia.v_zmiany_efekt.inne_zmiany_w_oknie IS 'Liczba innych zmian w tym samym oknie — gdy > 0, efektu nie da się przypisać jednej zmianie';

-- ═══════════════════════════════════════════
-- 6. v_wydajnosc — pompa i PV sezon do sezonu
-- ═══════════════════════════════════════════
-- *_porown / *_poprz: ten i poprzedni sezon policzone WYŁĄCZNIE z tych samych
-- dni kalendarzowych (dzień i miesiąc), w których oba sezony mają dane. Dzięki
-- temu luka albo sezon w trakcie nie udają pełnego okresu. 29 lutego odpada.
-- PV: oddanie do sieci na 1 kWh/m² z dób; produkcja, autokonsumpcja i uzysk
-- z odczytów miesięcznych, tylko za miesiące, w których produkcja jest wpisana
-- (liczba w miesiace_z_produkcja — porównywać sezony tylko przy 12).
CREATE OR REPLACE VIEW energia.v_wydajnosc WITH (security_invoker = true) AS
WITH d AS MATERIALIZED (
  SELECT household_id, data, sezon_od, sezon,
         CASE WHEN stopniodni IS NOT NULL THEN ogrzewanie_kwh END AS ogrz,
         CASE WHEN ogrzewanie_kwh IS NOT NULL THEN stopniodni END AS hdd,
         cwu_kwh AS cwu,
         ogrzewanie_kwh AS ogrz_podzial,
         -- PV tylko z dób z kompletem godzin i nasłonecznieniem, od granicy źródeł
         data >= DATE '2022-04-01' AND godziny_brak_odczytu = 0 AND naslonecznienie_kwh_m2 IS NOT NULL AS pv,
         data >= DATE '2022-04-01' AND godziny_brak_bil = 0 AND naslonecznienie_kwh_m2 IS NOT NULL AS pv_bil,
         oddanie_kwh AS odd, oddanie_bil_kwh AS odd_bil, naslonecznienie_kwh_m2 AS slonce,
         godziny_szacowane > 0 AS szacowana
  FROM energia.v_dzienne
), s AS (
  SELECT household_id, sezon_od, sezon,
         (sezon_od + interval '1 year')::date - sezon_od AS dni_sezonu,
         sum(cwu) FILTER (WHERE ogrz_podzial IS NOT NULL) AS cwu_podzial,
         sum(ogrz_podzial) FILTER (WHERE cwu IS NOT NULL) AS ogrz_podzial,
         sum(odd) FILTER (WHERE pv) AS odd,
         sum(slonce) FILTER (WHERE pv) AS slonce,
         sum(odd_bil) FILTER (WHERE pv_bil) AS odd_bil,
         sum(slonce) FILTER (WHERE pv_bil) AS slonce_bil,
         count(*) FILTER (WHERE pv)::int AS dni_pv,
         count(*) FILTER (WHERE pv AND szacowana)::int AS dni_pv_szacowane
  FROM d
  GROUP BY 1, 2, 3
  HAVING count(ogrz_podzial) + count(cwu) + count(*) FILTER (WHERE pv OR pv_bil) > 0
), p AS (
  SELECT a.household_id, a.sezon_od,
         count(*) FILTER (WHERE a.hdd IS NOT NULL AND b.hdd IS NOT NULL)::int AS dni_pompa,
         sum(a.ogrz) FILTER (WHERE b.hdd IS NOT NULL) AS ogrz_a, sum(a.hdd) FILTER (WHERE b.hdd IS NOT NULL) AS hdd_a,
         sum(b.ogrz) FILTER (WHERE a.hdd IS NOT NULL) AS ogrz_b, sum(b.hdd) FILTER (WHERE a.hdd IS NOT NULL) AS hdd_b,
         count(*) FILTER (WHERE a.cwu IS NOT NULL AND b.cwu IS NOT NULL)::int AS dni_cwu,
         avg(a.cwu) FILTER (WHERE b.cwu IS NOT NULL) AS cwu_a, avg(b.cwu) FILTER (WHERE a.cwu IS NOT NULL) AS cwu_b,
         count(*) FILTER (WHERE a.pv AND b.pv)::int AS dni_pv,
         sum(a.odd) FILTER (WHERE a.pv AND b.pv) / nullif(sum(a.slonce) FILTER (WHERE a.pv AND b.pv), 0) AS pv_a,
         sum(b.odd) FILTER (WHERE a.pv AND b.pv) / nullif(sum(b.slonce) FILTER (WHERE a.pv AND b.pv), 0) AS pv_b
  FROM d a
  JOIN d b ON b.household_id = a.household_id AND b.data = (a.data - interval '1 year')::date
  WHERE to_char(a.data, 'MMDD') <> '0229'
  GROUP BY 1, 2
), w AS (
  SELECT p.*,
         CASE WHEN hdd_a >= 300 AND hdd_b >= 300 THEN ogrz_a / hdd_a END AS kwh_hdd_a,
         CASE WHEN hdd_a >= 300 AND hdd_b >= 300 THEN ogrz_b / hdd_b END AS kwh_hdd_b,
         p.dni_cwu >= 30 AS cwu_ok, p.dni_pv >= 30 AS pv_ok
  FROM p
), pr AS (
  SELECT household_id,
         make_date(extract(year FROM miesiac)::int - (extract(month FROM miesiac) < 7)::int, 7, 1) AS sezon_od,
         count(produkcja_kwh)::int AS miesiace,
         sum(produkcja_kwh) AS produkcja,
         sum(uzysk_kwh_kwp) AS uzysk,
         count(uzysk_kwh_kwp) = count(produkcja_kwh) AS uzysk_komplet,
         sum(autokonsumpcja_kwh) AS auto,
         sum(produkcja_kwh) FILTER (WHERE autokonsumpcja_kwh IS NOT NULL) AS produkcja_auto,
         count(autokonsumpcja_kwh)::int AS miesiace_auto,
         sum(produkcja_kwh) FILTER (WHERE produkcja_na_naslonecznienie IS NOT NULL) AS produkcja_slonce,
         sum(naslonecznienie_kwh_m2) FILTER (WHERE produkcja_na_naslonecznienie IS NOT NULL) AS slonce
  FROM energia.v_miesieczne
  GROUP BY 1, 2
  HAVING count(produkcja_kwh) > 0
), klucze AS (
  -- sezon może mieć samą produkcję (lata sprzed licznika godzinowego)
  SELECT household_id, sezon_od FROM s UNION SELECT household_id, sezon_od FROM pr
)
SELECT q.household_id, q.sezon_od,
       to_char(q.sezon_od, 'YYYY') || '/' || to_char(q.sezon_od + interval '1 year', 'YY') AS sezon,
       (q.sezon_od + interval '1 year')::date - q.sezon_od AS dni_sezonu,
       -- pompa: definicje z v_sezony
       z.ogrzewanie_kwh, z.stopniodni_pompa, z.kwh_na_stopniodzien,
       z.cwu_kwh, z.cwu_kwh_dobe,
       round(100 * s.cwu_podzial / nullif(s.cwu_podzial + s.ogrz_podzial, 0), 1) AS udzial_cwu_proc,
       coalesce(z.dni_wskaznika, 0) AS dni_wskaznika,
       coalesce(z.dni_cwu, 0) AS dni_cwu,
       coalesce(z.kompletnosc_pompy_proc, 0) AS kompletnosc_pompy_proc,
       coalesce(z.kompletnosc_wskaznika_proc, 0) AS kompletnosc_wskaznika_proc,
       coalesce(z.wskaznik_pelny_sezon, false) AS wskaznik_pelny_sezon,
       coalesce(w.dni_pompa, 0) AS pompa_dni_porown,
       round(w.kwh_hdd_a, 3) AS kwh_na_stopniodzien_porown,
       round(w.kwh_hdd_b, 3) AS kwh_na_stopniodzien_poprz,
       round(100 * (w.kwh_hdd_a / nullif(w.kwh_hdd_b, 0) - 1), 1) AS kwh_na_stopniodzien_zmiana_proc,
       coalesce(w.dni_cwu, 0) AS cwu_dni_porown,
       CASE WHEN w.cwu_ok THEN round(w.cwu_a, 2) END AS cwu_kwh_dobe_porown,
       CASE WHEN w.cwu_ok THEN round(w.cwu_b, 2) END AS cwu_kwh_dobe_poprz,
       CASE WHEN w.cwu_ok THEN round(100 * (w.cwu_a / nullif(w.cwu_b, 0) - 1), 1) END AS cwu_zmiana_proc,
       -- PV
       s.odd AS pv_oddanie_kwh,
       s.slonce AS pv_naslonecznienie_kwh_m2,
       round(s.odd / nullif(s.slonce, 0), 3) AS oddanie_na_naslonecznienie,
       round(s.odd_bil / nullif(s.slonce_bil, 0), 3) AS oddanie_bil_na_naslonecznienie,
       coalesce(s.dni_pv, 0) AS dni_pv,
       coalesce(s.dni_pv_szacowane, 0) AS dni_pv_szacowane,
       round(100.0 * coalesce(s.dni_pv, 0) / ((q.sezon_od + interval '1 year')::date - q.sezon_od), 1) AS kompletnosc_pv_proc,
       coalesce(s.dni_pv >= 0.95 * s.dni_sezonu, false) AS pv_pelny_sezon,
       coalesce(w.dni_pv, 0) AS pv_dni_porown,
       CASE WHEN w.pv_ok THEN round(w.pv_a, 3) END AS oddanie_na_naslonecznienie_porown,
       CASE WHEN w.pv_ok THEN round(w.pv_b, 3) END AS oddanie_na_naslonecznienie_poprz,
       CASE WHEN w.pv_ok THEN round(100 * (w.pv_a / nullif(w.pv_b, 0) - 1), 1) END AS oddanie_na_naslonecznienie_zmiana_proc,
       pr.produkcja AS produkcja_kwh,
       coalesce(pr.miesiace, 0) AS miesiace_z_produkcja,
       CASE WHEN pr.uzysk_komplet THEN pr.uzysk END AS uzysk_kwh_kwp,
       pr.auto AS autokonsumpcja_kwh,
       coalesce(pr.miesiace_auto, 0) AS miesiace_z_autokonsumpcja,
       round(100 * pr.auto / nullif(pr.produkcja_auto, 0), 1) AS autokonsumpcja_proc,
       round(pr.produkcja_slonce / nullif(pr.slonce, 0), 3) AS produkcja_na_naslonecznienie
FROM klucze q
LEFT JOIN s  ON s.household_id  = q.household_id AND s.sezon_od  = q.sezon_od
LEFT JOIN pr ON pr.household_id = q.household_id AND pr.sezon_od = q.sezon_od
LEFT JOIN energia.v_sezony z ON z.household_id = q.household_id AND z.sezon_od = q.sezon_od
LEFT JOIN w ON w.household_id = q.household_id AND w.sezon_od = q.sezon_od;

COMMENT ON VIEW energia.v_wydajnosc IS 'Wydajność (przybliżona): pompa kWh/stopniodzień i CWU, PV oddanie/nasłonecznienie, sezon do sezonu na tych samych dniach roku';
COMMENT ON COLUMN energia.v_wydajnosc.kwh_na_stopniodzien_porown IS 'Ten sezon, tylko dni kalendarzowe z danymi w obu sezonach; NULL poniżej 300 stopniodni w którymkolwiek';
COMMENT ON COLUMN energia.v_wydajnosc.kwh_na_stopniodzien_poprz IS 'Poprzedni sezon na tych samych dniach kalendarzowych';
COMMENT ON COLUMN energia.v_wydajnosc.produkcja_kwh IS 'Suma z miesięcy z wpisaną produkcją (miesiace_z_produkcja); poniżej 12 sezon niepełny';
COMMENT ON COLUMN energia.v_wydajnosc.autokonsumpcja_proc IS 'Autokonsumpcja / produkcja z miesięcy, w których znane są obie';
COMMENT ON COLUMN energia.v_wydajnosc.pv_oddanie_kwh IS 'Surowe oddanie tylko z dób ujętych we wskaźniku (dni_pv), nie suma sezonu';

-- ═══════════════════════════════════════════
-- 7. Uprawnienia
-- ═══════════════════════════════════════════
REVOKE ALL ON energia.v_dzienne, energia.v_miesieczne, energia.v_sezony, energia.v_profil_godzinowy,
              energia.v_zmiany_efekt, energia.v_wydajnosc FROM PUBLIC, anon, authenticated;
GRANT SELECT ON energia.v_dzienne, energia.v_miesieczne, energia.v_sezony, energia.v_profil_godzinowy,
                energia.v_zmiany_efekt, energia.v_wydajnosc TO authenticated, service_role;
REVOKE ALL ON FUNCTION energia.zmiany_efekt(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION energia.zmiany_efekt(int) TO authenticated, service_role;
