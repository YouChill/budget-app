#!/usr/bin/env bash
# Czy migracje z tego commita wolno wdrożyć (#282): wszystkie muszą być nadal
# w main, w tej samej treści. Inaczej ponownie uruchomiony stary przebieg albo
# szybki revert wdrożyłby migrację, którą z main już usunięto.
#
# Nowszy commit, który migracje tylko dodaje, niczego tu nie wstrzymuje: gdyby
# jego testy były czerwone, ta migracja zostałaby po cichu niewdrożona.
#
# Kod wyjścia: 0 = wdrażaj, 1 = pomiń (lista na wyjściu), 2 = nie udało się sprawdzić.
set -euo pipefail
git fetch -q --depth=1 origin main || exit 2
zmienione="$(git diff --no-renames --name-only --diff-filter=a HEAD FETCH_HEAD -- supabase/migrations)" || exit 2
[ -z "$zmienione" ] && exit 0
echo "$zmienione"
exit 1
