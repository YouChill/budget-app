-- Synchronizacja na żywo między urządzeniami (#188).
--
-- Tabele budzet.*, na których stoją widoki wydatków, trafiają do publikacji
-- supabase_realtime. Nic poza nimi: kopie zapasowe transakcji, energia.*
-- i public.profiles zostają poza publikacją.
--
-- REPLICA IDENTITY FULL: aplikacja nasłuchuje z filtrem household_id=eq.<id>,
-- a zdarzenie DELETE da się filtrować tylko wtedy, gdy WAL niesie cały stary
-- wiersz (https://supabase.com/docs/guides/realtime/postgres-changes).
--   * DELETE nie przechodzi przez RLS. Klient dostaje wtedy sam klucz główny,
--     bez treści (decyzja właściciela z 2026-12-26 w #188).
--   * INSERT i UPDATE przechodzą przez RLS roli authenticated. Potrzebne USAGE
--     na schemacie i SELECT na tabelach nadała 20261209120000; niżej tylko
--     sprawdzamy, że nadal są i że RLS jest włączone.
--   * Koszt: UPDATE i DELETE zapisują w WAL także stary wiersz. INSERT (import)
--     bez zmian. Zatwierdzenie kolejki to jeden UPDATE na operację.
--
-- Bezpieczna dla działającej starej wersji aplikacji: dane, granty i polityki
-- bez zmian. Blokady są krótkie (tylko katalog), a lock_timeout przerywa całą
-- migrację, zamiast ustawić za sobą kolejkę zapytań.
-- Rollback: supabase/rollbacks/20261226120000_realtime_budzet.sql.

DO $$
DECLARE
  v_tabele text[] := ARRAY[
    'transakcje', 'kategorie', 'osoby', 'transakcje_dowody', 'budzety', 'zobowiazania'];
  v_wszystkie boolean;
  v_tabela regclass;
  t text;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  FOREACH t IN ARRAY v_tabele LOOP
    v_tabela := format('budzet.%I', t)::regclass;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = v_tabela) THEN
      RAISE EXCEPTION '%: RLS wyłączone, zmiany dostałby każdy zalogowany', v_tabela;
    END IF;
    IF NOT has_schema_privilege('authenticated', 'budzet', 'USAGE')
       OR NOT has_table_privilege('authenticated', v_tabela, 'SELECT') THEN
      RAISE EXCEPTION '%: authenticated bez prawa odczytu, zdarzenia by nie dochodziły', v_tabela;
    END IF;
    IF (SELECT relreplident FROM pg_class WHERE oid = v_tabela) <> 'f' THEN
      EXECUTE format('ALTER TABLE %s REPLICA IDENTITY FULL', v_tabela);
    END IF;
  END LOOP;

  -- Publikację tworzy Supabase. Poza nim (testy) może jej nie być.
  SELECT puballtables OR EXISTS (SELECT 1 FROM pg_publication_namespace n WHERE n.pnpubid = p.oid)
    INTO v_wszystkie FROM pg_publication p WHERE p.pubname = 'supabase_realtime';
  IF NOT FOUND THEN
    RAISE NOTICE 'Brak publikacji supabase_realtime, tabele do niej nie trafiły';
    RETURN;
  END IF;
  -- Taka publikacja wysyłałaby też kopie zapasowe, energia.* albo profiles.
  IF v_wszystkie THEN
    RAISE EXCEPTION 'Publikacja supabase_realtime obejmuje wszystkie tabele albo całe schematy';
  END IF;

  FOREACH t IN ARRAY v_tabele LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                    WHERE pubname = 'supabase_realtime' AND schemaname = 'budzet' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE budzet.%I', t);
    END IF;
  END LOOP;
END $$;

-- Weryfikacja na produkcji po wdrożeniu (dokładnie sześć wierszy, wszystkie budzet):
--   SELECT schemaname, tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' ORDER BY 1, 2;
--   SELECT relname, relreplident FROM pg_class WHERE relnamespace = 'budzet'::regnamespace AND relreplident = 'f';
