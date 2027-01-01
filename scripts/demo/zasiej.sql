-- Zmyślone dane gospodarstwa demo: wydatki, oszczędności, paliwo, gaz, woda i ścieki, Prąd (#293, #225).
--
--   psql -v ON_ERROR_STOP=1 -f scripts/demo/zasiej.sql
--
-- * Pisze tylko do „Rodziny Demo”: inne id albo nazwa przerywa skrypt.
-- * Wszystkie liczby są wymyślone: wzór na porę roku i szum z md5. Nic nie pochodzi z prawdziwych danych.
-- * Daty liczą się od dnia uruchomienia. Ponowne uruchomienie usuwa dane demo z modułów i zasiewa je od nowa.
--   Z wydatków i kolejki usuwa tylko własne wpisy (id od „de000000-”, dowody „demo-” jeszcze nierozliczone),
--   z zobowiązań także dopisane w demo u zmyślonych sprzedawców.
-- * Na produkcji uruchamia go właściciel albo ktoś za jego zgodą.
BEGIN;
SET LOCAL statement_timeout = '120s';

CREATE OR REPLACE FUNCTION pg_temp.hh() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT 'a0000000-de00-de00-de00-000000000001'::uuid $$;
CREATE OR REPLACE FUNCTION pg_temp.dzis() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Europe/Warsaw')::date $$;
CREATE OR REPLACE FUNCTION pg_temp.m0() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date_trunc('month', pg_temp.dzis())::date $$;
-- Stałe id: ponowne zasianie nadaje te same.
CREATE OR REPLACE FUNCTION pg_temp.id(klucz text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('de000000' || substr(md5(klucz), 9))::uuid $$;
-- Powtarzalny „los” 0–1.
CREATE OR REPLACE FUNCTION pg_temp.los(klucz text) RETURNS float8 LANGUAGE sql IMMUTABLE AS $$ SELECT ('x' || substr(md5(klucz), 1, 7))::bit(28)::int / 268435456.0 $$;
-- Zima = 1, lato = 0.
CREATE OR REPLACE FUNCTION pg_temp.zima(d date) RETURNS float8 LANGUAGE sql IMMUTABLE AS $$ SELECT (1 + cos(2 * pi() * (extract(doy FROM d) - 15) / 365)) / 2 $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.households WHERE id = pg_temp.hh() AND name = 'Rodzina Demo') THEN
    RAISE EXCEPTION 'To nie jest baza z gospodarstwem „Rodzina Demo”, nic nie zapisano';
  END IF;
  IF (SELECT count(DISTINCT nazwa) FROM budzet.osoby WHERE household_id = pg_temp.hh() AND nazwa IN ('Anna', 'Marek')) <> 2 THEN
    RAISE EXCEPTION 'Gospodarstwo demo nie ma osób Anna i Marek, nic nie zapisano';
  END IF;
END $$;

-- ═══ Sprzątanie poprzedniego zasiewu ═══
-- Miesiąc, który demo ma już wypełniony własnymi wpisami (co najmniej 10), nie dostaje codziennych wydatków.
-- Pojedyncze wpisy dodane podczas oglądania demo tego nie wyłączają, ani miesiąc zasiany poprzednio.
CREATE TEMP TABLE zajete ON COMMIT DROP AS
  SELECT date_trunc('month', data)::date AS m FROM budzet.transakcje WHERE household_id = pg_temp.hh()
   GROUP BY 1 HAVING count(*) FILTER (WHERE id::text NOT LIKE 'de000000-%') >= 10 AND NOT bool_or(id::text LIKE 'de000000-%' AND komentarz = 'Czynsz');
DELETE FROM media.faktury WHERE household_id = pg_temp.hh();
DELETE FROM media.odczyty WHERE household_id = pg_temp.hh();
DELETE FROM pojazdy.tankowania WHERE household_id = pg_temp.hh();
DELETE FROM pojazdy.auta WHERE household_id = pg_temp.hh();
DELETE FROM budzet.salda_oszczednosci WHERE household_id = pg_temp.hh();
DELETE FROM budzet.konta_oszczednosci WHERE household_id = pg_temp.hh();
DELETE FROM energia.licznik_godzinowy WHERE household_id = pg_temp.hh();
DELETE FROM energia.odczyty_miesieczne WHERE household_id = pg_temp.hh();
DELETE FROM energia.pompa_dzienna WHERE household_id = pg_temp.hh();
DELETE FROM energia.pogoda_dzienna WHERE household_id = pg_temp.hh();
DELETE FROM energia.taryfy WHERE household_id = pg_temp.hh();
DELETE FROM energia.faktury WHERE household_id = pg_temp.hh();
DELETE FROM energia.ceny_wegla WHERE household_id = pg_temp.hh();
DELETE FROM energia.instalacja WHERE household_id = pg_temp.hh();
DELETE FROM energia.zmiany_ustawien WHERE household_id = pg_temp.hh();
DELETE FROM energia.inwestycja WHERE household_id = pg_temp.hh();
DELETE FROM budzet.transakcje_dowody WHERE household_id = pg_temp.hh() AND zrodlo = 'csv' AND zrodlo_id LIKE 'demo-%' AND status = 'nowy';
-- Także dopisane ręcznie u zmyślonych sprzedawców: numer mógłby się powtórzyć.
DELETE FROM budzet.zobowiazania WHERE household_id = pg_temp.hh() AND (id::text LIKE 'de000000-%' OR kontrahent LIKE '% demo');
DELETE FROM budzet.transakcje WHERE household_id = pg_temp.hh() AND id::text LIKE 'de000000-%';

-- ═══ Codzienne wydatki i przychody, 24 miesiące ═══
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz)
SELECT pg_temp.id(k.klucz), pg_temp.hh(), k.data, w.typ, round((w.kwota * (1 + w.rozrzut * (pg_temp.los(k.klucz) - 0.5)))::numeric, 2), w.kategoria, w.podkategoria, w.osoba, w.komentarz
  FROM generate_series(pg_temp.m0() - interval '24 months', pg_temp.m0(), '1 month') m(pocz)
 CROSS JOIN (VALUES
    ('Przychód', 5200, 0, 'Wynagrodzenie', 'Anna', 'Anna', 'Wynagrodzenie', 1, 10),
    ('Przychód', 6100, 0, 'Wynagrodzenie', 'Marek', 'Marek', 'Wynagrodzenie', 1, 10),
    ('Przychód', 800, 0, 'Inne przychody', '500+', 'Anna', 'Świadczenie na dziecko', 1, 15),
    ('Wydatek', 2100, 0, 'Dom', 'Czynsz', 'Marek', 'Czynsz', 1, 5),
    ('Wydatek', 1650, 0, 'Kredyty/Raty', 'Pożyczka prywatna', 'Marek', 'Rata', 1, 5),
    ('Wydatek', 480, 1.6, 'Dom', 'Wyposażenie', 'Anna', 'Rzeczy do domu', 1, 19),
    ('Wydatek', 320, 0, 'Edukacja', 'Kursy i lekcje', 'Anna', 'Kurs językowy', 1, 7),
    ('Wydatek', 180, 1, 'Dzieci', 'Szkoła', 'Marek', 'Wydatki szkolne', 1, 11),
    ('Wydatek', 200, 0.6, 'Zdrowie', 'Wizyty lekarskie', 'Marek', 'Dentysta', 1, 20),
    ('Wydatek', 140, 1.2, 'Inne', 'Prezenty', 'Anna', 'Prezent', 1, 23),
    ('Wydatek', 79, 0, 'Dom', 'Internet', 'Marek', 'Internet światłowodowy', 1, 8),
    ('Wydatek', 165, 1.2, 'Jedzenie', 'Zakupy domowe', 'Anna', 'Zakupy tygodniowe', 5, 3),
    ('Wydatek', 95, 1.2, 'Jedzenie', 'Zakupy domowe', 'Marek', 'Zakupy', 4, 5),
    ('Wydatek', 85, 0.8, 'Jedzenie', 'Restauracje', 'Marek', 'Obiad na mieście', 2, 9),
    ('Wydatek', 65, 0.6, 'Dom', 'Chemia/środki czystości', 'Anna', 'Drogeria', 1, 12),
    ('Wydatek', 60, 1, 'Zdrowie', 'Leki', 'Anna', 'Apteka', 1, 17),
    ('Wydatek', 350, 0, 'Dzieci', 'Zajęcia dodatkowe', 'Marek', 'Basen i angielski', 1, 6),
    ('Wydatek', 40, 0, 'Rozrywka', 'Subskrypcje', 'Marek', 'Filmy i muzyka', 1, 14),
    ('Wydatek', 120, 0.5, 'Rozrywka', 'Sport', 'Anna', 'Karnet', 1, 4),
    ('Wydatek', 210, 1.2, 'Ubrania', 'Dorośli', 'Anna', 'Ubrania', 1, 21)
  ) w(typ, kwota, rozrzut, kategoria, podkategoria, osoba, komentarz, razy, dzien)
 CROSS JOIN LATERAL generate_series(1, w.razy) nr
 CROSS JOIN LATERAL (SELECT concat_ws('|', 'tx', to_char(m.pocz, 'YYYY-MM'), w.podkategoria, w.osoba, nr) AS klucz,
                            m.pocz::date + least(w.dzien - 1 + (nr - 1) * 6, 27) AS data) k
 WHERE k.data <= pg_temp.dzis() AND m.pocz::date NOT IN (SELECT m FROM zajete);

