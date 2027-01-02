# Budżet Domowy

Aplikacja do śledzenia domowych wydatków i przychodów. Stworzona z myślą o wspólnym zarządzaniu finansami przez pary/rodziny.

![React](https://img.shields.io/badge/React-19-blue)
![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-4-38B2AC)
![Supabase](https://img.shields.io/badge/Backend-Supabase-3ECF8E)
![OpenAI](https://img.shields.io/badge/AI-OpenAI-412991)

## Funkcjonalności

- **Pulpit** — strona startowa z jednym kafelkiem na obszar: wydatki bieżącego miesiąca z budżetem, operacje do rozliczenia, prąd, gaz, woda i ścieki, paliwo, oszczędności (kwoty zasłonięte do dotknięcia)
- **Paliwo** — koszt paliwa z wydatków oraz wpisywane tankowania: spalanie od pełna do pełna, koszt kilometra, ostrzeżenia o nietypowym przebiegu, cenie i spalaniu; łączenie tankowań z wydatkami z wyciągu (`src/components/paliwo/laczenie.js`), zawsze po potwierdzeniu; formularz działa tylko z siecią
- **Gaz** — zużycie z faktur i odczytów licznika, koszt z wydatków, cena 1 kWh z rozliczeń, porównanie z poprzednim rokiem; faktura z kwotą zapisuje od razu wydatek albo łączy się z istniejącym, który już za nią jest; formularze działają tylko z siecią
- **Woda i ścieki** — jak gaz, ale dwa osobne rachunki i jeden wodomierz: zużycie wody i ilość ścieków, cena 1 m³ każdego i razem, koszt łączny; miesiąc z samą wodą albo samymi ściekami jest oznaczony
- **Oszczędności** — konta, lokaty i inwestycje z saldem wpisywanym raz w miesiącu: stan łączny, przyrost, część emerytalna (IKE, IKZE, PPE, PPK), historia
- **Miesiąc** — podsumowanie miesiąca (przychody, wydatki, bilans)
- **Dodawanie i edycja transakcji** — z kategorią, podkategorią, osobą i komentarzem; edycja zapisuje tylko pola zmienione od otwarcia formularza (typ, kategoria i podkategoria idą razem), więc zmiany różnych pól z dwóch urządzeń zostają obie, także z kolejki offline (`src/lib/zmianyTransakcji.js`)
- **Nawigacja** — lewy pasek z modułami (zwijany do ikon; każdy moduł zwija się też osobno po kliknięciu nagłówka), na telefonie dolny pasek z „Więcej”; każdy widok i okres ma swój adres
- **Nawigacja miesięczna** — przeglądanie różnych miesięcy
- **Usuwanie transakcji** — swipe na mobile lub przycisk
- **Wieloosobowe** — oznaczanie kto wprowadził transakcję
- **Autoryzacja email + hasło** — natywny Supabase Auth (rejestracja, logowanie, reset hasła) z weryfikacją sesji JWT
- **Synchronizacja** — dane w Supabase (PostgreSQL), dostępne z każdego urządzenia
- **Real-time sync** — automatyczna aktualizacja danych między urządzeniami w czasie rzeczywistym
- **Wykresy** — wykresy kołowe i słupkowe wydatków wg kategorii (Recharts)
- **Import CSV z AI** — wyciąg trafia do kolejki „Do rozliczenia”, a kategorie (reguły, słownik, AI na pgvector, parowanie z fakturami) przypisujesz później, z dowolnego urządzenia
- **Budżety** — ustawianie miesięcznych limitów wydatków wg kategorii (z powtarzalnością roczną/miesięczną), dla wszystkich i osobno dla osób; limit osoby liczy tylko jej wydatki
- **Podsumowanie roczne** — KPI roczne, wykresy miesięczne przychody vs wydatki, nadwyżka skumulowana, porównanie rok do roku, podział wydatków na osoby
- **Offline mode** — kolejka operacji offline z automatyczną synchronizacją po powrocie do sieci; pasek i lista niewysłanych zmian z powodem, ponowieniem i usuwaniem (aplikacja sama nie usuwa żadnej; wyjątek: edycja transakcji, której już nie ma, znika razem z czekającym za nią udanym usunięciem); po starcie bez sieci formularz używa kategorii i osób zapamiętanych na urządzeniu. Bez sieci aplikacja otwiera się jako ostatnio zalogowana osoba także po wygaśnięciu tokenu, bez limitu dni, dopóki ta osoba się nie wyloguje; niczego wtedy nie wysyła, a po powrocie sieci najpierw odświeża token (`src/lib/odswiezanieTokenu.js`). Zapis, który czekał na token i go nie dostał (awaria albo odrzucona sesja), trafia do niewysłanych zmian osoby, która go kliknęła
- **REST API** — pełny CRUD (`/api/v1`) dla transakcji, kategorii, osób i budżetów z autoryzacją JWT i izolacją gospodarstw ([dokumentacja](./docs/API.md))

## Stack technologiczny

- **Frontend:** React 19 + Vite 6
- **Routing:** React Router 8 (history)
- **Stylowanie:** Tailwind CSS 4
- **Wykresy:** Recharts
- **Import CSV:** PapaParse
- **Obsługa gestów:** react-swipeable
- **Autoryzacja:** Supabase Auth (email + hasło)
- **Backend:** Supabase (PostgreSQL + PostgREST API)
- **AI / embeddingi:** OpenAI `text-embedding-3-small` + Supabase pgvector
- **Real-time:** Supabase Realtime (WebSocket)
- **Hosting:** Netlify / Vercel (opcjonalnie)

## Wymagania

- Node.js 22.22+ (`.nvmrc`)
- Konto Supabase (baza danych PostgreSQL + Auth)
- Klucz OpenAI API *(opcjonalnie — do kategoryzacji AI, ustawiany po stronie serwera)*

## Instalacja

### 1. Sklonuj repozytorium

```bash
git clone https://github.com/YouChill/budget-app.git
cd budget-app
```

### 2. Zainstaluj zależności

```bash
npm install
```

### 3. Skonfiguruj zmienne środowiskowe

```bash
cp .env.example .env
```

Uzupełnij plik `.env`:

```env
VITE_SUPABASE_URL=https://twoj-projekt.supabase.co
VITE_SUPABASE_ANON_KEY=twoj-anon-key

# Opcjonalnie — kategoryzacja AI podczas importu CSV.
# Klucz OpenAI pozostaje WYŁĄCZNIE po stronie serwera (bez prefiksu VITE_):
OPENAI_API_KEY=sk-...
# Flaga widoczna w przeglądarce — włącz gdy OPENAI_API_KEY jest ustawiony:
VITE_AI_ENABLED=true
```

Szczegółowa instrukcja Supabase: [docs/SETUP_SUPABASE.md](./docs/SETUP_SUPABASE.md)

### 4. Uruchom migracje bazy danych

> **Od 2026-10-11 nowe migracje idą przez Supabase CLI i CI** — patrz
> [Migracje bazy](#migracje-bazy-supabase-cli). Poniższa lista to historia
> (001–016), potrzebna tylko przy stawianiu nowej bazy od zera.

W panelu Supabase → SQL Editor uruchom kolejno:

```
migration/001_create_budzety.sql
migration/002_rls_policies_phase2.sql
migration/003_authentication_phase3.sql
migration/004_category_embeddings.sql   ← pgvector + AI kategoryzacja
migration/005_email_password_auth.sql   ← Supabase Auth email+hasło
migration/006_fix_profiles_schema.sql   ← naprawa schematu profiles + trigger
migration/007_auto_create_household.sql ← auto-tworzenie household dla nowych userów
migration/008_fix_category_rules_rls.sql ← fix RLS: usunięcie permisywnej polityki (bezpieczeństwo)
migration/009_fix_match_rules_security.sql ← fix bezpieczeństwa funkcji dopasowującej reguły
migration/010_kategorie_rozszerzenie.sql ← rozszerzenie słownika kategorii
migration/011_kategoria_delegacje.sql   ← kategorie: delegacje + ubezpieczenie
migration/012_kategorie_zwierzeta_licencje.sql ← kategorie: zwierzęta + licencje
migration/013_budzety_unique_nulls_not_distinct.sql ← fix duplikatów budżetów (NULL-e w osoba/miesiac)
migration/014_dowody_i_zobowiazania.sql ← odciski importu, zobowiązania, aliasy kontrahentów
migration/015_profiles_household_lock.sql ← bezpieczeństwo: blokada zmiany household_id przez użytkownika
migration/016_revoke_public_execute.sql ← bezpieczeństwo: funkcje SECURITY DEFINER niedostępne dla anon
```

> Przed uruchomieniem migracji 004 włącz rozszerzenie **pgvector** w Supabase Dashboard → Database → Extensions.

> Migracja 013 wymaga **PostgreSQL 15+** (`UNIQUE NULLS NOT DISTINCT`) — sprawdź `show server_version;`.
> Kasuje też duplikaty budżetów, więc uruchom najpierw `migration/013_sprawdz_duplikaty.sql`
> (samo `SELECT`) i zapisz wynik poza repozytorium. Cofnięcie: `migration/rollback_013.sql`.

### 5. Skonfiguruj autoryzację (Supabase Auth — email + hasło)

W Supabase Dashboard:
- **Authentication → Providers → Email**: *Enable email signup: ON*, *Confirm email: ON*.
- **Authentication → Providers → Google**: *OFF* (nie używamy).

Szczegółowa instrukcja: [docs/SETUP_AUTH_PHASE3.md](./docs/SETUP_AUTH_PHASE3.md)

### 6. Uruchom lokalnie

```bash
npm run dev
```

Aplikacja dostępna pod adresem: `http://localhost:5173`

## Import CSV

### Obsługiwane formaty

| Format | Detekcja |
|--------|----------|
| **PKO BP** | Automatyczna — kolumny `Data operacji`, `Kwota`, `Opis transakcji` |
| **CSV z nagłówkami** | Automatyczna — dowolne banki z nagłówkami kolumn |
| **CSV bez nagłówków** | Ręczne mapowanie kolumn |

### Jak działa import

1. **Prześlij plik** — przeciągnij plik CSV na strefę drop lub kliknij „Wybierz plik z dysku"
2. **Zmapuj kolumny i wybierz osobę** — daty, kwoty i opisu (PKO BP, Millennium, Revolut: automatycznie)
3. **Zapisz do kolejki** — operacje trafiają do kolejki „Do rozliczenia”, bez kategoryzacji
4. **Rozlicz** — kategorie przypisujesz później, w widoku „Do rozliczenia” (partiami, z dowolnego urządzenia)

Szczegóły: [docs/CSV_IMPORT.md](./docs/CSV_IMPORT.md).

### Kategoryzacja — trzy warstwy

```
Opis transakcji
    │
    ▼
1. Reguły użytkownika (słowa kluczowe, najwyższy priorytet)
    │
    ▼
2. Wbudowane słowa kluczowe (~70 reguł: Biedronka, Orlen, Netflix…)
    │
    ▼
3. AI (pgvector similarity search w bazie historycznych kategoryzacji)
    │
    ▼
Kategoria / Podkategoria
```

### Kategoryzacja AI (pgvector + OpenAI)

Gdy ustawiony jest klucz `VITE_OPENAI_API_KEY`:

- Po przejściu do kroku podglądu aplikacja generuje embeddingi dla wszystkich nieprzypisanych transakcji (batch API call) i wyszukuje podobne opisy w bazie wektorowej `category_rules`
- Reguły są zapisywane do bazy przy każdym ręcznym dodaniu reguły oraz po udanym imporcie
- Baza wiedzy rośnie z każdym importem — kolejne importy kategoryzują się coraz trafniej
- Próg podobieństwa: **0.78** (cosine similarity)
- Model embeddingów: `text-embedding-3-small` (1536 wymiarów)

Bez klucza OpenAI import działa normalnie — aktywne są warstwy 1 i 2.

### Reguły rozpoznawania

Panel „Reguły rozpoznawania" pozwala:
- Dodać regułę słowem kluczowym (min. 3 znaki) → natychmiast przypisuje pasujące nieprzypisane transakcje
- Przeglądać i usuwać zapisane reguły
- Przy włączonym AI — reguła jest jednocześnie zapisywana jako embedding w Supabase

Reguły leżą w tabeli `reguly_rozpoznawania` (migracja `20261025100100`) — są
wspólne dla domowników i urządzeń. Reguły zapisane wcześniej w `localStorage`
aplikacja jednorazowo proponuje przenieść do bazy.

## Struktura projektu

```
budget-app/
├── src/
│   ├── App.jsx                  # Bramka logowania
│   ├── Aplikacja.jsx            # Złożenie widoków, okres z adresu, strażnik kolejki
│   ├── nawigacja/               # Paski, konfiguracja pozycji, trasy, router
│   ├── main.jsx                 # Punkt wejścia
│   ├── components/
│   │   ├── LoginPage.jsx        # Strona logowania (email + hasło, reset hasła)
│   │   ├── TransactionForm.jsx  # Formularz transakcji
│   │   ├── TransactionItem.jsx  # Pojedyncza transakcja (swipe)
│   │   ├── YearlySummary.jsx    # Podsumowanie roczne z wykresami
│   │   ├── CSVImport.jsx        # Import CSV (drag-and-drop + AI)
│   │   ├── csvImport/           # Kroki importu CSV (plik → kolumny → kolejka)
│   │   ├── pulpit/              # Strona startowa: kafelki obszarów
│   │   ├── kolejka/             # Widok „Do rozliczenia” (kolejka importu)
│   │   ├── settings/            # Panel ustawień (kategorie, osoby)
│   │   ├── AppHeader.jsx        # Nagłówek widoku i nawigacja okresu
│   │   ├── TransactionList.jsx  # Lista transakcji z wyszukiwaniem
│   │   ├── CategoryCharts.jsx   # Wykresy kategorii (Recharts)
│   │   ├── Budgets.jsx          # Zarządzanie budżetami
│   │   ├── NiewyslaneZmiany.jsx # Lista niewysłanych zmian
│   │   └── OfflineBanner.jsx    # Pasek: brak sieci, niewysłane zmiany
│   ├── contexts/
│   │   └── AuthContext.jsx      # Kontekst autoryzacji (JWT)
│   ├── hooks/
│   │   ├── useMonthlyData.js    # Dane miesiąca (transakcje, kategorie, osoby)
│   │   ├── useDaneOkresu.js     # Pobieranie danych okresu odporne na kolejność odpowiedzi
│   │   ├── useTransactionActions.js # Dodawanie/edycja/usuwanie + kolejka offline
│   │   ├── useTransactionFilters.js # Wyszukiwanie, filtr kategorii, grupy dni
│   │   ├── useRealtimeSync.js   # Kanał realtime Supabase (łączenie i ponawianie)
│   │   ├── useSynchronizacja.js # Kiedy odświeżyć dane: zdarzenia z bazy, powrót do aplikacji i sieci
│   │   └── useOffline.js        # Hook offline mode
│   ├── lib/
│   │   ├── csvImport/           # Parsowanie wyciągów, kategoryzacja, rekordy importu
│   │   ├── odswiezanieTokenu.js # Nowy token: start bez sieci, odmowa serwera a brak sieci
│   │   └── supabase.js          # Klient Supabase
│   ├── services/
│   │   ├── api.js               # API do Supabase
│   │   ├── categoryAI.js        # Embeddingi OpenAI + pgvector
│   │   └── offlineQueue.js      # Kolejka offline operations
│   └── utils/
│       └── calculations.js      # Obliczenia finansowe
├── api/                         # Funkcje serverless (Vercel)
│   ├── _lib/                    # Wspólne moduły API (auth, walidacja, błędy)
│   ├── v1/router.js             # REST API CRUD (docs/API.md); vercel.json przepisuje /api/v1/* na ten plik
│   └── embeddings.js            # Proxy OpenAI Embeddings
├── migration/
│   ├── 001_create_budzety.sql
│   ├── 002_rls_policies_phase2.sql
│   ├── 003_authentication_phase3.sql
│   └── 004_category_embeddings.sql   # pgvector + category_rules
├── docs/
│   ├── SETUP_SUPABASE.md
│   ├── SETUP_AUTH_PHASE3.md
│   └── CSV_IMPORT.md
├── public/
├── index.html
├── package.json
├── vite.config.js
└── .env.example
```

## Nawigacja i adresy

Pozycje obu pasków, menu „Więcej” i trasy powstają z `src/nawigacja/konfiguracja.js`.
Widoki modułu Prąd (#170) są w `src/components/prad`, a ich dane w `src/services/energia.js`.
Edycja wysyła tylko pola zmienione od otwarcia okna (#233). Nowy wpis dostaje id przy otwarciu okna,
więc ponowiony „Zapisz” po zerwanym połączeniu nie robi duplikatu (#251, #235).

| Adres | Widok |
|---|---|
| `/pulpit` | Pulpit; tu prowadzą też `/` (start aplikacji) i adresy nieznane |
| `/wydatki/miesiac/2026-12` | Miesiąc; bez miesiąca albo z niepoprawnym: ostatnio oglądany |
| `/wydatki/rok/2026` | Rok |
| `/wydatki/do-rozliczenia`, `/wydatki/budzety`, `/wydatki/import` | Do rozliczenia, Budżety, Import CSV |
| `/wydatki/oszczednosci` | Oszczędności (`src/components/oszczednosci`, dane w `src/services/oszczednosci.js`) |
| `/media/gaz` | Gaz (`src/components/media`, dane w `src/services/media.js`) |
| `/media/woda` | Woda i ścieki (te same pliki co gaz, ekran `Woda.jsx`) |
| `/auto/paliwo` | Paliwo (`src/components/paliwo`, dane w `src/services/paliwo.js`) |
| `/ustawienia` | kategorie i osoby |
| `/prad/podsumowanie`, `/prad/wydajnosc`, `/prad/zuzycie`, `/prad/pompa`, `/prad/dziennik`, `/prad/taryfy` | moduł Prąd (dawny `/prad/pulpit` przekierowuje do podsumowania) |

- Nowy moduł dopisany do `MODULY` sam pojawia się w lewym pasku i w „Więcej”. Pozycje
  z `zPodsumowania` są na telefonie w podsumowaniu modułu, a nie w „Więcej”.
- Pulpit (`src/components/pulpit`): każdy obszar to osobny kafelek na wspólnym
  `KafelekObszaru`, z własnym wczytywaniem i błędem. Wydatki są z tych samych danych co
  Miesiąc. Bez sieci widać je tylko wtedy, gdy wczytały się przed jej utratą.
- Zmiana miesiąca lub roku strzałkami podmienia adres, więc „wstecz” wraca do
  poprzedniego widoku. Otwarty modal „wstecz” zamyka (`src/lib/historiaModali.js`).
- Wyjście z kolejki z niezatwierdzonymi zmianami blokuje `useBlocker`
  (pasek, „wstecz”), a odświeżenie i wpisanie adresu — `beforeunload`.
- Zmiana widoku z wnętrza modala: najpierw zamknij modal, potem
  `poZamknieciuModali(() => navigate(…))`.

## Struktura bazy danych

> Tabele modułu wydatków są w schemacie `budzet`, nie w `public`.
> Szczegóły: [Schematy `budzet` i `energia`](#schematy-budzet-i-energia).

### transakcje
| Pole | Typ | Opis |
|------|-----|------|
| id | UUID | Klucz główny |
| household_id | UUID | Gospodarstwo |
| data | DATE | Data transakcji |
| typ | TEXT | `Wydatek` lub `Przychód` |
| kwota | NUMERIC | Kwota w PLN |
| kategoria | TEXT | Kategoria |
| podkategoria | TEXT | Podkategoria |
| osoba | TEXT | Osoba wpisująca |
| komentarz | TEXT | Notatka |

### category_rules *(nowa — AI)*
| Pole | Typ | Opis |
|------|-----|------|
| id | UUID | Klucz główny |
| household_id | UUID | Gospodarstwo |
| description | TEXT | Opis transakcji |
| embedding | vector(1536) | Embedding OpenAI |
| kategoria | TEXT | Przypisana kategoria |
| podkategoria | TEXT | Przypisana podkategoria |
| source | TEXT | `manual` / `import` / `keyword` |

### kategorie
| Pole | Typ |
|------|-----|
| id | UUID |
| household_id | UUID |
| typ | TEXT |
| kategoria | TEXT |
| podkategoria | TEXT |

### osoby
| Pole | Typ |
|------|-----|
| id | UUID |
| household_id | UUID |
| nazwa | TEXT |

### budzety
| Pole | Typ |
|------|-----|
| id | UUID |
| household_id | UUID |
| kategoria | TEXT |
| limit_kwota | NUMERIC |
| miesiac | INTEGER |
| rok | INTEGER |
| zakres | TEXT |

### konta_oszczednosci, salda_oszczednosci (#291)

Konta oszczędnościowe i ich salda, wpisywane raz w miesiącu, tylko w PLN. To stan
kont, a nie przychody ani wydatki: nie wchodzą do sum Miesiąca i Roku.

| Tabela | Pola |
|------|-----|
| `konta_oszczednosci` | `nazwa`, `rodzaj` (`konto` / `lokata` / `obligacje` / `akcje` / `etf` / `fundusz` / `zloto` / `srebro` / `mieszane` / `inne`), `opakowanie` (`ike` / `ikze` / `ppe` / `ppk`, puste = zwykłe), `kolejnosc`, `zamkniete_od` (pierwszy miesiąc bez konta). Bez numerów kont |
| `salda_oszczednosci` | `konto_id`, `miesiac` (1. dzień), `saldo` na koniec miesiąca, `uwagi`. Jedno na konto i miesiąc |

Złoto, akcje itp. też mają saldo w złotych, bez ilości i kursów. `rodzaj` mówi, w co
włożono pieniądze, a `opakowanie`, w jakim programie emerytalnym (ETF w IKE).

Konta z saldami nie da się usunąć, tylko zamknąć. Brak salda to nie zero: widok
`v_oszczednosci_konta` podaje wtedy ostatnie znane z datą (`saldo_z_miesiaca`).
Widok `v_oszczednosci_miesieczne` liczy stan łączny, a jego zmianę dzieli na:

- `przyrost`: konta obecne w tym i poprzednim miesiącu, czyli wpłaty, wypłaty,
  odsetki i zmiana wyceny razem, więc nie „odłożono”;
- `dodane` i `zamkniete`: salda kont, które doszły albo zniknęły. Przelew na nową
  lokatę to ujemny `przyrost` i taka sama kwota w `dodane`.

`komplet = false` oznacza miesiąc bez części sald, a `przyrost_pewny = false`
przyrost, na który wpływa brakujące saldo z tego lub poprzedniego miesiąca.
Konto bez żadnego salda jest dla widoków niewidoczne i nie zmienia `komplet`,
więc aplikacja wymaga salda przy dodawaniu konta i przypomina o kontach bez niego.
Pokazuje ostatni miesiąc z jakimkolwiek wpisem: samo zamknięcie konta nie obniża
stanu, dopóki nie ma nowych sald. Tabel nie ma w publikacji realtime, więc zmiany
z innego urządzenia widać po powrocie do aplikacji.

### pojazdy.auta, pojazdy.tankowania (#288)

Auta i tankowania w osobnym schemacie `pojazdy`. Kwoty wydatków żyją wyłącznie w `budzet.transakcje` (`Transport` → `Paliwo` oraz transakcje spięte przez `transakcja_id`).

| Tabela / widok | Pola i zasady |
|------|-----|
| `pojazdy.auta` | `nazwa`, `paliwo` (`benzyna` / `diesel` / `lpg` / `inne`), `aktywne_od`, `aktywne_do`, `kolejnosc`. Bez numerów rejestracyjnych i VIN; auta z historią nie da się usunąć |
| `pojazdy.tankowania` | `auto_id`, `data`, `litry`, `przebieg_km` (opcjonalny), `do_pelna`, `pominieto_poprzednie`, `kwota_paragonu` (tylko do parowania i kosztu km po spięciu wydatku), `transakcja_id` (`ON DELETE SET NULL`), `uwagi` |
| `pojazdy.v_tankowania` | spalanie l/100 km liczone od pełna do pełna (tankowania częściowe i bez przebiegu wchodzą do kolejnego domknięcia; `pominieto_poprzednie` przerywa odcinek) oraz `koszt_km` (gdy cały odcinek ma spięte wydatki) |
| `pojazdy.v_miesieczne` | miesięczny koszt z wydatków (nigdy z `kwota_paragonu`), suma litrów, ważone dystansem spalanie i `koszt_km` z kompletnych odcinków |

### media.faktury, media.odczyty (#300)

Faktury i odczyty gazu, wody i ścieków w schemacie `media`. Kwoty żyją wyłącznie w `budzet.transakcje`.

| Tabela / widok / RPC | Pola i zasady |
|------|-----|
| `media.faktury` | `rodzaj` (`gaz` / `woda` / `scieki`), `numer` (opcjonalny, unikalny w rodzaju), `okres_od`, `okres_do`, `typ` (`rozliczenie` / `prognoza`), `zuzycie_m3`, dla gazu `zuzycie_kwh` i `wspolczynnik`, `transakcja_id` (jeden wydatek = najwyżej jedna faktura), `zobowiazanie_id` |
| `media.odczyty` | `licznik` (`gaz` / `woda`), `data`, `stan_m3`; jeden odczyt licznika dziennie, stan może spaść po wymianie |
| `media.zapisz_fakture(p)` | faktura, zobowiązanie i wydatek jednym zapisem; to samo `id` = ta sama faktura |
| `media.kandydaci_wydatku(…)` | wydatki, które mogą być tą fakturą; wybiera użytkownik |
| `media.v_zuzycie_miesieczne` | zużycie gazu i wody oraz ilość ścieków po miesiącach (#286, #297). Faktura mówi, ile zużyto, a odczyty, kiedy: suma w okresie rozliczenia jest z faktury (przy nachodzących z wpisanej później), poza fakturami liczą się odczyty, prognoza wypełnia puste dni. `pelny` = dane z każdego dnia, `szacowany` = prognoza, okres ponad 45 dni rozłożony po równo albo odczyty wyraźnie przeczące fakturze. Spadek stanu to wymiana licznika, nie ujemne zużycie. kWh z odczytów gazu liczy przelicznik z najbliższej faktury |
| `media.v_faktury` | faktura z wydatkiem, stanem płatności i ceną za m³ i kWh z pełnej kwoty rachunku, razem z prognozami z jej okresu; bez kompletu wydatków albo przy nachodzącym rozliczeniu (korekta) ceny nie ma |
| `media.v_koszty_miesieczne` | koszt z wydatków podkategorii i wydatków połączonych z fakturami, każdy raz |

Wydatek z faktury czeka na bank, a wyciąg dołącza się do niego zamiast tworzyć drugi:
[`docs/DEDUP_TRANSAKCJI.md`](docs/DEDUP_TRANSAKCJI.md), §11. Podkategorie `Mieszkanie` → `Gaz`, `Woda`
i `Ścieki` są stałe: usunięcia i zmiany nazwy odmawia baza (kod `23001`).

## Zmienne środowiskowe

| Zmienna | Wymagana | Opis |
|---------|----------|------|
| `VITE_SUPABASE_URL` | ✅ | URL projektu Supabase |
| `VITE_SUPABASE_ANON_KEY` | ✅ | Klucz anonimowy Supabase |
| `OPENAI_API_KEY` | ➕ | Klucz OpenAI — **tylko po stronie serwera** (proxy `/api/embeddings`) |
| `VITE_AI_ENABLED` | ➕ | Flaga `true/false` włączająca kategoryzację AI w UI |
| `RACHUNEK_HMAC_KEY` | ➕ | Sekret HMAC rachunków kontrahentów (`openssl rand -base64 48`) — **tylko po stronie serwera**, ustaw w Vercel (Production + Preview) |
| `SUPABASE_URL` | ➕ | URL Supabase dla funkcji `/api/*` (domyślnie `VITE_SUPABASE_URL`) |
| `SUPABASE_ANON_KEY` | ➕ | Klucz anon dla funkcji `/api/*` (domyślnie `VITE_SUPABASE_ANON_KEY`) |

## Deployment

### Vercel (produkcja)

1. Połącz repozytorium z Vercel — build: `npm run build`, katalog `dist`, Node 22 (`.nvmrc`).
2. Ustaw zmienne środowiskowe (w tym `OPENAI_API_KEY` — bez prefiksu `VITE_`, by nie trafił do bundle'a).
3. Dodaj domenę do **Allowed URLs / Redirect URLs** w Supabase (Authentication → URL Configuration).
4. Migracje bazy wdraża CI po merge do `main` — patrz niżej.

`vercel.json` ustawia:
- **region funkcji `dub1`** (Dublin) — ten sam region co baza Supabase (`eu-west-1`);
  przy przeniesieniu bazy zmień region funkcji, inaczej każde żądanie `/api/*`
  płaci za podróż przez Atlantyk;
- **nagłówki bezpieczeństwa**: CSP (połączenia tylko do własnej domeny i
  `*.supabase.co`), HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`,
  `Permissions-Policy`. Nowa zewnętrzna usługa wołana z przeglądarki wymaga
  dopisania jej do `connect-src`;
- **adresy widoków**: `rewrites` kieruje je na `index.html`. Reguła musi stać
  na końcu i omija `/api/*`, `/assets/*` oraz pliki z rozszerzeniem — tak samo
  jak `navigateFallbackDenylist` service workera (`pwa.config.js`). Pilnuje
  tego `src/__tests__/konfiguracja-adresow.test.js`;
- **cache**: `/assets/*` przeglądarka za każdym razem potwierdza u serwera.
  Vercel daje ten sam nagłówek także odpowiedzi 404, więc `immutable`
  utrwalałby brak pliku na rok (#196). Szybki start i tak zapewnia service
  worker, który trzyma te pliki u siebie; `sw.js`, `sw-przejecie.js`, `ratunek.js`
  i `index.html` bez cache.

### Nowa wersja po wdrożeniu

Nowy service worker przejmuje karty od razu, a `src/lib/nowaWersja.js` decyduje,
kiedy przeładować stronę (#196):

- sama, do 20 s po otwarciu lub powrocie do aplikacji, gdy nikt jej jeszcze nie
  dotknął, serwer odpowiada i nic nie jest niezapisane, najwyżej raz na 5 minut;
  inaczej pasek „Jest nowa wersja”;
- niezapisane zgłasza się przez `useNiezapisane(warunek)` albo `naCzasZapisu(fn)`.
  Okna (`ModalShell`) i zapisy do Supabase robią to same, **nowe pola formularza
  poza oknem trzeba zgłosić**. Filtry zgłasza się z `{ filtr: true }`: wstrzymują
  tylko samo przejście, „Odśwież” o nie nie pyta;
- sprawdza po powrocie do aplikacji (najwyżej co minutę) i co 30 minut, tylko
  w widocznej karcie;
- leniwe widoki wczytuje `leniwy()` (`src/nawigacja/leniwy.jsx`): brak pliku to
  jedno przeładowanie, a potem ekran z wyjaśnieniem;
- każda wersja trzyma pliki we własnej pamięci, nazwanej od treści plików
  (`nadajWersje()` w `pwa.config.js`). `public/sw-przejecie.js` zostawia działającą
  i poprzednią, więc karta ze starym `index.html` ma z czego ruszyć, a dwa wdrożenia
  naraz nie kasują sobie plików (#274);
- gdy mimo to główny plik JS albo arkusz stylów się nie wczyta, `public/ratunek.js`
  raz przeładowuje stronę, a potem pokazuje „Odśwież” (#264). Limit 5 minut dzieli
  z samym przejściem. Gdy nie
  wczyta się nawet on, po 8 s widać tekst z `index.html`; jego „Odśwież”
  gubi wtedy fragment adresu (`#…`), bo bez JS nie da się go zachować. Adres `/ratunek.js` musi zostać: wskazują go stare `index.html`.

### Środowiska preview

Deploye z PR-ów domyślnie dostają te same zmienne co produkcja, czyli łączą
się z **produkcyjną bazą z prawdziwymi finansami**. Zalecane:

1. Osobny projekt Supabase „budget-app-preview" z migracjami i danymi testowymi.
2. Vercel → Settings → Environment Variables: `VITE_SUPABASE_URL` /
   `VITE_SUPABASE_ANON_KEY` w zakresie **Preview** wskazują na projekt preview.
3. Vercel → Settings → Deployment Protection: **Vercel Authentication** dla Preview.

### Checklista bezpieczeństwa Supabase

- Authentication → Email → **Confirm email = ON** (patrz `docs/SETUP_AUTH_PHASE3.md`).
- Authentication → **Allow new users to sign up = OFF**, jeśli z aplikacji
  korzysta tylko rodzina (nowe konta zakłada się wtedy w Dashboardzie).
  Zamyka to też koszt OpenAI dla obcych kont (`/api/embeddings`).
- Migracja `015` wdrożona: `SELECT column_name FROM information_schema.column_privileges
  WHERE table_name = 'profiles' AND grantee = 'authenticated' AND privilege_type = 'UPDATE';`
  zwraca tylko `display_name`, `updated_at`.

### CI

`.github/workflows/ci.yml` na każdym PR: lint, testy, build,
`sprawdz_przed_merge.sh`, `npm audit` (prod) i testy migracji SQL na
Postgresie 17, tak jak na produkcji. W ustawieniach repo warto włączyć **branch protection** dla
`main` z wymaganymi checkami CI.

### Migracje bazy (Supabase CLI)

Darmowa automatyzacja: job `migrations` w `ci.yml`.

| Zdarzenie | Co się dzieje |
|---|---|
| PR | testy SQL na Postgresie 17, potem `supabase db push --dry-run` — w logu lista migracji, które wejdą na produkcję |
| merge do `main` | po zielonych testach `supabase db push` na projekt produkcyjny, o ile migracje z tego commita są nadal w `main` (inaczej ostrzeżenie i nic nie wdraża) |

**Nowa migracja:**

```bash
npx supabase@2.120.0 migration new nazwa_zmiany   # → supabase/migrations/<timestamp>_nazwa_zmiany.sql
```

- bez `BEGIN;`/`COMMIT;` — CLI wykonuje plik we własnej transakcji (CI to sprawdza);
- **nowe tabele modułu wydatków tworzymy w `budzet`**, modułu Prąd w `energia`;
  `public` to tylko część wspólna (`profiles`, `households`);
- **nowa tabela albo widok = jawny `GRANT` w tej samej migracji, w każdym
  schemacie**. Supabase nie nadaje rolom API dostępu sam (w `public` od
  2026-10-30, w pozostałych schematach nigdy), a bez niego supabase-js dostaje
  „permission denied”. CI sprawdza to w każdym schemacie (`migration/tests/dostep.sql`),
  także dla widoku usuniętego i utworzonego na nowo oraz dostępu, który migracja odebrała:
  ```sql
  GRANT SELECT, INSERT, UPDATE, DELETE ON budzet.nowa_tabela TO authenticated, service_role;
  ```
  Nowy schemat wymaga też `GRANT USAGE ON SCHEMA` i dopisania do Exposed schemas.
  `anon` tylko gdy tabela ma być czytelna bez logowania. Tabela celowo
  niewystawiona przez API: komentarz `-- BEZ_DATA_API: budzet.nowa_tabela` w migracji;
  tylko do odczytu: `-- TYLKO_ODCZYT: …`; bez polityk (np. wspólny słownik): `-- BEZ_RLS: …`;
  widok bez `security_invoker`, który celowo omija RLS: `-- OMIJA_RLS: …`.
  Tabela modułu w `public` zatrzymuje CI;
- test: `supabase/tests/<timestamp>_nazwa_zmiany.test.sql` (asercje `DO $$ … ASSERT … $$`),
  opcjonalnie przygotowanie przed migracją (`….przed.sql`) i rollback: `supabase/rollbacks/<timestamp>_nazwa_zmiany.sql` — CI sprawdzi
  migracja → rollback → migracja (`migration/tests/run_sql_tests.sh`);
- **zgodność wstecz** (expand → contract): Vercel wdraża frontend równolegle z
  migracją, więc przez chwilę stary kod działa na nowej bazie i odwrotnie.
  Najpierw dodaj kolumnę/tabelę, w kolejnym PR usuń starą.
- nie zmieniaj schematu ręcznie w SQL Editorze — CLI o tym nie wie. Jeśli musisz:
  zapisz to samo jako plik migracji i oznacz go
  `npx supabase migration repair --status applied <timestamp>`.

**Jednorazowa konfiguracja (sekrety repo → Settings → Secrets and variables → Actions):**

| Sekret | Skąd |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | supabase.com → Account → Access Tokens → *Generate new token* |
| `SUPABASE_DB_PASSWORD` | Project Settings → Database → hasło bazy (*Reset database password*, jeśli nieznane) |

Bez sekretów job kończy się ostrzeżeniem, a migracje trzeba wdrożyć ręcznie.

**Punkt startowy:** pliki `supabase/migrations/20261011*` z nagłówkiem `BASELINE`
odpowiadają migracjom 014–016 już wdrożonym na produkcji (są w
`supabase_migrations.schema_migrations`), więc `db push` je pomija. Starsze
migracje (001–013) nie są w historii CLI — lokalne `supabase start` nie
odtworzy pełnego schematu. Żeby to umożliwić, raz wykonaj
`npx supabase db dump -f supabase/migrations/20260101000000_baseline.sql`
(schemat produkcji) i `npx supabase migration repair --status applied 20260101000000`.

### Dane demo

`scripts/demo/zasiej.sql` wypełnia gospodarstwo „Rodzina Demo” zmyślonymi danymi wszystkich modułów: wydatki, kolejka,
oszczędności, paliwo, gaz, woda i ścieki, Prąd (#293, #225). Pisze tylko do tego gospodarstwa, a bez niego przerywa.
Daty liczą się od dnia uruchomienia, więc po dłuższym czasie warto uruchomić go ponownie: podmienia dane demo, zamiast
je dublować. Na produkcji tylko za zgodą właściciela. Testuje go `migration/tests/run_sql_tests.sh`.

### Schematy `budzet` i `energia`

Od #162 (epik #172) dane modułów są rozdzielone schematami. W `public` zostaje
część wspólna: `profiles`, `households`.

| Schemat | Zawartość |
|---|---|
| `public` | `profiles`, `households`, `handle_new_user`, `profiles_lock_household`. Nic z modułów |
| `budzet` | tabele i funkcje modułu wydatków: `transakcje`, `transakcje_dowody`, `budzety`, `kategorie`, `osoby`, `category_rules`, `reguly_rozpoznawania`, `kontrahenci_aliasy`, `zobowiazania`, kopie `transakcje_backup_*`; oszczędności (#291): `konta_oszczednosci`, `salda_oszczednosci`, widoki `v_oszczednosci_konta`, `v_oszczednosci_miesieczne`; RPC `importuj_transakcje`, `kolejka_*`, `istniejace_odciski`, `match_category_rules`, … |
| `energia` | moduł Prąd (#165); `odczyty_miesieczne` (#166). Widoki tylko do odczytu (#168): `v_dzienne`, `v_miesieczne`, `v_sezony`, `v_profil_godzinowy`, `v_zmiany_efekt` (+ `zmiany_efekt(p_dni)`), `v_wydajnosc`. Model zwrotu (#169): RPC `model_zwrotu(p_horyzont)`, `model_zwrotu_podsumowanie(p_horyzont)`. Import historii i synchronizacja `energia sync` (#167): [`scripts/energia/README.md`](scripts/energia/README.md) |
| `media` | gaz, woda i ścieki (#300): `faktury`, `odczyty`, widoki `v_faktury`, `v_zuzycie_miesieczne`, `v_koszty_miesieczne`; RPC `zapisz_fakture`, `polacz_fakture`, `rozlacz_fakture`, `usun_fakture`, `kandydaci_wydatku` |
| `pojazdy` | moduł Paliwo (#288): `auta`, `tankowania`, widoki `v_tankowania` (spalanie l/100 km od pełna do pełna, koszt km) i `v_miesieczne` (koszty z `budzet.transakcje`, litry, ważone spalanie i koszt km) |

Przenosiny szły w trybie expand → contract:

1. **#162 (expand):** tabele i funkcje w `budzet`; w `public` widoki
   `public.<tabela>` (`security_invoker = true`, automatycznie aktualizowalne,
   RLS liczy się na tabeli bazowej) i wrappery `public.<rpc>(…)` wołające
   `budzet.<rpc>(…)`, żeby stary front, `/api/v1` i skrypty działały bez zmian.
2. **`api/` (Refs #162):** `/api/v1` czyta i zapisuje przez `supabase.schema('budzet')`
   (`ctx.budzet` w `api/_lib/auth.js`); `profiles` i `households` zostają w `public`.
   **#163:** front (`src/`) na `supabase.schema('budzet')`.
3. **#164 (contract):** widoki i wrappery usunięte z `public`. `public.transakcje`
   i pozostałe stare nazwy już nie istnieją, także w ręcznych zapytaniach SQL.
   Skrypty `migration/001–016` i `migration/rollback_*.sql` opisują stan sprzed
   #162, więc na obecnej bazie ich nie uruchamiaj.

Cofnięcie #164 (rollbacków `db push` nie czyta, uruchamia się je ręcznie):

1. Przygotuj PR z revertem, jeszcze bez merge'a. Jego dry-run będzie czerwony aż do
   kroku 4, bo historia bazy zna migrację, której w tej gałęzi nie ma.
2. W SQL Editorze uruchom `supabase/rollbacks/20261230120000_schemat_budzet_contract.sql`.
3. `npx supabase@2.120.0 link --project-ref <ref projektu>`
4. Sprawdź w Actions, że żaden przebieg CI na `main` nie trwa ani nie czeka, potem
   `npx supabase@2.120.0 migration repair --status reverted 20261230120000`
5. Uruchom ponownie dry-run w PR z revertem i scal go. **Między krokiem 4 a tym
   merge'em nie scalaj nic innego**: plik migracji jest jeszcze w `main`, więc
   każdy inny merge usunąłby widoki ponownie.
6. Także później nie uruchamiaj ponownie (*Re-run*) przebiegów `main` sprzed
   PR #323: *Re-run* używa ich starego `ci.yml` i mógłby wdrożyć migrację usuniętą
   z `main`. Nowsze przebiegi sprawdzają to same (#282).

**Krok ręczny na produkcji (CLI go nie robi):** Supabase → Project Settings →
Data API → **Exposed schemas**. `public` musi na niej zostać, i to jako pierwszy:
front i `/api/v1` czytają z niego `profiles` i `households`, a `energia sync`
i keep-alive nie podają schematu, więc trafiają w pierwszy z listy.
- `budzet` — **zrobione 2026-12-09**: pusty schemat utworzony ręcznie
  (`create schema if not exists budzet; grant usage on schema budzet to authenticated, service_role;`)
  i wystawiony przed wdrożeniem #162, żeby API nie miało przerwy. Migracja ma
  `CREATE SCHEMA IF NOT EXISTS` i bezpiecznik (istniejący schemat musi być pusty);
  rollback zostawia pusty schemat, bo usunięcie wystawionego schematu psuje PostgREST.
- `energia` — dopiero **po wdrożeniu #165 (PR #174)** (schemat musi już istnieć w bazie).
- `pojazdy` — dopiero **po wdrożeniu #288**, przed wdrożeniem frontu #289 (`public` zostaje pierwszy).
- `media` — dopiero **po wdrożeniu #300**, przed wdrożeniem frontu #287. Lokalnie schematy wystawia `supabase/config.toml`. Sprawdzenie: zapytanie REST z nagłówkiem
`Accept-Profile: budzet` (lub `pojazdy`) nie zwraca błędu `PGRST106`.

Uprawnienia nowych tabel: reguła o `GRANT` w [Migracje bazy](#migracje-bazy-supabase-cli).

## Roadmap

- [x] MVP — dodawanie/usuwanie/edycja transakcji
- [x] Podsumowanie miesiąca
- [x] Autoryzacja Google OAuth 2.0
- [x] Migracja na Supabase (PostgreSQL)
- [x] Wykresy kategorii (kołowe i słupkowe)
- [x] Import CSV z automatyczną kategoryzacją
- [x] Budżetowanie (plan vs realizacja)
- [x] Offline mode z offline queue
- [x] Zarządzanie słownikami w aplikacji
- [x] Real-time subscriptions
- [x] Podsumowanie roczne z porównaniem lat i podziałem na osoby
- [x] Kategoryzacja AI — pgvector + OpenAI embeddingi
- [x] Drag-and-drop upload z nowym UX importu CSV
- [x] REST API `/api/v1` — pełny CRUD z autoryzacją JWT i izolacją gospodarstw
- [ ] Eksport danych do CSV (backup)
- [ ] Integracje bankowe (Open Banking API)
- [ ] Raporty szczegółowe PDF
- [ ] Wiele gospodarstw (multi-household)

## Licencja

MIT
