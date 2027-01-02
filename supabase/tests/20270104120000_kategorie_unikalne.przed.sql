-- Powtórzenia sprzed migracji: z podkategorią i bez.
INSERT INTO public.households (id, name) VALUES ('26200000-0000-0000-0000-000000000001', 'Podwójne');
INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria)
SELECT '26200000-0000-0000-0000-000000000001', typ, kategoria, podkategoria
  FROM (VALUES ('Wydatek', 'Auto', 'Paliwo'), ('Wydatek', 'Auto', 'Serwis'), ('Wydatek', 'Auto', NULL),
               ('Przychód', 'Auto', NULL)) v(typ, kategoria, podkategoria), generate_series(1, 3);
-- Podobne, ale nie powtórzenia: ta sama nazwa w innej kategorii i w innym gospodarstwie.
INSERT INTO public.households (id, name) VALUES ('26200000-0000-0000-0000-000000000002', 'Obok');
INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria) VALUES
  ('26200000-0000-0000-0000-000000000001', 'Wydatek', 'Inna', 'Paliwo'),
  ('26200000-0000-0000-0000-000000000002', 'Wydatek', 'Auto', 'Paliwo'),
  ('26200000-0000-0000-0000-000000000002', 'Wydatek', 'Auto', NULL);
