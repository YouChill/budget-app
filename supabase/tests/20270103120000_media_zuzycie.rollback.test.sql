\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT to_regclass('media.v_faktury') IS NULL AND to_regclass('media.v_zuzycie_miesieczne') IS NULL, 'widoki usunięte';
  ASSERT (SELECT count(*) > 0 FROM media.faktury) AND to_regclass('media.v_koszty_miesieczne') IS NOT NULL, 'dane i koszty zostają';
END $$;
\echo 'OK: rollback zużycia mediów'
