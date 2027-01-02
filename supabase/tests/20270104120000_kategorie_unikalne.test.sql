\set ON_ERROR_STOP on
DO $$
DECLARE
  v_dom constant uuid := '26200000-0000-0000-0000-000000000001';
BEGIN
  ASSERT (SELECT array_agg(concat_ws('/', typ, kategoria, podkategoria) ORDER BY typ, podkategoria)
            FROM budzet.kategorie WHERE household_id = v_dom)
         = ARRAY['Przychód/Auto', 'Wydatek/Auto/Paliwo', 'Wydatek/Auto/Serwis', 'Wydatek/Auto'],
    'z każdego powtórzenia zostaje jeden wiersz, różne zostają';

  BEGIN
    INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria) VALUES
      (v_dom, 'Wydatek', 'Nowa', NULL), (v_dom, 'Wydatek', 'Auto', NULL);
    RAISE EXCEPTION 'przyjęto powtórzoną kategorię bez podkategorii';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  ASSERT NOT EXISTS (SELECT 1 FROM budzet.kategorie WHERE household_id = v_dom AND kategoria = 'Nowa'),
    'odrzucony zapis nie zostawia części wierszy';

  -- Inne gospodarstwo ma własny słownik.
  INSERT INTO public.households (id, name) VALUES ('26200000-0000-0000-0000-000000000002', 'Obok');
  INSERT INTO budzet.kategorie (household_id, typ, kategoria, podkategoria)
  VALUES ('26200000-0000-0000-0000-000000000002', 'Wydatek', 'Auto', 'Paliwo');
END $$;
DELETE FROM budzet.kategorie WHERE household_id::text LIKE '26200000-%';
DELETE FROM public.households WHERE id::text LIKE '26200000-%';