-- Limity na bieżący rok jak w ostatnim roku, który je ma.
INSERT INTO budzet.budzety (household_id, kategoria, limit_kwota, miesiac, rok, osoba, zakres)
SELECT household_id, kategoria, limit_kwota, miesiac, extract(year FROM pg_temp.dzis())::int, osoba, zakres
  FROM budzet.budzety b
 WHERE household_id = pg_temp.hh() AND miesiac IS NULL
   AND rok = (SELECT max(rok) FROM budzet.budzety WHERE household_id = pg_temp.hh() AND rok < extract(year FROM pg_temp.dzis()))
   AND NOT EXISTS (SELECT 1 FROM budzet.budzety WHERE household_id = pg_temp.hh() AND rok = extract(year FROM pg_temp.dzis()));

-- Kolejka „Do rozliczenia”.
INSERT INTO budzet.transakcje_dowody (household_id, zrodlo, zrodlo_id, data, kwota_pelna, opis, osoba)
SELECT pg_temp.hh(), 'csv', 'demo-' || (pg_temp.dzis() - nr), pg_temp.dzis() - nr, -kwota, opis, osoba
  FROM (VALUES (1, 64.20, 'PIEKARNIA POD LIPĄ', 'Anna'), (2, 139.99, 'SKLEP SPORTOWY', 'Marek'), (3, 28.50, 'KINO PANORAMA', 'Anna')) d(nr, kwota, opis, osoba)
