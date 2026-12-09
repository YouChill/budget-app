-- Schemat energia (#165, epik #172 — moduł Prąd): licznik godzinowy, pompa
-- ciepła, pogoda, taryfy, faktury, parametry inwestycji, ceny węgla, zmiany
-- instalacji i dziennik zmian ustawień. Tylko struktura — bez danych i frontu.
--
-- Zależy wyłącznie od public.households i public.profiles (nie od schematu budzet).
-- Każda tabela: household_id → households ON DELETE CASCADE, RLS po household_id
-- z profiles (wzorzec 014), jawne GRANT dla authenticated i service_role.
--
-- Data API: schemat trzeba dodać do „Exposed schemas” (Project Settings → API) —
-- lokalnie supabase/config.toml (#162), na produkcji krok ręczny.
-- Rollback: supabase/rollbacks/20261209130000_schemat_energia.sql.

-- btree_gist: EXCLUDE w energia.taryfy łączy `household_id WITH =` (uuid)
-- z `daterange WITH &&` — bez rozszerzenia gist nie ma klasy operatorów dla uuid.
-- Schemat extensions (nie public) — inaczej advisor „extension_in_public”.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

CREATE SCHEMA IF NOT EXISTS energia;
COMMENT ON SCHEMA energia IS 'Moduł Prąd (#172): licznik, pompa ciepła, pogoda, taryfy, faktury, inwestycja';

-- ═══════════════════════════════════════════
-- 1. Licznik godzinowy (eLicznik Tauron)
-- ═══════════════════════════════════════════
-- od = POCZĄTEK godziny (eLicznik podaje koniec: „1:00” = 00:00–01:00 —
-- konwersja w imporcie). timestamptz obsługuje dni 23/25-godzinne przy zmianie
-- czasu; agregaty dzienne liczyć w strefie Europe/Warsaw.
-- NULL w kWh = brak odczytu (nie 0).
CREATE TABLE IF NOT EXISTS energia.licznik_godzinowy (
  household_id     uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  od               timestamptz NOT NULL,
  pobor_kwh        numeric(8,3) CHECK (pobor_kwh >= 0),
  oddanie_kwh      numeric(8,3) CHECK (oddanie_kwh >= 0),
  pobor_bil_kwh    numeric(8,3) CHECK (pobor_bil_kwh >= 0),
  oddanie_bil_kwh  numeric(8,3) CHECK (oddanie_bil_kwh >= 0),
  szacunek         boolean NOT NULL DEFAULT false,
  zrodlo           text CHECK (zrodlo IN ('elicznik_api', 'elicznik_csv')),
  zaktualizowano   timestamptz DEFAULT now(),
  PRIMARY KEY (household_id, od),
  -- pełna godzina (strefa PL ma przesunięcia całogodzinne, więc w UTC też)
  CONSTRAINT licznik_godzinowy_pelna_godzina CHECK (extract(epoch FROM od)::numeric % 3600 = 0)
);
COMMENT ON COLUMN energia.licznik_godzinowy.od IS 'Początek godziny (eLicznik podaje koniec — konwersja w imporcie)';
COMMENT ON COLUMN energia.licznik_godzinowy.pobor_bil_kwh IS 'Pobór po bilansowaniu godzinowym — podstawa rozliczenia';
COMMENT ON COLUMN energia.licznik_godzinowy.szacunek IS 'Status „szacunek CBP” w eksporcie eLicznika';

-- ═══════════════════════════════════════════
-- 2. Pompa ciepła — dziennie (Panasonic Aquarea Smart Cloud)
-- ═══════════════════════════════════════════
-- NULL = brak danych z chmury (przerwy, w których chmura pokazuje zera,
-- import zapisuje jako NULL).
CREATE TABLE IF NOT EXISTS energia.pompa_dzienna (
  household_id    uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  data            date NOT NULL,
  ogrzewanie_kwh  numeric(7,2) CHECK (ogrzewanie_kwh >= 0),
  cwu_kwh         numeric(7,2) CHECK (cwu_kwh >= 0),
  chlodzenie_kwh  numeric(7,2) CHECK (chlodzenie_kwh >= 0),
  temp_zewn_c     numeric(4,1),
  PRIMARY KEY (household_id, data)
);
COMMENT ON COLUMN energia.pompa_dzienna.temp_zewn_c IS 'Średnia z czujnika zewnętrznego pompy';

-- ═══════════════════════════════════════════
-- 3. Pogoda — dziennie (Open-Meteo, reanaliza ERA5)
-- ═══════════════════════════════════════════
-- Per gospodarstwo, bo lokalizacja jest per gospodarstwo. Stopniodni liczone
-- w widokach (temp_bazowa_hdd z energia.inwestycja), nie przechowywane.
CREATE TABLE IF NOT EXISTS energia.pogoda_dzienna (
  household_id            uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  data                    date NOT NULL,
  temp_sr_c               numeric(4,1),
  temp_min_c              numeric(4,1),
  temp_max_c              numeric(4,1),
  naslonecznienie_kwh_m2  numeric(5,2) CHECK (naslonecznienie_kwh_m2 >= 0),
  PRIMARY KEY (household_id, data),
  CONSTRAINT pogoda_dzienna_min_max CHECK (temp_min_c <= temp_max_c)
);
COMMENT ON COLUMN energia.pogoda_dzienna.naslonecznienie_kwh_m2 IS 'Suma dzienna promieniowania';

-- ═══════════════════════════════════════════
-- 4. Taryfy — cena za kWh w okresach
-- ═══════════════════════════════════════════
-- Okres [od, do] obustronnie domknięty; do NULL = obowiązuje. Okresy jednego
-- gospodarstwa nie mogą się nakładać (EXCLUDE). "do" to słowo zastrzeżone SQL —
-- w zapytaniach w cudzysłowie (PostgREST cytuje sam).
CREATE TABLE IF NOT EXISTS energia.taryfy (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id             uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  od                       date NOT NULL,
  "do"                     date,
  taryfa                   text NOT NULL CHECK (length(btrim(taryfa)) BETWEEN 1 AND 20),
  cena_kwh_brutto          numeric(6,4) NOT NULL CHECK (cena_kwh_brutto >= 0),
  cena_ponad_limit_brutto  numeric(6,4) CHECK (cena_ponad_limit_brutto >= 0),
  limit_kwh                numeric(7,1) CHECK (limit_kwh > 0),
  uwagi                    text,
  CONSTRAINT taryfy_okres CHECK ("do" IS NULL OR "do" >= od),
  -- mrożenie cen: limit i cena ponad limit występują razem
  CONSTRAINT taryfy_limit_para CHECK ((limit_kwh IS NULL) = (cena_ponad_limit_brutto IS NULL)),
  -- klucz naturalny pod upsert (ON CONFLICT nie działa na EXCLUDE)
  CONSTRAINT taryfy_household_od_uniq UNIQUE (household_id, od),
  CONSTRAINT taryfy_bez_nakladania EXCLUDE USING gist (
    household_id WITH =,
    daterange(od, "do", '[]') WITH &&
  )
);
COMMENT ON COLUMN energia.taryfy.cena_kwh_brutto IS 'Cena zmienna (energia + dystrybucja zmienna); dla G12W ważona faktycznym udziałem stref';
COMMENT ON COLUMN energia.taryfy.cena_ponad_limit_brutto IS 'NULL poza okresami mrożenia cen';
COMMENT ON COLUMN energia.taryfy.limit_kwh IS 'Limit mrożenia dla okresu';

-- ═══════════════════════════════════════════
-- 5. Faktury i korekty — kontrola modelu, nie źródło ceny
-- ═══════════════════════════════════════════
-- Bez CHECK ≥ 0 na kwocie i zużyciu: korekty bywają ujemne.
CREATE TABLE IF NOT EXISTS energia.faktury (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id      uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  numer             text CHECK (length(btrim(numer)) BETWEEN 1 AND 100),  -- opcjonalny (decyzja 2026-12-09)
  data_wystawienia  date NOT NULL,
  okres_od          date,
  okres_do          date,
  kwota_brutto      numeric(10,2),
  zuzycie_kwh       numeric(9,1),
  typ               text NOT NULL CHECK (typ IN ('rozliczeniowa', 'prognoza', 'korekta', 'nota')),
  uwagi             text,
  CONSTRAINT faktury_okres CHECK (okres_do >= okres_od),
  -- obowiązuje tylko dokumenty z numerem (NULL-e są różne)
  CONSTRAINT faktury_numer_uniq UNIQUE (household_id, numer)
);

-- ═══════════════════════════════════════════
-- 6. Inwestycja — parametry modelu zwrotu (1 wiersz na gospodarstwo)
-- ═══════════════════════════════════════════
-- koszt_netto wpisywany ręcznie (po dotacji i uldze) — baza nic nie odlicza;
-- dotacja_info / ulga_info tylko informacyjnie. Wzrosty cen w PROCENTACH rok do
-- roku (5 = 5%, decyzja właściciela 2026-12-09 — wygodniej w UI).
-- wspolczynnik_netmetering to współczynnik (0.8 = 1:0,8), nie procent.
CREATE TABLE IF NOT EXISTS energia.inwestycja (
  household_id              uuid PRIMARY KEY REFERENCES public.households(id) ON DELETE CASCADE,
  koszt_netto               numeric(12,2) CHECK (koszt_netto >= 0),
  data_uruchomienia         date,
  zuzycie_bazowe_kwh        numeric(8,1) CHECK (zuzycie_bazowe_kwh >= 0),
  rok_bazowy                smallint CHECK (rok_bazowy BETWEEN 2000 AND 2100),
  wegiel_t_rok              numeric(5,2) CHECK (wegiel_t_rok >= 0),
  wspolczynnik_netmetering  numeric(3,2) NOT NULL DEFAULT 0.8 CHECK (wspolczynnik_netmetering BETWEEN 0 AND 1),
  lata_sredniej             smallint NOT NULL DEFAULT 3 CHECK (lata_sredniej BETWEEN 1 AND 20),
  wzrost_cen_pradu          numeric(5,2) CHECK (wzrost_cen_pradu > -100),
  wzrost_cen_wegla          numeric(5,2) CHECK (wzrost_cen_wegla > -100),
  szer_geo                  numeric(8,5) CHECK (szer_geo BETWEEN -90 AND 90),
  dl_geo                    numeric(8,5) CHECK (dl_geo BETWEEN -180 AND 180),
  temp_bazowa_hdd           numeric(4,1) NOT NULL DEFAULT 18,
  dotacja_info              text,
  ulga_info                 text,
  uwagi                     text
);
COMMENT ON COLUMN energia.inwestycja.koszt_netto IS 'Po dotacji i uldze — wpisywany ręcznie, baza nic nie odlicza';
COMMENT ON COLUMN energia.inwestycja.wspolczynnik_netmetering IS 'Współczynnik net-meteringu (0.8 = 1:0,8), nie procent';
COMMENT ON COLUMN energia.inwestycja.zuzycie_bazowe_kwh IS 'Roczne zużycie domu bez pompy';
COMMENT ON COLUMN energia.inwestycja.wzrost_cen_pradu IS 'Procent rok do roku, 5 = 5%';
COMMENT ON COLUMN energia.inwestycja.wzrost_cen_wegla IS 'Procent rok do roku, 5 = 5%';

-- ═══════════════════════════════════════════
-- 7. Ceny węgla (GUS / prognoza)
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS energia.ceny_wegla (
  household_id   uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  rok            smallint NOT NULL CHECK (rok BETWEEN 2000 AND 2100),
  cena_t_brutto  numeric(8,2) NOT NULL CHECK (cena_t_brutto >= 0),
  zrodlo         text CHECK (zrodlo IN ('gus', 'prognoza')),
  PRIMARY KEY (household_id, rok)
);

-- ═══════════════════════════════════════════
-- 8. Instalacja — zmiany sprzętu (do uzysku kWh/kWp)
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS energia.instalacja (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id  uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  od            date NOT NULL,
  typ           text NOT NULL CHECK (typ IN ('pv', 'pompa')),
  moc_kw        numeric(6,3) CHECK (moc_kw > 0),
  opis          text,
  -- klucz naturalny pod idempotentny upsert (#166/#167)
  CONSTRAINT instalacja_household_od_typ_uniq UNIQUE (household_id, od, typ)
);

-- ═══════════════════════════════════════════
-- 9. Dziennik zmian ustawień (krzywa grzewcza, obniżenie nocne, CWU)
-- ═══════════════════════════════════════════
CREATE TABLE IF NOT EXISTS energia.zmiany_ustawien (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id  uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  od            timestamptz NOT NULL,
  "do"          timestamptz,
  kategoria     text NOT NULL CHECK (kategoria IN ('krzywa', 'obnizenie', 'cwu', 'inne')),
  opis          text NOT NULL,
  parametry     jsonb CHECK (jsonb_typeof(parametry) = 'object'),
  wynik         text,
  CONSTRAINT zmiany_ustawien_okres CHECK ("do" IS NULL OR "do" > od),
  -- klucz naturalny pod idempotentny upsert (#166/#167)
  CONSTRAINT zmiany_ustawien_household_od_kategoria_uniq UNIQUE (household_id, od, kategoria)
);
COMMENT ON COLUMN energia.zmiany_ustawien.parametry IS 'Np. {"obnizenie_k":5,"godziny":"22-5"}';
COMMENT ON COLUMN energia.zmiany_ustawien.wynik IS 'Ocena po czasie';

-- Indeksy pod RLS i filtrowanie po gospodarstwie (tabele z PK = id).
-- taryfy, instalacja, zmiany_ustawien, faktury: indeksy (household_id, …) z UNIQUE.
CREATE INDEX IF NOT EXISTS faktury_household_data_idx ON energia.faktury (household_id, data_wystawienia);

-- zaktualizowano = czas ostatniej zmiany wiersza (także przy upsercie z importu).
CREATE OR REPLACE FUNCTION energia.ustaw_zaktualizowano()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.zaktualizowano := pg_catalog.now();
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION energia.ustaw_zaktualizowano() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS licznik_godzinowy_zaktualizowano ON energia.licznik_godzinowy;
CREATE TRIGGER licznik_godzinowy_zaktualizowano BEFORE UPDATE ON energia.licznik_godzinowy
  FOR EACH ROW EXECUTE FUNCTION energia.ustaw_zaktualizowano();

-- ═══════════════════════════════════════════
-- 10. RLS, uprawnienia
-- ═══════════════════════════════════════════
DO $$
DECLARE
  t   text;
  -- (SELECT auth.uid()) zamiast auth.uid() — celowo inaczej niż 014: wywołanie
  -- raz na zapytanie, nie na wiersz (advisor auth_rls_initplan); semantyka ta sama.
  hh  constant text := 'household_id IN (SELECT household_id FROM public.profiles WHERE id = (SELECT auth.uid()))';
BEGIN
  FOREACH t IN ARRAY ARRAY['licznik_godzinowy','pompa_dzienna','pogoda_dzienna','taryfy','faktury',
                           'inwestycja','ceny_wegla','instalacja','zmiany_ustawien'] LOOP
    EXECUTE format('ALTER TABLE energia.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON energia.%I', t || '_select_household', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON energia.%I', t || '_insert_household', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON energia.%I', t || '_update_household', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON energia.%I', t || '_delete_household', t);
    EXECUTE format('CREATE POLICY %I ON energia.%I FOR SELECT TO authenticated USING (%s)', t || '_select_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON energia.%I FOR INSERT TO authenticated WITH CHECK (%s)', t || '_insert_household', t, hh);
    EXECUTE format('CREATE POLICY %I ON energia.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t || '_update_household', t, hh, hh);
    EXECUTE format('CREATE POLICY %I ON energia.%I FOR DELETE TO authenticated USING (%s)', t || '_delete_household', t, hh);
  END LOOP;
END $$;

REVOKE ALL ON SCHEMA energia FROM PUBLIC, anon;
REVOKE ALL ON ALL TABLES IN SCHEMA energia FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA energia TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA energia TO authenticated, service_role;
