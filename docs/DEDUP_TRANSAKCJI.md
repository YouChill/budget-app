# Rozpoznawanie już zaksięgowanych operacji

Analiza z 2026-10-11 i stan jej wdrożenia. Źródłem prawdy dla schematu jest
`migration/014_dowody_i_zobowiazania.sql`. Dla odcisków jest nim
`src/lib/odciski.js`, a dla parowania `src/lib/parowanie.js`.

> Od #162 tabele i RPC opisane niżej są w schemacie `budzet` (np.
> `budzet.transakcje_dowody`, `budzet.importuj_transakcje`), a nie w `public`,
> gdzie tworzyła je migracja 014. W `public` zostaje `profiles`. Front, API
> i skrypty łączą się z `budzet` bezpośrednio (#163).

## Stan wdrożenia

| Etap z planu | Stan | Gdzie |
|---|---|---|
| 1. Migracja 014 + RPC + testy SQL | ✅ | `migration/014_…sql`, `rollback_014.sql`, `migration/tests/` |
| 2. `CSVImport.jsx` na RPC + podgląd „już zaksięgowane” | ✅ | `src/components/CSVImport.jsx`, `src/services/api.js` |
| 3. Tabela `zobowiazania` + endpoint API | ✅ | `api/v1/router.js`, `docs/API.md` |
| 4. Radar Gmail: zapis i odczyt zobowiązań | ⏳ poza repo | korzysta z `POST/PATCH /api/v1/zobowiazania` |
| 5. Backfill `kwota_pelna`/`udzial` + data graniczna | ✅ | backfill w 014; data graniczna — patrz §7 |
| 6. Kolejka importu (#128) | ✅ | §9, `supabase/migrations/20261025100000_kolejka_importu.sql` |

Wdrożenie: uruchom `014_dowody_i_zobowiazania.sql` w SQL Editorze Supabase
**przed** deployem frontu i API. `GET /api/v1/transakcje` czyta już nowe
kolumny. Front bez migracji działa dalej: podgląd ostrzega „nie sprawdzono
duplikatów” i zapisuje starą ścieżką.

Po migracji uzupełnij `kontrahenci_aliasy` (rachunki PWiK, Play, TAURON,
wzorzec `APPLE.COM/BILL`…). Bez aliasów działa tylko krok 2 kaskady, czyli
numer dokumentu w tytule.

### Odstępstwa od planu

- **Parowanie w JS, zapis w SQL.** Plan zakładał całą kaskadę w
  `importuj_transakcje`. UI musi jednak pokazać wynik parowania *przed*
  zapisem, a testy z §8 są w Vitest. Kaskada żyje więc w
  `src/lib/parowanie.js`, wspólnym dla UI, API i skryptów. RPC robi
  atomowy zapis: dowody `ON CONFLICT DO NOTHING`, transakcje tylko dla
  nowych dowodów i zamknięcie zobowiązań. Logika zapisu jest jedna, tak jak
  chciał plan.
- **`istniejace_odciski(zrodlo, ids[])`** — dodatkowe RPC. 500 odcisków
  sha256 nie mieści się w URL zapytania `?zrodlo_id=in.(…)`.
- **`zobowiazania.data_wystawienia`.** Okno przelewu `[wystawienie, termin + 10]`
  potrzebuje daty wystawienia. Bez niej przyjmujemy `termin − 30`.
- **Zobowiązanie opłacone mailem nadal czeka na bank.** Status `oplacone` bez
  `transakcja_id` (dowód wpłaty z maila) bierze udział w parowaniu. Wiersz z
  wyciągu dostaje wtedy kategorię i udział, a zobowiązanie — transakcję.
  Bez tego potwierdzenie wpłaty „PWIK - Podziękowanie” blokowałoby
  podpowiedź dla wyciągu.
- **FK `(transakcja_id, household_id)`.** Dowód i zobowiązanie mogą wskazać
  tylko transakcję z tego samego gospodarstwa. Zwykły FK omija RLS, więc dałoby
  się podpiąć cudze UUID. `ON DELETE SET NULL (transakcja_id)` wymaga PG 15+.
- **Źródło `csv`** dla plików z ręcznym mapowaniem kolumn. Odcisk liczony jest z
  daty, kwoty, opisu i salda (jeśli plik je ma). Identyczne wiersze w jednym pliku
  dostają sufiks `#2`, `#3`.
- **Wykrywanie formatu Revolut** w `src/lib/csvImport/banki.js`. Operacje `PENDING` są
  pomijane: nie mają salda, więc po zaksięgowaniu dostałyby inny odcisk.
- **„Do weryfikacji” bez kontrahenta tylko przy zgodnej kwocie.** Plan każe
  oznaczać tak każdy wiersz bez kontrahenta. To byłby co drugi zakup kartą,
  więc oznaczamy tylko wtedy, gdy kwota pasuje do otwartego zobowiązania
  w jego oknie.
- **Strażnik znaku** siedzi w `validateCategoryExists()`, a nie
  w `categorizeDescription()`. Ten drugi już pomijał wbudowany słownik dla
  przychodów, ale reguły bez `typ` nadal dawały przychodowi kategorię
  wydatkową. Para spoza słownika przychodów trafia teraz do
  `Inne przychody / Rozliczenia rodzinne`, jeśli tytuł wskazuje rodzinę,
  a w pozostałych przypadkach do `Inne przychody / Zwroty`.

## 1. Problem

To samo zdarzenie finansowe dociera do aplikacji z kilku źródeł:

| Źródło | Co widzi | Data | Kwota |
|---|---|---|---|
| Radar Gmail | fakturę / odnowienie / potwierdzenie wpłaty | wystawienia, terminu, odnowienia | brutto z dokumentu |
| Wyciąg Millennium / PKO / Revolut | faktyczny przepływ | transakcji (0–5 dni po zdarzeniu) | brutto z konta |
| Allegro | zamówienie, grupę płatności | zamówienia | po kuponie / pełna |
| Wpis ręczny | cokolwiek | dowolna | często już po podziale |

Przed 014 nic tych źródeł nie łączyło. Ponowne wgranie wyciągu podwajało
miesiąc. Dopasowanie „po kwocie” utrudniają dwie rzeczy: podział z rodzicami
(w bazie 1/2 albo 4/6 kwoty z banku) i przesunięcie dat (termin faktury vs data
księgowania).

## 2. Zasada

> Wydatkiem jest pieniądz, który wyszedł z konta (skill `rozliczenia-budzetu`).

- **Bank jest źródłem prawdy** dla daty i kwoty wydatku.
- **Mail jest dowodem i podpowiedzią.** Daje numer dokumentu, wystawcę
  i kategorię. Sam nie tworzy wydatku.
- **Wyjątek (#300): faktura za gaz, wodę albo ścieki wpisana w module** od razu
  tworzy wydatek z datą terminu płatności. Do czasu wyciągu „czeka na bank”, a potem
  wiersz wyciągu dołącza się do niego i ustawia mu datę (§11).
- Każda operacja ma **odcisk** (stabilny identyfikator w obrębie źródła), a
  jedna transakcja może mieć **wiele dowodów** z różnych źródeł.

## 3. Model danych (wariant B + C)

- `budzet.transakcje.kwota_pelna`, `budzet.transakcje.udzial` — kwota przed podziałem i klucz.
- `budzet.transakcje_dowody` — `UNIQUE (household_id, zrodlo, zrodlo_id)`. Dowód bez
  transakcji to „poczekalnia”. Usunięcie transakcji zostawia dowód, więc wyciąg
  dalej jest rozpoznawany jako wgrany. Jeśli zaznaczysz taki wiersz w podglądzie,
  zostanie dodany ponownie (`wymus`).
- `budzet.zobowiazania` — `UNIQUE (household_id, kontrahent, dokument)`, status
  `otwarte | oplacone | anulowane`.
- `budzet.kontrahenci_aliasy` — `typ_wzorca ∈ {rachunek, opis}`, wspólny dla radaru
  i importu.

RLS na wszystkich trzech tabelach jest taki sam jak na `transakcje`
(gospodarstwo z `public.profiles`).

## 4. Odciski per źródło

Odcisk to `sha256` (hex) ze znormalizowanych pól połączonych `|`. Normalizacja:
w numerach kont zostają same cyfry, kwota jest liczona w groszach na tekście
(nie na float) i zapisywana z dwoma miejscami, a opis jest wielkimi literami,
z pojedynczymi spacjami.

| Źródło | Pola odcisku | Uwagi |
|---|---|---|
| Millennium | `nr_rachunku` · `data_transakcji` · `obciazenia/uznania` · `saldo` · `opis` | Saldo rozróżnia dwa identyczne zakupy tego samego dnia. `Data rozliczenia` pominięta, bo zmienia się między eksportami. |
| PKO BP | `data_operacji` · `kwota` · `saldo po transakcji` · `opis` (wszystkie kolumny opisu) | |
| Revolut | `Started Date` · `Amount` · `Balance` · `Description` | tylko `COMPLETED` |
| CSV (ręczne mapowanie) | `data` · `kwota` · `saldo` (jeśli jest) · `opis` | powtórzenia w pliku: `#2`, `#3` |
| Gmail | `kontrahent|dokument` | **Nie** `messageId` — ta sama faktura bywa wysłana dwa razy. |
| Allegro | `payment.id|order.id` | |
| Ręczne | brak | Zawsze nowe. |

**Zmiana normalizacji unieważnia zapisane odciski.** Rób ją tylko razem
z migracją przeliczającą `zrodlo_id`.

Kolumna `surowe` w dowodach przechowuje tylko 4 ostatnie cyfry numerów kont
(test w `CSVImport.dedup.test.jsx`).

## 5. Parowanie (kaskada)

Dla każdego wiersza wyciągu (`src/lib/parowanie.js`):

1. **Odcisk istnieje** → „Już zaksięgowane”, domyślnie odznaczone.
2. **Numer dokumentu w tytule / opisie** (min. 5 znaków, bez spacji) →
   połączenie z zobowiązaniem.
3. **Kontrahent + kwota brutto + okno dat** → połączenie, jeśli kandydat jest
   **dokładnie jeden**.
   - Kontrahenta rozpoznajemy po końcówce numeru rachunku (min. 10 cyfr), a
     przy płatnościach kartą po aliasie opisu.
   - Okno dla przelewu to `[wystawienie, termin + 10]`, a dla `auto_karta`
     `[odnowienie − 1, odnowienie + 4]`.
4. **Wielu kandydatów** albo **brak kontrahenta przy zgodnej kwocie** →
   „Do weryfikacji”, bez połączenia. Gdy dwa wiersze partii wskazują to samo
   zobowiązanie, oba trafiają do weryfikacji.
5. **Podobny wpis bez dowodu** (data ±2 dni, kwota = brutto, udział z
   zobowiązania, 1/2 albo 4/6) → ostrzeżenie. Użytkownik wybiera „Dodaj jako
   nową”, „To ten sam wpis — tylko zapisz dowód” (`transakcja_id`, bez nowej
   transakcji) albo „Pomiń”.

Przychody nigdy nie łączą się z zobowiązaniami. Połączony wiersz dostaje
kategorię z zobowiązania. Jeśli jest udział, dostaje też kwotę udziału
(`ROUND_HALF_UP` na groszach) i ślad `[udział 1/2 z 119,98 zł]` w opisie.

## 6. Zapis

Wszystkie ścieżki wysyłają płaskie rekordy, które
`src/lib/importPozycje.js` zamienia na pozycje RPC:

- **UI** → `api.importujTransakcje()` → `importuj_transakcje`
- **API** → `POST /api/v1/transakcje` z `zrodlo_id` → `importuj_transakcje`
- **Skrypt** → `migration/import_do_aplikacji.mjs` → `importuj_transakcje`.
  Pytanie „w oknie są transakcje, kontynuować?” zostało tylko dla rekordów
  bez odcisku.

RPC zwraca `{dodane, pominiete, polaczone, dolaczone, do_weryfikacji, wyniki}`.

## 7. Dane historyczne

Starych wierszy z banku nie da się odcisnąć — `saldo` nie było zapisywane.
Zamiast konfigurowanej daty granicznej działa krok 5 kaskady. Każda
transakcja **bez dowodu** (ręczna albo sprzed 014) jest kandydatem do
ostrzeżenia „możliwy duplikat”. Od pierwszego importu po migracji obowiązuje
ścisły dedup po odciskach, a dla starszych danych — miękkie ostrzeżenie.

Ponowne wgranie archiwalnych wyciągów w trybie „tylko dowody” (opcja 2
z analizy) działa przez RPC: pozycja z `dowod` i `transakcja_id`, bez
`transakcja`. Nie ma do tego jeszcze UI ani skryptu.

## 8. Testy

- Vitest: `src/lib/__tests__/dedup.test.js` (odciski, kaskada, udział),
  `src/components/__tests__/CSVImport.test.js` (strażnik znaku, rekordy importu),
  `src/components/__tests__/CSVImport.dedup.test.jsx` (przepływ w komponencie),
  `api/__tests__/api-v1.test.js` (idempotentny POST, `/zobowiazania`).
- SQL: `migration/tests/run_sql_tests.sh` na lokalnym PostgreSQL 15+.
  Uruchamia atrapę Supabase, backfill, dedup, zobowiązania, izolację
  gospodarstw, idempotencję migracji i rollback.

  ```bash
  PGHOST=/run/postgresql PGUSER=postgres bash migration/tests/run_sql_tests.sh
  ```

## 9. Kolejka importu (epik #128)

Od migracji `supabase/migrations/20261025100000_kolejka_importu.sql` wyciąg
trafia najpierw do **kolejki** — wierszy `transakcje_dowody` w statusie `nowy`
— a kategoryzacja dzieje się później, w widoku „Do rozliczenia”.

### Stany dowodu

| Status | Znaczenie | `transakcja_id` |
|---|---|---|
| `nowy` | czeka na rozliczenie | zawsze `NULL` |
| `zatwierdzony` | zaksięgowany jako transakcja (nowa albo dołączona) | transakcja, albo `NULL` po jej usunięciu |
| `wykluczony` | poza budżetem (transfer własny, zwrot…) albo sam dowód bez transakcji | zawsze `NULL` |

```
            kolejka_zatwierdz
   nowy ───────────────────────▶ zatwierdzony
   ▲  │                              │ transakcję usunięto
   │  │ wyklucz                      │ (transakcja_id → NULL)
   │  ▼                              ▼
 wykluczony ◀── przywróć ──   zatwierdzony bez transakcji ── UPDATE status='nowy' ──▶ nowy
```

Strażnik w triggerze `dowody_straznik` (niezależny od klienta) odrzuca
z kodem `23514`:

- zmianę pól operacji: `household_id`, `zrodlo`, `zrodlo_id`, `data`,
  `kwota_pelna`, `rachunek_hmac`, `utworzono_przez`;
- przejścia spoza diagramu (np. `wykluczony → zatwierdzony`,
  `zatwierdzony → nowy` przy istniejącej transakcji);
- przepięcie zatwierdzonego dowodu na inną transakcję.

Wejście w `zatwierdzony` zeruje `opis` — surowy opis zostaje tylko
w `transakcje.komentarz`. Każda zmiana statusu ustawia `status_zmieniony`.
`utworzono_przez` pochodzi z sesji (`auth.uid()`), nie z payloadu.

### RPC

- `kolejka_dodaj({pozycje})` — do 2000 operacji ze źródeł bankowych
  (`millennium`, `pko`, `revolut`, `csv`), `ON CONFLICT DO NOTHING`. Zwraca
  `{dodane, pominiete}`; pominięte = już w kolejce, zaksięgowane albo wykluczone.
- `kolejka_zatwierdz({pozycje: [{dowod_id, transakcja | transakcja_id, zobowiazanie_id?}]})`
  — dowód blokowany `FOR UPDATE`, więc dwa urządzenia zatwierdzające to samo
  dają jedną transakcję, a drugie dostaje `pominieta`. Cudzy dowód wygląda
  jak nieistniejący (`pominieta`), cudza `transakcja_id` wycofuje całe wywołanie.
- Wykluczenie i przywrócenie: zwykły `UPDATE status` przez RLS.
- `importuj_transakcje` — kontrakt bez zmian; podpięty dowód dostaje
  `zatwierdzony`, dowód bez transakcji — `wykluczony`. Wspólne kroki zapisu
  (`import_wstaw_transakcje`, `import_zamknij_zobowiazanie`) używa też
  `kolejka_zatwierdz`.

Istniejące dowody przy migracji: z transakcją → `zatwierdzony`, bez →
`wykluczony`. Żaden nie trafia do kolejki.

### Rachunek kontrahenta: HMAC (#130)

Wiersz kolejki nie ma pełnego numeru rachunku — kategoryzacja dzieje się po
imporcie, a pełnego NRB nie zapisujemy (zasada z 014). Dowód dostaje
`rachunek_hmac` z `POST /api/v1/rachunki/hmac` (docs/API.md): HMAC-SHA256
z sekretem `RACHUNEK_HMAC_KEY` po stronie serwera, z domieszką `household_id`.
Zwykły sha256 26 cyfr z sumą kontrolną dałoby się przeliczyć słownikowo;
HMAC bez sekretu — nie.

- Kanoniczny rachunek (`kanonicznyRachunek` w `src/lib/odciski.js`): same
  cyfry, ostatnie 26. Krótszy → bez HMAC.
- Parowanie (`rozpoznajKontrahenta`): przy pełnym rachunku w pamięci
  (kreator importu) — dopasowanie końcówki jak dotąd; przy samym
  `rachunekHmac` (kolejka) — równość z `wzorzecHmac` aliasu
  (`getKontekstParowania(…, { hmacAliasow: true })`).
- **Ograniczenie:** aliasy `rachunek` krótsze niż 26 cyfr nie mają HMAC,
  więc działają tylko w kreatorze (pełny numer w pamięci), nie w kolejce.
  Zapisuj aliasy rachunków jako pełny NRB.
- **Rotacja klucza** unieważnia zapisane `rachunek_hmac` — wymaga
  przeliczenia (poza zakresem). Brak klucza = dowody bez HMAC, import działa.

## 10. Radar Gmail — co zostało

- Zapis zobowiązań: `POST /api/v1/zobowiazania` (upsert po kontrahencie
  i dokumencie, z kwotą, terminem, sposobem i podpowiedzią kategorii oraz udziału).
- Status: `GET /api/v1/zobowiazania?status=oplacone`. Dla opłaconych zdejmij
  etykietę „Rachunki/Do zapłaty”.
- Dowód wpłaty z maila: `PATCH /api/v1/zobowiazania/:id {"status":"oplacone"}`.
  Transakcji nie tworzy — utworzy ją wyciąg, a parowanie nadal ją znajdzie.
- Uwierzytelnienie bez nadzoru: token zwykłego użytkownika (RLS) wymaga
  odświeżania. Alternatywą jest Supabase MCP z jawnym `household_id`, które
  omija RLS. Decyzja jest otwarta.

## 11. Faktury za gaz, wodę i ścieki (#300)

Migracja `supabase/migrations/20270102120000_media.sql`. Zapis faktury
(`media.zapisz_fakture`) to jedna operacja: `media.faktury`, `budzet.zobowiazania`
i `budzet.transakcje` albo nic. Id faktury i wydatku nadaje formularz, więc ponowienie
po zerwanym połączeniu uaktualnia ten sam komplet.

`zobowiazania.czeka_na_bank = true` znaczy: wydatek (`transakcja_id`) już jest, a wyciągu
jeszcze nie było. Nie zależy od `status`, bo radar może oznaczyć fakturę jako opłaconą
przed wyciągiem.

| Kolejność | Co się dzieje |
|---|---|
| wydatek → faktura | `media.kandydaci_wydatku` podpowiada wydatek, zapis łączy się z nim; kwota i data bez zmian |
| faktura → wyciąg | wiersz dołącza się do wydatku (`dolaczona`), wydatek dostaje datę z banku |
| wyciąg → faktura | jak pierwszy wiersz, ale wydatek jest od razu potwierdzony |

- **Ochrona jest w bazie.** `kolejka_zatwierdz` i `importuj_transakcje`, gdy dostaną „nową
  transakcję” z `zobowiazanie_id`, którego wydatek czeka na bank, dołączają się do niego.
  Działa to więc także dla starszej wersji aplikacji, `/api/v1` i skryptów.
- Płatność potwierdza tylko dowód z banku (`millennium`, `pko`, `revolut`, `csv`).
- Parowanie (`src/lib/parowanie.js`) łączy samo tylko przy zgodnej kwocie. Inna kwota,
  nieznany sprzedawca albo kilka faktur: „do weryfikacji”. Tak samo każdy wydatek z wyciągu
  w kwocie faktury, której wydatek czeka na bank (od 45 dni przed terminem do 90 po nim),
  bez względu na sprzedawcę. Wiersz nie jest wtedy zaznaczony,
  dopóki użytkownik nie wybierze wydatku albo „Dodaj jako nową”.
- `import_do_aplikacji.mjs` i `rozlicz_kolejke.mjs` nie wysyłają `zobowiazanie_id`, więc
  nie zauważą czekającego wydatku. Płatności za gaz, wodę i ścieki rozliczaj w aplikacji.
- `bez_banku: true` w zapisie faktury: gotówka albo płatność, która już była na wyciągu.
  Wydatek nie czeka wtedy na bank.
- Gdy faktura dostaje numer dokumentu, który zna już radar, przejmuje jego zobowiązanie.
- Kwotę wydatku potwierdzonego przez bank można zmienić tylko na tę z wyciągu.
- Wydatku potwierdzonego przez bank nie usuwa się razem z fakturą. Po rozłączeniu albo
  usunięciu samej faktury wydatek nadal czeka na bank.