ON CONFLICT DO NOTHING; -- zatwierdzona albo wykluczona wcześniej nie wraca do kolejki

-- ═══ Oszczędności: cztery konta, salda co miesiąc ═══
INSERT INTO budzet.konta_oszczednosci (id, household_id, nazwa, rodzaj, opakowanie, kolejnosc)
SELECT pg_temp.id('konto|' || nr), pg_temp.hh(), nazwa, rodzaj, opakowanie, nr
  FROM (VALUES (1, 'Konto oszczędnościowe', 'konto', NULL), (2, 'Obligacje', 'obligacje', NULL),
               (3, 'IKE Anna', 'etf', 'ike'), (4, 'Poduszka na wakacje', 'lokata', NULL)) k(nr, nazwa, rodzaj, opakowanie);
INSERT INTO budzet.salda_oszczednosci (household_id, konto_id, miesiac, saldo)
SELECT pg_temp.hh(), pg_temp.id('konto|' || k.nr), (pg_temp.m0() - make_interval(months => 24 - i))::date,
       round((k.start + i * k.krok + k.start * k.szum * (pg_temp.los(concat_ws('|', 'saldo', k.nr, i)) - 0.5))::numeric, 2)
  FROM (VALUES (1, 12000, 900, 0.08), (2, 8000, 600, 0), (3, 5000, 500, 0.25), (4, 1500, 120, 0.1)) k(nr, start, krok, szum)
 CROSS JOIN generate_series(0, 23) i;

