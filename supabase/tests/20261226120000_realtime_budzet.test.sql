-- Publikacja supabase_realtime (#188). Migracja przeszła już raz bez publikacji.
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.w_publikacji() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(schemaname || '.' || tablename, ' ' ORDER BY tablename), '')
    FROM pg_publication_tables WHERE pubname = 'supabase_realtime' $$;
CREATE FUNCTION pg_temp.pelne() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(oid::regclass::text, ' ' ORDER BY relname) FROM pg_class WHERE relreplident = 'f' $$;
\set szesc '''budzet.budzety budzet.kategorie budzet.osoby budzet.transakcje budzet.transakcje_dowody budzet.zobowiazania'''
SELECT set_config('test.szesc', :szesc, false) \g /dev/null

DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pg_publication), 'migracja nie tworzy publikacji';
  ASSERT pg_temp.pelne() = current_setting('test.szesc'), 'FULL dokładnie na sześciu tabelach: ' || pg_temp.pelne();
END $$;

-- Jak na produkcji: pusta publikacja i kopia zapasowa transakcji w budzet.
CREATE PUBLICATION supabase_realtime;
CREATE TABLE budzet.transakcje_backup_test (id int PRIMARY KEY);
\ir ../migrations/20261226120000_realtime_budzet.sql
DO $$ BEGIN
  ASSERT pg_temp.w_publikacji() = current_setting('test.szesc'), 'w publikacji dokładnie sześć tabel: ' || pg_temp.w_publikacji();
END $$;

-- Część tabel dodana wcześniej ręcznie i ponowne uruchomienie.
ALTER PUBLICATION supabase_realtime DROP TABLE budzet.osoby, budzet.budzety;
\ir ../migrations/20261226120000_realtime_budzet.sql
\ir ../migrations/20261226120000_realtime_budzet.sql
DO $$ BEGIN
  ASSERT pg_temp.w_publikacji() = current_setting('test.szesc'), 'migracja idempotentna: ' || pg_temp.w_publikacji();
  ASSERT pg_temp.pelne() = current_setting('test.szesc'), 'FULL bez zmian';
END $$;

-- Publikacja obejmująca wszystko: migracja ma się zatrzymać. \ir z błędem
-- przerwałby test, więc ON_ERROR_STOP jest na chwilę wyłączone.
\echo '(niżej jeden oczekiwany ERROR)'
ALTER PUBLICATION supabase_realtime RENAME TO wlasciwa;
CREATE PUBLICATION supabase_realtime FOR TABLES IN SCHEMA budzet;
\set ON_ERROR_STOP off
\o /dev/null
\set VERBOSITY terse
\ir ../migrations/20261226120000_realtime_budzet.sql
\set blad :ERROR
\o
\set ON_ERROR_STOP on
SELECT set_config('test.blad', :'blad', false) \g /dev/null
DO $$ BEGIN
  ASSERT current_setting('test.blad') = 'true', 'publikacja całego schematu zatrzymuje migrację';
END $$;
DROP PUBLICATION supabase_realtime;
ALTER PUBLICATION wlasciwa RENAME TO supabase_realtime;
DROP TABLE budzet.transakcje_backup_test;

-- Obca tabela w publikacji: rollback ma jej nie ruszyć.
ALTER PUBLICATION supabase_realtime ADD TABLE public.households;
\echo 'OK: publikacja realtime'
