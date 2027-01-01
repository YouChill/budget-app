-- Przed migracją #300: gospodarstwo A ma słownik z samym „Gazem”, więc ma dostać „Wodę” i „Ścieki”.
\set ON_ERROR_STOP on
DELETE FROM budzet.kategorie WHERE kategoria = 'Mieszkanie' AND podkategoria IN ('Gaz', 'Woda', 'Ścieki');
INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria)
VALUES ('11111111-1111-1111-1111-111111111111', 'Wydatek', 'Mieszkanie', 'Gaz');