-- ═══ Paliwo: dwa auta ═══
INSERT INTO pojazdy.auta (id, household_id, nazwa, paliwo, kolejnosc)
VALUES (pg_temp.id('auto|1'), pg_temp.hh(), 'Kombi', 'benzyna', 1), (pg_temp.id('auto|2'), pg_temp.hh(), 'Miejskie', 'benzyna', 2);
CREATE TEMP TABLE tank ON COMMIT DROP AS
SELECT a.nr AS auto, i, pg_temp.dzis() - 3 - (a.razy - i) * a.co_dni AS data, i % 9 <> 5 AS do_pelna,
       (a.licznik + sum(x.km) OVER (PARTITION BY a.nr ORDER BY i))::int AS przebieg, x.km * a.spalanie / 100 * (0.94 + 0.12 * pg_temp.los(concat_ws('|', 'l', a.nr, i))) AS litry
  FROM (VALUES (1, 48, 15, 61000, 640, 6.9), (2, 24, 30, 23000, 480, 5.4)) a(nr, razy, co_dni, licznik, km, spalanie)
 CROSS JOIN LATERAL generate_series(1, a.razy) i
 CROSS JOIN LATERAL (SELECT round(a.km * (0.85 + 0.3 * pg_temp.los(concat_ws('|', 'km', a.nr, i)))) AS km) x;
-- Tankowanie częściowe przenosi resztę litrów na następne, więc spalanie od pełna do pełna zostaje realne.
CREATE TEMP TABLE tankowania ON COMMIT DROP AS
SELECT t.*, round(pelne::numeric, 2) AS l, round((pelne * (5.95 + 0.5 * pg_temp.los('cena|' || to_char(data, 'YYYY-MM'))))::numeric, 2) AS kwota
  FROM (SELECT *, CASE WHEN NOT do_pelna THEN litry * 0.5 ELSE litry + COALESCE(CASE WHEN NOT lag(do_pelna) OVER w THEN lag(litry) OVER w * 0.5 END, 0) END AS pelne
          FROM tank WINDOW w AS (PARTITION BY auto ORDER BY i)) t;
-- Ostatnie tankowanie Kombi czeka na wydatek z banku, więc widać też stan „bez wydatku”.
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz)
SELECT pg_temp.id(concat_ws('|', 'paliwo', auto, i)), pg_temp.hh(), data, 'Wydatek', kwota, 'Transport', 'Paliwo', CASE auto WHEN 1 THEN 'Marek' ELSE 'Anna' END, 'Stacja paliw'
  FROM tankowania WHERE NOT (auto = 1 AND i = 48);
INSERT INTO pojazdy.tankowania (id, household_id, auto_id, data, litry, przebieg_km, do_pelna, kwota_paragonu, transakcja_id)
SELECT pg_temp.id(concat_ws('|', 'tank', auto, i)), pg_temp.hh(), pg_temp.id('auto|' || auto), data, l, przebieg, do_pelna, kwota,
       CASE WHEN NOT (auto = 1 AND i = 48) THEN pg_temp.id(concat_ws('|', 'paliwo', auto, i)) END
  FROM tankowania;

-- ═══ Gaz, woda i ścieki: odczyty co miesiąc, faktury co dwa miesiące ═══
CREATE TEMP TABLE zuzycie ON COMMIT DROP AS
SELECT r.rodzaj, m::date AS m, CASE r.rodzaj WHEN 'gaz' THEN round(10 + 45 * pg_temp.zima(m::date + 15) * (0.9 + 0.2 * pg_temp.los('gaz|' || m::date)))
                                   ELSE round(8 + 5 * pg_temp.los('woda|' || m::date)) END::int AS m3
  FROM (VALUES ('gaz'), ('woda')) r(rodzaj) CROSS JOIN generate_series(pg_temp.m0() - interval '24 months', pg_temp.m0() - interval '1 month', '1 month') m;
