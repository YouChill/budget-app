#!/usr/bin/env bash
# Testy migracji SQL na lokalnym PostgreSQL 15+ (bez Supabase).
#
#   PGHOST=/sciezka/do/socketu PGPORT=5432 PGUSER=postgres bash migration/tests/run_sql_tests.sh
#
# Tworzy i kasuje bazę tymczasową budget_test_014 (migracje 014+). Nie dotyka danych produkcyjnych.
#
# Kolejność:
#   1. historyczne migracje z migration/ (014–016) z testami i rollbackami,
#   2. nowe migracje z supabase/migrations/ (bez nagłówka BASELINE — te już są
#      w bazie przez krok 1), każda z opcjonalnym:
#        supabase/tests/<nazwa>.przed.sql    — przygotowanie przed pierwszym wdrożeniem,
#        supabase/tests/<nazwa>.test.sql     — asercje po migracji,
#        supabase/rollbacks/<nazwa>.sql      — sprawdzane: rollback → ponowne wdrożenie.
#        supabase/tests/<nazwa>.rollback.test.sql — asercje po rollbacku (przed ponownym wdrożeniem).
#      Po każdej migracji dostęp zalogowanych i RLS sprawdza dostep.sql (#282): Supabase
#      nie nadaje uprawnień sam, a bez nich Data API zwraca „permission denied”. Tam też
#      komentarze dla celowych wyjątków: BEZ_DATA_API, TYLKO_ODCZYT, BEZ_RLS, OMIJA_RLS.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
DB=budget_test_014
psql -q -v ON_ERROR_STOP=1 -d postgres -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB"
trap 'psql -q -d postgres -c "DROP DATABASE IF EXISTS $DB"' EXIT
run() { PGOPTIONS='-c client_min_messages=warning' psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$1"; }
sql() { psql -qAt -v ON_ERROR_STOP=1 -d "$DB" -c "$1"; }
run supabase_stub.sql
run 014_seed.sql
run ../014_dowody_i_zobowiazania.sql
run ../014_dowody_i_zobowiazania.sql   # idempotencja
run 014_dowody.test.sql
run ../rollback_014.sql
run ../014_dowody_i_zobowiazania.sql   # rollback → ponowne wdrożenie
run ../015_profiles_household_lock.sql
run ../015_profiles_household_lock.sql  # idempotencja
run 015_profiles.test.sql
run ../rollback_015.sql
run ../015_profiles_household_lock.sql  # rollback → ponowne wdrożenie
run 016_revoke.test.sql

# Atrapa (jak dawny Supabase) nadaje authenticated dostęp do każdej nowej tabeli —
# od 2026-10-30 Supabase tego nie robi, więc nowe migracje sprawdzamy bez tego.
psql -q -v ON_ERROR_STOP=1 -d "$DB" -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated"

run dostep.sql
run dostep.test.sql

# Do tej migracji włącznie (#164) public miało widoki zgodności modułu wydatków.
MODULY_W_PUBLIC_DO=20261230120000
shopt -s nullglob
for f in "$ROOT"/supabase/migrations/*.sql; do
  grep -q '^-- BASELINE:' "$f" && continue
  name="$(basename "$f" .sql)"
  # supabase db push wykonuje plik we własnej transakcji — jawne BEGIN/COMMIT
  # zamknęłoby ją w połowie i rozjechało historię migracji z bazą.
  if grep -qiE '^[[:space:]]*(BEGIN|COMMIT|ROLLBACK)[[:space:]]*;' "$f"; then
    echo "BŁĄD: $name zawiera BEGIN/COMMIT — usuń, CLI sam otwiera transakcję" >&2
    exit 1
  fi
  echo "→ $name"
  [ -f "$ROOT/supabase/tests/$name.przed.sql" ] && run "$ROOT/supabase/tests/$name.przed.sql"
  sql "SELECT test_dostep.migawka()" >/dev/null
  run "$f"
  wPublic=f; [[ "${name%%_*}" > "$MODULY_W_PUBLIC_DO" ]] || wPublic=t
  # Treść przez \set, nie przez argument: ten ma limit 128 kB.
  problemy="$(PLIK="$f" psql -qAt -v ON_ERROR_STOP=1 -d "$DB" <<<"\\set tresc \`cat \"\$PLIK\"\`
SELECT problem FROM test_dostep.problemy(:'tresc', '$wPublic')")"
  if [ -n "$problemy" ]; then
    echo "BŁĄD: $name" >&2
    sed 's/^/  /' <<<"$problemy" >&2
    exit 1
  fi
  [ -f "$ROOT/supabase/tests/$name.test.sql" ] && run "$ROOT/supabase/tests/$name.test.sql"
  if [ -f "$ROOT/supabase/rollbacks/$name.sql" ]; then
    run "$ROOT/supabase/rollbacks/$name.sql"
    [ -f "$ROOT/supabase/tests/$name.rollback.test.sql" ] && run "$ROOT/supabase/tests/$name.rollback.test.sql"
    run "$f"
  fi
done

echo "→ dane demo (scripts/demo)"
DEMO="$ROOT/scripts/demo"
# Zasiew musi odmówić z właściwego powodu, a nie przewrócić się na czymś innym.
odmowa() {
  if wynik="$(run "$DEMO/zasiej.sql" 2>&1)" || ! grep -q "$1" <<<"$wynik"; then
    echo "BŁĄD: zasiew nie odmówił ($1): $wynik" >&2; exit 1
  fi
}
odmowa 'nic nie zapisano'                    # nie ma gospodarstwa demo
run "$DEMO/zasiej.przed.sql"
sql "CREATE TABLE test_demo.start AS SELECT * FROM test_demo.skroty() WHERE demo"
# Cudze gospodarstwo ma dane we wszystkich modułach.
run <(sed -e 's/a0000000-de00-de00-de00-000000000001/dddddddd-dddd-dddd-dddd-dddddddddddd/' -e 's/Rodzina Demo/Cudze/' -e 's/de000000/de000001/g' -e '/^DELETE FROM energia.odczyty_miesieczne/d' "$DEMO/zasiej.sql")
if [ -n "$(sql "SELECT tabela FROM (TABLE test_demo.start EXCEPT SELECT * FROM test_demo.skroty() WHERE demo) x
           UNION SELECT tabela FROM (SELECT * FROM test_demo.skroty() WHERE demo EXCEPT TABLE test_demo.start) y")" ]; then
  echo "BŁĄD: zasiew jednego gospodarstwa zmienił drugie" >&2; exit 1
fi
sql "UPDATE public.households SET name = 'Inna' WHERE name = 'Rodzina Demo'"
odmowa 'nic nie zapisano'                    # dobre id, zła nazwa
sql "UPDATE public.households SET name = 'Rodzina Demo' WHERE name = 'Inna'; UPDATE budzet.osoby SET nazwa = 'Ktoś' WHERE nazwa = 'Marek' AND household_id = 'a0000000-de00-de00-de00-000000000001'"
odmowa 'nie ma osób'
sql "UPDATE budzet.osoby SET nazwa = 'Marek' WHERE nazwa = 'Ktoś'; CREATE TABLE test_demo.przed AS SELECT * FROM test_demo.skroty()"
run "$DEMO/zasiej.sql"
run "$DEMO/zasiej.miedzy.sql"
# Ponowny zasiew nic nie dubluje, także dwa razy w jednym połączeniu.
PGOPTIONS='-c client_min_messages=warning' psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$DEMO/zasiej.sql" -f "$DEMO/zasiej.sql"
run "$DEMO/zasiej.test.sql"

echo "OK: migracja, idempotencja i rollback"
