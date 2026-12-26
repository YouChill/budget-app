-- Cofa 20261226120000_realtime_budzet.sql (#188): zdejmuje tabele budzet.*
-- z publikacji i przywraca domyślną REPLICA IDENTITY. Danych nie rusza.
-- Aplikacja działa dalej, tylko bez zmian na żywo (dane odświeżają się przy
-- powrocie do niej). Innych tabel w publikacji nie dotyka.
DO $$
DECLARE
  t text;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  FOREACH t IN ARRAY ARRAY[
    'transakcje', 'kategorie', 'osoby', 'transakcje_dowody', 'budzety', 'zobowiazania'] LOOP
    IF EXISTS (SELECT 1 FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime' AND schemaname = 'budzet' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE budzet.%I', t);
    END IF;
    EXECUTE format('ALTER TABLE budzet.%I REPLICA IDENTITY DEFAULT', t);
  END LOOP;
END $$;