INSERT INTO media.odczyty (id, household_id, licznik, data, stan_m3)
SELECT pg_temp.id(concat_ws('|', 'odczyt', rodzaj, m)), pg_temp.hh(), rodzaj, m, CASE rodzaj WHEN 'gaz' THEN 3200 ELSE 410 END + COALESCE(sum(m3) OVER (PARTITION BY rodzaj ORDER BY m ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
  FROM zuzycie
UNION ALL
SELECT pg_temp.id('odczyt|' || rodzaj || '|teraz'), pg_temp.hh(), rodzaj, pg_temp.m0(), CASE rodzaj WHEN 'gaz' THEN 3200 ELSE 410 END + sum(m3) FROM zuzycie GROUP BY rodzaj;

CREATE TEMP TABLE rachunki ON COMMIT DROP AS
SELECT f.*, round((f.m3 * f.cena + f.stala)::numeric, 2) AS kwota, f.wystawiona + 14 AS termin
  FROM (SELECT r.rodzaj, r.nazwa, r.sprzedawca, z.od, z.do_dnia, z.m3, CASE WHEN r.rodzaj = 'gaz' THEN round(z.m3 * 11.2, 1) END AS kwh, r.stala,
               r.cena * (1 + 0.06 * (extract(year FROM z.od) - extract(year FROM pg_temp.dzis()) + 1)) AS cena, z.do_dnia + 1 AS wystawiona,
               r.skrot || '/' || to_char(z.do_dnia, 'YYYY/MM') AS numer
          FROM (VALUES ('gaz', 'Gaz', 'gazownia demo', 'GAZ', 3.6, 42), ('woda', 'Woda', 'wodociągi demo', 'WODA', 5.2, 9), ('scieki', 'Ścieki', 'kanalizacja demo', 'KAN', 7.9, 6)) r(rodzaj, nazwa, sprzedawca, skrot, cena, stala)
         CROSS JOIN LATERAL (
           SELECT min(m) AS od, (max(m) + interval '1 month')::date - 1 AS do_dnia, sum(m3) AS m3
             FROM (SELECT *, row_number() OVER (ORDER BY m DESC) AS nr FROM zuzycie WHERE rodzaj = CASE r.rodzaj WHEN 'gaz' THEN 'gaz' ELSE 'woda' END) q
            GROUP BY (nr - 1) / 2) z) f;
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz)
SELECT pg_temp.id('rachunek|' || numer), pg_temp.hh(), termin, 'Wydatek', kwota, 'Mieszkanie', nazwa, 'Marek', 'Faktura ' || numer || ', ' || lower(nazwa) FROM rachunki;
-- Wydatek z terminem w przyszłości czeka na bank, reszta jest zapłacona.
INSERT INTO budzet.zobowiazania (id, household_id, kontrahent, dokument, kwota_pelna, data_wystawienia, termin, kategoria, podkategoria, status, transakcja_id, czeka_na_bank)
SELECT pg_temp.id('zobowiazanie|' || numer), pg_temp.hh(), sprzedawca, numer, kwota, wystawiona, termin, 'Mieszkanie', nazwa,
       CASE WHEN termin >= pg_temp.dzis() THEN 'otwarte' ELSE 'oplacone' END, pg_temp.id('rachunek|' || numer), termin >= pg_temp.dzis() FROM rachunki;
INSERT INTO media.faktury (id, household_id, rodzaj, numer, okres_od, okres_do, zuzycie_m3, zuzycie_kwh, transakcja_id, zobowiazanie_id)
SELECT pg_temp.id('faktura|' || numer), pg_temp.hh(), rodzaj, numer, od, do_dnia, m3, kwh, pg_temp.id('rachunek|' || numer), pg_temp.id('zobowiazanie|' || numer) FROM rachunki;

-- ═══ Prąd: trzy pełne lata i bieżący, do wczoraj ═══
CREATE TEMP TABLE dni ON COMMIT DROP AS
SELECT d::date AS d, round((21 - 21 * pg_temp.zima(d::date) + 7 * (pg_temp.los('temp|' || d::date) - 0.5))::numeric, 1) AS temp,
       round(((0.5 + 5.2 * (1 - pg_temp.zima(d::date - 10))) * (0.45 + 0.75 * pg_temp.los('slonce|' || d::date)))::numeric, 2) AS slonce
  FROM generate_series(make_date(extract(year FROM pg_temp.dzis())::int - 3, 1, 1)::timestamp, pg_temp.dzis() - 1, '1 day') d;
INSERT INTO energia.pogoda_dzienna (household_id, data, temp_sr_c, temp_min_c, temp_max_c, naslonecznienie_kwh_m2)
SELECT pg_temp.hh(), d, temp, temp - 4, temp + 5, slonce FROM dni;
INSERT INTO energia.pompa_dzienna (household_id, data, ogrzewanie_kwh, cwu_kwh, temp_zewn_c)
SELECT pg_temp.hh(), d, round((greatest(0, 15 - temp) * 1.15 * (0.9 + 0.2 * pg_temp.los('pompa|' || d)))::numeric, 2), round((2.6 + 0.8 * pg_temp.los('cwu|' || d))::numeric, 2), temp FROM dni;
-- Godzina po godzinie: dom, pompa i słońce. Pobór i oddanie po bilansowaniu to nadwyżka jednej strony.
INSERT INTO energia.licznik_godzinowy (household_id, od, pobor_kwh, oddanie_kwh, pobor_bil_kwh, oddanie_bil_kwh, zrodlo)
SELECT pg_temp.hh(), od, round((greatest(0, zuzycie - pv) + wspolne)::numeric, 3), round((greatest(0, pv - zuzycie) + wspolne)::numeric, 3),
       round(greatest(0, zuzycie - pv)::numeric, 3), round(greatest(0, pv - zuzycie)::numeric, 3), 'elicznik_csv'
  FROM (SELECT *, 0.05 * least(zuzycie, pv) AS wspolne
          FROM (SELECT g.od, dni.slonce * 4.9 * k.waga / sum(k.waga) OVER (PARTITION BY dni.d) AS pv,
                       (0.25 + CASE WHEN g.h BETWEEN 6 AND 8 THEN 0.25 WHEN g.h BETWEEN 16 AND 21 THEN 0.45 ELSE 0 END) * (0.7 + 0.6 * pg_temp.los('dom|' || g.od))
                         + p.ogrzewanie_kwh / 24 + CASE WHEN g.h IN (4, 13) THEN p.cwu_kwh / 2 ELSE 0 END AS zuzycie
                  FROM (SELECT od, (od AT TIME ZONE 'Europe/Warsaw')::date AS d, extract(hour FROM od AT TIME ZONE 'Europe/Warsaw')::int AS h
                          FROM generate_series((SELECT min(d) FROM dni)::timestamp AT TIME ZONE 'Europe/Warsaw', (pg_temp.dzis()::timestamp AT TIME ZONE 'Europe/Warsaw') - interval '1 hour', '1 hour') od) g
                  JOIN dni ON dni.d = g.d JOIN energia.pompa_dzienna p ON p.household_id = pg_temp.hh() AND p.data = g.d
                 CROSS JOIN LATERAL (SELECT CASE WHEN g.h BETWEEN 5 AND 20 THEN exp(-((g.h - 12.5) ^ 2) / (2 * (3.3 - 1.3 * pg_temp.zima(g.d)) ^ 2)) ELSE 0 END::float8 AS waga) k) h) x;

CREATE TEMP TABLE roczne ON COMMIT DROP AS
SELECT r AS rok, round((0.92 + 0.05 * (r - extract(year FROM pg_temp.dzis())))::numeric, 4) AS cena FROM generate_series(extract(year FROM pg_temp.dzis())::int - 3, extract(year FROM pg_temp.dzis())::int) r;
INSERT INTO energia.taryfy (household_id, od, "do", taryfa, cena_kwh_brutto)
SELECT pg_temp.hh(), make_date(rok, 1, 1), CASE WHEN rok < extract(year FROM pg_temp.dzis()) THEN make_date(rok, 12, 31) END, 'G11', cena FROM roczne;
INSERT INTO energia.ceny_wegla (household_id, rok, cena_t_brutto, zrodlo)
SELECT pg_temp.hh(), rok, 1500 + 40 * (rok - extract(year FROM pg_temp.dzis())::int), 'prognoza' FROM roczne;
INSERT INTO energia.inwestycja (household_id, koszt_netto, data_uruchomienia, zuzycie_bazowe_kwh, rok_bazowy, wegiel_t_rok, wzrost_cen_pradu, wzrost_cen_wegla, uwagi)
SELECT pg_temp.hh(), 42000, make_date(min(rok), 1, 1), 3600, min(rok) - 1, 3.5, 4, 3, 'Zmyślone dane demo' FROM roczne;
INSERT INTO energia.instalacja (household_id, od, typ, moc_kw, opis)
SELECT pg_temp.hh(), make_date(min(rok), 1, 1), t.typ, t.moc, t.opis FROM roczne CROSS JOIN (VALUES ('pv', 6.0, 'Panele na dachu'), ('pompa', 7.0, 'Pompa powietrze-woda')) t(typ, moc, opis) GROUP BY t.typ, t.moc, t.opis;
INSERT INTO energia.zmiany_ustawien (household_id, od, "do", kategoria, opis, wynik)
SELECT pg_temp.hh(), z.od::timestamp AT TIME ZONE 'Europe/Warsaw', z.koniec::timestamp AT TIME ZONE 'Europe/Warsaw', z.kategoria, z.opis, z.wynik
  FROM (SELECT extract(year FROM pg_temp.dzis())::int AS rok) r
 CROSS JOIN LATERAL (VALUES
   (make_date(r.rok - 2, 11, 15), make_date(r.rok - 1, 1, 10), 'obnizenie', 'Obniżenie nocne o 2°C', 'Rano było za chłodno, wróciliśmy do stałej temperatury'),
   (make_date(r.rok - 1, 2, 1), NULL::date, 'krzywa', 'Krzywa grzewcza niżej o 2°C', NULL),
   (make_date(r.rok - 1, 5, 1), NULL, 'cwu', 'Ciepła woda grzana o 13:00, przy słońcu', NULL)) z(od, koniec, kategoria, opis, wynik);
-- Faktury półroczne: opust 1:0,8 za oddany prąd i opłata stała.
INSERT INTO energia.faktury (household_id, numer, data_wystawienia, okres_od, okres_do, kwota_brutto, zuzycie_kwh, typ)
SELECT pg_temp.hh(), 'PRAD/' || to_char(p.od, 'YYYY') || '/' || CASE WHEN extract(month FROM p.od) = 1 THEN 1 ELSE 2 END, p.koniec + 5, p.od, p.koniec,
       round((greatest(0, s.pobor - 0.8 * s.oddanie) * r.cena + 6 * 24)::numeric, 2), round(s.pobor, 1), 'rozliczeniowa'
  FROM (SELECT od::date AS od, (od + interval '6 months')::date - 1 AS koniec FROM generate_series((SELECT min(d) FROM dni)::timestamp, pg_temp.dzis(), '6 months') od) p
  JOIN roczne r ON r.rok = extract(year FROM p.od)
 CROSS JOIN LATERAL (SELECT sum(pobor_bil_kwh) AS pobor, sum(oddanie_bil_kwh) AS oddanie FROM energia.licznik_godzinowy
                      WHERE household_id = pg_temp.hh() AND od >= p.od::timestamp AT TIME ZONE 'Europe/Warsaw' AND od < (p.koniec + 1)::timestamp AT TIME ZONE 'Europe/Warsaw') s
 WHERE p.koniec + 5 <= pg_temp.dzis();
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, podkategoria, osoba, komentarz)
SELECT pg_temp.id('prad|' || numer), household_id, data_wystawienia, 'Wydatek', kwota_brutto, 'Dom', 'Media', 'Marek', 'Faktura ' || numer || ', prąd'
  FROM energia.faktury WHERE household_id = pg_temp.hh() AND kwota_brutto > 0 AND data_wystawienia >= pg_temp.m0() - interval '24 months';
COMMIT;
