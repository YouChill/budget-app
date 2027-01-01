-- Po dwóch zasiewach: cudze dane bez zmian, każdy ekran demo ma dane, nic się nie zdublowało.
DO $$
DECLARE v_rozne text;
BEGIN
  ASSERT (SELECT count(*) FROM test_demo.przed WHERE NOT demo) >= 20, 'porównanie musi obejmować wypełnione cudze gospodarstwo';
  SELECT string_agg(COALESCE(a.tabela, b.tabela), ', ') INTO v_rozne
    FROM (SELECT * FROM test_demo.przed WHERE NOT demo) a FULL JOIN (SELECT * FROM test_demo.skroty() WHERE NOT demo) b USING (tabela) WHERE a.skrot IS DISTINCT FROM b.skrot;
  ASSERT v_rozne IS NULL, 'zmienione dane spoza demo: ' || v_rozne;
  ASSERT EXISTS (SELECT 1 FROM budzet.transakcje WHERE id = '12340000-0000-0000-0000-000000000001'), 'własny wpis demo zniknął';
  ASSERT (SELECT count(*) FROM budzet.transakcje WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND kategoria = 'Jedzenie'
            AND date_trunc('month', data) = date_trunc('month', now() - interval '3 months')) = 10, 'miesiąc z własnymi wpisami dostał drugie wydatki';
  ASSERT (SELECT count(*) FROM budzet.transakcje WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND komentarz IN ('Czynsz', 'Pojedynczy')
            AND date_trunc('month', data) = date_trunc('month', now() - interval '6 months')) = 2, 'pojedynczy wpis wyłączył cały miesiąc';
  -- Dopisane między zasiewami (zasiej.miedzy.sql).
  ASSERT (SELECT count(*) FROM budzet.transakcje WHERE household_id = 'a0000000-de00-de00-de00-000000000001' AND komentarz IN ('Czynsz', 'Dopisane')
            AND date_trunc('month', data) = date_trunc('month', now() - interval '5 months')) = 11, 'własne wpisy skasowały resztę miesiąca';
  ASSERT (SELECT array_agg(status ORDER BY status) FROM budzet.transakcje_dowody WHERE household_id = 'a0000000-de00-de00-de00-000000000001') = ARRAY['nowy', 'wykluczony', 'zatwierdzony'], 'rozliczona operacja wróciła do kolejki';
END $$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'de000000-0000-0000-0000-0000000000aa', false) \g /dev/null
DO $$
DECLARE
  dzis date := (now() AT TIME ZONE 'Europe/Warsaw')::date;
  m0   date := date_trunc('month', (now() AT TIME ZONE 'Europe/Warsaw')::date)::date;
  r    record;
BEGIN
  -- Wydatki, kolejka, limity
  ASSERT (SELECT count(DISTINCT date_trunc('month', data)) FROM budzet.transakcje WHERE typ = 'Wydatek' AND data < m0) >= 24, 'wydatki z 24 miesięcy';
  ASSERT (SELECT count(*) FROM budzet.transakcje_dowody WHERE status = 'nowy') = 1, 'kolejka: trzy minus rozliczone';
  ASSERT (SELECT count(*) FROM budzet.budzety WHERE rok = extract(year FROM dzis)) = 1, 'limit na bieżący rok, raz';
  -- Oszczędności
  ASSERT (SELECT count(*) FROM budzet.konta_oszczednosci) = 4 AND (SELECT count(*) FROM budzet.salda_oszczednosci) = 96, 'oszczędności';
  ASSERT (SELECT max(miesiac) FROM budzet.v_oszczednosci_miesieczne) = (m0 - interval '1 month')::date, 'ostatnie saldo';
  -- Paliwo
  ASSERT (SELECT count(*) FROM pojazdy.tankowania) = 72 AND (SELECT count(*) FROM pojazdy.tankowania WHERE transakcja_id IS NULL) = 1, 'tankowania';
  ASSERT (SELECT min(spalanie_l_100km) > 4 AND max(spalanie_l_100km) < 9 AND count(spalanie_l_100km) > 50 FROM pojazdy.v_tankowania), 'spalanie';
  -- Media: zużycie z każdego miesiąca, pełne, zgodne z odczytami i ceną
  FOR r IN SELECT rodzaj, count(*) AS ile, bool_and(pelny) AS pelne, bool_or(szacowany) AS szacowane FROM media.v_zuzycie_miesieczne WHERE miesiac < m0 GROUP BY rodzaj LOOP
    ASSERT r.ile = 24 AND r.pelne, format('%s: %s miesięcy, pełne %s', r.rodzaj, r.ile, r.pelne);
    ASSERT r.rodzaj = 'scieki' OR NOT r.szacowane, r.rodzaj || ': odczyty przeczą fakturom';
  END LOOP;
  ASSERT (SELECT count(*) = 36 AND bool_and(cena_m3 > 0) AND bool_and(NOT nachodzi_rozliczenie) FROM media.v_faktury), 'faktury';
  ASSERT (SELECT bool_and(czeka_na_bank = (termin >= dzis)) FROM media.v_faktury), 'czeka na bank tylko przed terminem';
  ASSERT (SELECT min(zuzycie_kwh) FROM media.v_zuzycie_miesieczne WHERE rodzaj = 'gaz') > 0, 'kWh gazu';
  -- Prąd
  ASSERT (SELECT count(*) FROM energia.v_miesieczne WHERE miesiac < m0 AND pobor_bil_kwh IS NOT NULL) >= 36, 'miesiące prądu';
  ASSERT (SELECT bool_and(kompletnosc_bil_proc >= 99) FROM energia.v_miesieczne WHERE miesiac < m0), 'komplet odczytów';
  ASSERT (SELECT max(od) FROM energia.licznik_godzinowy) < dzis::timestamp AT TIME ZONE 'Europe/Warsaw', 'nic z przyszłości';
  ASSERT (SELECT sum(oddanie_bil_kwh) > 1000 AND sum(pobor_bil_kwh) > 3000 FROM energia.licznik_godzinowy), 'bilans';
  ASSERT (SELECT zaoszczedzone > 0 AND data_zwrotu IS NOT NULL FROM energia.model_zwrotu_podsumowanie()), 'zwrot z inwestycji';
  ASSERT (SELECT count(*) FROM energia.v_zmiany_efekt) = 3 AND (SELECT count(*) FROM energia.faktury) >= 5, 'dziennik i faktury';
END $$;
RESET ROLE;
\echo 'OK: dane demo'
