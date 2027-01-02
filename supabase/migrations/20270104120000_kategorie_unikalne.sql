-- Kategorie bez powtórzeń w gospodarstwie (#262).
--
-- Dwa urządzenia otwarte naraz w pustym gospodarstwie zakładały domyślne
-- kategorie podwójnie: każde widziało jeszcze pusty słownik. Teraz drugi zapis
-- dostaje 23505, a aplikacja pobiera to, co założyło pierwsze.
--
-- NULLS NOT DISTINCT: sama kategoria (podkategoria NULL) też jest jedna.
-- Usuwane są tylko wiersze identyczne co do treści; nic się do nich nie odwołuje
-- po id. Na produkcji 2027-01-02 nie było żadnego.
-- Rollback: supabase/rollbacks/20270104120000_kategorie_unikalne.sql.

-- Jeden blok, żeby blokada trwała od usunięcia do ograniczenia: bez niej między nimi
-- mogłyby powstać nowe powtórzenia. Gdy ktoś właśnie zapisuje, czekamy najwyżej 5 s.
DO $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOCK TABLE budzet.kategorie IN ACCESS EXCLUSIVE MODE;

  DELETE FROM budzet.kategorie k
   USING budzet.kategorie starsza
   WHERE k.household_id = starsza.household_id
     AND k.typ = starsza.typ
     AND k.kategoria = starsza.kategoria
     AND k.podkategoria IS NOT DISTINCT FROM starsza.podkategoria
     AND k.id > starsza.id;

  ALTER TABLE budzet.kategorie
    ADD CONSTRAINT kategorie_bez_powtorzen
    UNIQUE NULLS NOT DISTINCT (household_id, typ, kategoria, podkategoria);
END $$;
