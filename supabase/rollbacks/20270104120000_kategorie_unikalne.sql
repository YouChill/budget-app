-- Cofa 20270104120000_kategorie_unikalne.sql (#262). Usuniętych powtórzeń nie przywraca.
ALTER TABLE budzet.kategorie DROP CONSTRAINT IF EXISTS kategorie_bez_powtorzen;
