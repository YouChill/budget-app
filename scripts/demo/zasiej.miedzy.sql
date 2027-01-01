-- Użytkownik demo między zasiewami: dopisuje 10 wydatków w zasianym miesiącu, rozlicza dwie operacje z kolejki i dodaje rachunek z numerem jak w skrypcie.
INSERT INTO budzet.transakcje (household_id, data, typ, kwota, kategoria, osoba, komentarz)
SELECT 'a0000000-de00-de00-de00-000000000001', date_trunc('month', now() - interval '5 months')::date, 'Wydatek', 12.5, 'Jedzenie', 'Anna', 'Dopisane' FROM generate_series(1, 10);
UPDATE budzet.transakcje_dowody SET status = 'zatwierdzony', transakcja_id = '12340000-0000-0000-0000-000000000001'
 WHERE id = (SELECT id FROM budzet.transakcje_dowody WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND status = 'nowy' ORDER BY data LIMIT 1);
UPDATE budzet.transakcje_dowody SET status = 'wykluczony'
 WHERE id = (SELECT id FROM budzet.transakcje_dowody WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND status = 'nowy' ORDER BY data LIMIT 1);
-- Własne zobowiązanie z numerem, który skrypt nada następnemu zasiewowi.
UPDATE media.faktury SET zobowiazanie_id = NULL WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND rodzaj = 'gaz';
UPDATE budzet.zobowiazania SET id = gen_random_uuid() WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND kontrahent = 'gazownia demo';
