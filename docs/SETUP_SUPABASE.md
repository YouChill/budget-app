# 🔧 Konfiguracja Supabase

Przewodnik konfiguracji bazy danych Supabase dla aplikacji Budżet Domowy.

## 📋 Wymagania

- Konto Supabase (rejestracja na [supabase.com](https://supabase.com))
- Node.js 18+ (już zainstalowany)

## 🚀 Kroki instalacji

### 1. Utwórz projekt Supabase

1. Przejdź na [app.supabase.com](https://app.supabase.com)
2. Kliknij **New Project** (lub **Create a new project**)
3. Wybierz organizację (lub utwórz nową)
4. Podaj nazwę projektu, np. `budzet-domowy`
5. Ustaw hasło dla roli `postgres` (zapamiętaj je!)
6. Wybierz region (np. `Europe - Ireland` dla niskiej latencji w Polsce)
7. Kliknij **Create new project** i czekaj (~2 minuty na inicjalizację)

### 2. Skopiuj URL i klucz do `.env`

Po inicjalizacji projektu:

1. Przejdź do **Project Settings** → **API**
2. Skopiuj:
   - **Project URL** → wklej do `.env` jako `VITE_SUPABASE_URL`
   - **anon public key** (w sekcji **Project API keys**) → wklej do `.env` jako `VITE_SUPABASE_ANON_KEY`

```env
VITE_SUPABASE_URL=https://xxxxxxxxxxxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
```

### 3. Wykonaj migracje bazy danych

Aplicacja zawiera migracje SQL w folderze `migration/`. Wykonaj je w następującej kolejności:

#### Opcja A: SQL Editor w Supabase Dashboard (najprościej)

1. Otwórz **SQL Editor** w panelu Supabase
2. Kliknij **New Query**
3. Skopiuj zawartość pliku `migration/001_create_budzety.sql`
4. Wklej do edytora i kliknij **Run** (Ctrl+Enter)
5. Powtórz dla `002_rls_policies_phase2.sql` i `003_authentication_phase3.sql`

#### Opcja B: Wiersz poleceń (za pomocą `psql`)

```bash
# Zainstaluj psql (PostgreSQL CLI) jeśli nie masz
# macOS: brew install postgresql
# Ubuntu: sudo apt-get install postgresql-client
# Windows: https://www.postgresql.org/download/windows/

# Połącz z bazą (URL znajdziesz w Project Settings → Database)
psql -U postgres -h xxxxxxxxxxxxx.supabase.co -d postgres

# Wpisz hasło (które ustawiłeś przy tworzeniu projektu)

# Następnie w psql:
\i migration/001_create_budzety.sql
\i migration/002_rls_policies_phase2.sql
\i migration/003_authentication_phase3.sql

# Wyjdź
\q
```

### 4. Sprawdź tabele

Przejdź do **Table Editor** w Supabase (schemat wybierasz z listy nad tabelami).
Po wykonaniu wszystkich migracji, razem z `supabase/migrations/` (README →
„Nowa migracja”), powinieneś zobaczyć:

- schemat `public` (część wspólna): `public.profiles`, `public.households`
- schemat `budzet` (moduł wydatków): `budzet.kategorie`, `budzet.osoby`,
  `budzet.transakcje`, `budzet.transakcje_dowody`, `budzet.budzety`,
  `budzet.zobowiazania`, `budzet.kontrahenci_aliasy`,
  `budzet.reguly_rozpoznawania`, `budzet.category_rules`

Migracje z `migration/` tworzą tabele w `public`; do `budzet` przenosi je
`supabase/migrations/20261209120000_schemat_budzet.sql`, a stare nazwy w `public`
usuwa `20261230120000_schemat_budzet_contract.sql`. Aplikacja łączy się
ze schematem `budzet`, więc musi on być na liście **Project Settings → Data API →
Exposed schemas** — inaczej zapytania kończą się błędem `PGRST106`
(README → „Schematy budzet i energia”).

### 5. Gospodarstwo (household) — tworzone automatycznie

Gospodarstwo (household) to grupa osób współdzielących budżet. **Nie trzeba go
tworzyć ręcznie** — trigger `handle_new_user` (migracje 006/007) tworzy nowe
gospodarstwo przy pierwszej rejestracji i przypisuje je do profilu użytkownika.

Aby dołączyć drugą osobę do istniejącego gospodarstwa, ustaw jej
`profiles.household_id` na to samo UUID (Table Editor → **profiles**).

### 6. Skonfiguruj RLS (Row Level Security) — Supabase Auth

Migracja `003_authentication_phase3.sql` powinna już ustawić RLS policies. Jeśli chcesz zweryfikować:

1. Przejdź do **Authentication** → **Policies** (dla każdej tabeli)
2. Powinieneś zobaczyć polityki:
   - `SELECT`: użytkownik może czytać transakcje ze swojego gospodarstwa
   - `INSERT`: użytkownik może dodawać transakcje do swojego gospodarstwa
   - `UPDATE`/`DELETE`: użytkownik może edytować/usuwać własne transakcje

### 7. Przetestuj połączenie

Uruchom aplikację:

```bash
npm run dev
```

Przejdź do `http://localhost:5173` i zaloguj się kontem Google.

Aplikacja powinna:
1. Pobrać dane z Supabase
2. Pokazać puste listy kategorii/osób/transakcji (je jeśli to pierwszy start)
3. Pozwolić na dodanie transakcji

---

## 🔑 Zmienne środowiskowe

Po konfiguracji `.env` powinien wyglądać tak:

```env
# Supabase
VITE_SUPABASE_URL=https://xxxxxxxxxxxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
```

Logowanie działa przez Supabase Auth (email + hasło) — nie wymaga dodatkowych zmiennych w `.env`. Konfiguracja providera odbywa się w Supabase Dashboard (patrz `docs/SETUP_AUTH_PHASE3.md`).

---

## 🛡️ Bezpieczeństwo

### Public/Anon Key

Używamy **anon key** (public key) — to jest BEZPIECZNE, ponieważ:
- Supabase RLS (Row Level Security) chroni dane — użytkownik może czytać tylko swoje gospodar stwo
- JWT token zawiera `user_id`, który jest weryfikowany po stronie serwera
- Baza danych sama weryfikuje uprawnienia (SQL policy)

### Service Role Key

**Nigdy** nie wklejaj **service_role_key** do `.env.example` czy frontendu! Jest używany tylko do zadań admin (inicjalizacja, migracje).

### HTTPS Only

Zawsze używaj HTTPS w produkcji (Vercel/Netlify automatycznie)

---

## 🚢 Deployment

### Vercel / Netlify

1. Dodaj zmienne środowiskowe w ustawieniach projektu:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`

2. W Supabase **Project Settings** → **API** → **Authorization** dodaj domenę hostingu do **Allowed origins**:
   ```
   https://moja-domena.vercel.app
   https://moja-domena.netlify.app
   ```

---

## 🔧 Troubleshooting

### "Brak połączenia z Supabase"

- Sprawdź czy `VITE_SUPABASE_URL` i `VITE_SUPABASE_ANON_KEY` są poprawnie wklejone do `.env`
- Przeładuj stronę (Ctrl+R)
- Sprawdź konsolę przeglądarki (F12 → Console) czy są błędy CORS

### "Unauthorized" (401)

- Upewnij się że jesteś zalogowany (przycisk Login)
- Sprawdź czy Email provider jest włączony w Supabase (Authentication → Providers → Email)
- Sprawdź czy Supabase RLS policies pozwalają na akcję

### Migracje nie uruchomiły się

- Sprawdź czy wszytkie pliki SQL są w folderze `migration/`
- Uruchom je ręcznie przez SQL Editor
- Sprawdź czy nie ma błędów w SQL (sprawdź w konsoli)

---

## 📚 Zasoby

- [Dokumentacja Supabase](https://supabase.com/docs)
- [PostgreSQL dokumentacja](https://www.postgresql.org/docs/)
- [Supabase RLS Guide](https://supabase.com/docs/guides/auth/row-level-security)
- [Supabase Realtime](https://supabase.com/docs/guides/realtime)
