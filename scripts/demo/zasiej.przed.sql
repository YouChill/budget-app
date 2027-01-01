-- Gospodarstwo demo jak na produkcji i cudze z tymi samymi modułami: zasiew nie może go ruszyć.
INSERT INTO auth.users (id, email) VALUES ('de000000-0000-0000-0000-0000000000aa', 'demo@test') ON CONFLICT DO NOTHING;
DO $$ BEGIN
  DELETE FROM public.profiles WHERE id = 'de000000-0000-0000-0000-0000000000aa';
  INSERT INTO public.households (id, name) VALUES ('a0000000-de00-de00-de00-000000000001', 'Rodzina Demo');
  INSERT INTO public.profiles (id, household_id, display_name) VALUES ('de000000-0000-0000-0000-0000000000aa', 'a0000000-de00-de00-de00-000000000001', 'Demo');
END $$;
INSERT INTO budzet.osoby (household_id, nazwa) VALUES ('a0000000-de00-de00-de00-000000000001', 'Anna'), ('a0000000-de00-de00-de00-000000000001', 'Marek');
INSERT INTO budzet.budzety (household_id, kategoria, limit_kwota, rok, zakres) VALUES ('a0000000-de00-de00-de00-000000000001', 'Jedzenie', 1200, 2020, 'monthly');
-- Własny wpis demo sprzed zasiewu.
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, osoba)
VALUES ('12340000-0000-0000-0000-000000000001', 'a0000000-de00-de00-de00-000000000001', date_trunc('month', now() - interval '3 months')::date, 'Wydatek', 11, 'Jedzenie', 'Anna');

INSERT INTO public.households (id, name) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Cudze');
INSERT INTO media.odczyty (household_id, licznik, data, stan_m3) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'gaz', '2026-01-01', 1);
INSERT INTO pojazdy.auta (household_id, nazwa) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Cudze');
INSERT INTO budzet.konta_oszczednosci (household_id, nazwa) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Cudze');
INSERT INTO energia.pogoda_dzienna (household_id, data) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', '2026-01-01');
INSERT INTO budzet.transakcje (id, household_id, data, typ, kwota, kategoria, osoba) VALUES ('de000000-1111-1111-1111-111111111111', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '2026-01-01', 'Wydatek', 1, 'X', 'X');
