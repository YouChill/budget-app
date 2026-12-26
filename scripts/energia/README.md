# Moduł Prąd — import historii (#166) i synchronizacja (#167)

- **Co tydzień lub miesiąc:** [synchronizacja](#moduł-prąd-synchronizacja) (`python -m energia sync`).
- **Tylko przy pustej bazie:** [import historii](#instrukcja-krok-po-kroku-mac).

Jednorazowe załadowanie historii do schematu `energia`: licznik godzinowy
(eLicznik od 03.2022), pompa ciepła (Aquarea od 01.2023), odczyty miesięczne
2019 – 03.2022 i parametry (taryfy, faktury, inwestycja, ceny węgla, instalacja,
zmiany ustawień). Tych samych parserów używa `energia sync`.

> **Repo jest publiczne.** Pliki z danymi trzymaj wyłącznie w
> `scripts/energia/dane/` (cały katalog i pliki `*.csv`/`*.jsonl` w `scripts/energia/`
> są w `.gitignore`). W `tests/fixtures/` są tylko liczby syntetyczne.

## Moduł Prąd: synchronizacja

Jedno polecenie dociąga nowe dane z eLicznika Tauron, Aquarea Smart Cloud i Open-Meteo. Uruchamiasz je
ręcznie na Macu, np. raz w tygodniu lub miesiącu. W bazie musi już być historia licznika i pompy.

### Pierwsze uruchomienie

Idź po kolei i przejdź dalej dopiero, gdy krok się powiedzie. Kroki 4–6 łączą się z usługami, ale **niczego nie zapisują**.

1. **Przygotowanie Maca.** Zrób kroki [1. Repozytorium](#1-repozytorium), [2. Python](#2-python) i
   [3. Adres bazy i logowanie](#3-adres-bazy-i-logowanie) z instrukcji niżej. **Importu (kroki 4–7) nie rób**: historia
   licznika i pompy oraz pogoda od 2019 r. są już w bazie. Import jest potrzebny tylko przy pustej bazie.

2. **Biblioteki.** Jeśli środowisko masz z wcześniej, zaktualizuj je. W katalogu skryptu, z włączonym środowiskiem
   (ramka w [kroku 2](#2-python)):

   ```bash
   pip install -r requirements-lock.txt
   ```

3. **Hasła.** Skrypt pyta po kolei o Supabase, Tauron i Panasonic; samym Enterem pomijasz konto, którego nie
   zmieniasz. Hasła nie widać przy wpisywaniu.

   ```bash
   python -m energia setup
   ```

   - **Tauron:** login i hasło do [eLicznika](https://elicznik.tauron-dystrybucja.pl).
   - **Panasonic:** najlepiej osobne konto, któremu udostępnisz pompę w aplikacji Panasonic. Logowanie skryptu
     na Twoje główne konto może wylogować aplikację w telefonie.

4. **Próba: pogoda** (bez hasła do zewnętrznej usługi, sprawdza też połączenie z bazą):

   ```bash
   python -m energia sync --dry-run --zrodlo pogoda
   ```

   W linii „Zakres” początek powinien być 14 dni przed ostatnim dniem pogody w bazie. Kilka zmienionych dni jest w porządku.
   Jeśli zmieniona jest większość z pobranych dni, nie przechodź do pełnej synchronizacji (krok 7), tylko to zgłoś.
   Jeśli zobaczysz `brak współrzędnych domu`, [uzupełnij je](#współrzędne-domu) i powtórz ten krok.

5. **Próba: eLicznik. Tylko jedna.** Przy błędzie logowania **nie powtarzaj polecenia**: najpierw zaloguj się na stronie
   eLicznika w przeglądarce, bo Tauron może zablokować konto po kilku nieudanych próbach.

   ```bash
   python -m energia sync --dry-run --zrodlo elicznik
   ```

   Porównaj sumę z jednego miesiąca lub kilku dni ze stroną Taurona.

6. **Próba: pompa.**

   ```bash
   python -m energia sync --dry-run --zrodlo aquarea
   ```

   Sprawdź linię „Do zapisu (dry-run)”, a pod nią „zmienione dni pompy”:

   - `zmienione 0` albo zmieniony **tylko ostatni dzień z danymi** (jego datę podaje linia „Zakres”): w porządku. Ten dzień
     mógł być w imporcie niepełny.
   - zmienione są też wcześniejsze dni: nie przechodź do kroku 7, tylko zgłoś to razem z raportem (doby mogą być przesunięte).

7. **Pełna synchronizacja:**

   ```bash
   python -m energia sync
   ```

8. **Kontrola.** Uruchom to samo jeszcze raz. Przy każdym źródle powinno być `nowe 0, zmienione 0`:

   ```bash
   python -m energia sync
   ```

### Współrzędne domu

Potrzebne do pogody; do Open-Meteo trafiają zaokrąglone do ok. 1 km. Utwórz folder na dane i plik z parametrami (istniejącego
polecenie nie nadpisze), a potem go otwórz:

```bash
mkdir -p dane
```

```bash
cp -n parametry.example.toml dane/parametry.toml
```

```bash
open -e dane/parametry.toml
```

W sekcji `[inwestycja]` usuń znak `#` przed `szer_geo` i `dl_geo` i wpisz współrzędne. Jeśli plik jest świeżo skopiowany z szablonu,
usuń z niego wszystko poza linią `[inwestycja]` i tymi dwoma polami: pominięte pola nie zmienią się w bazie. Zapisz plik i wykonaj:

```bash
python import_historii.py --parametry dane/parametry.toml
```

### Synchronizacja

```bash
python -m energia sync
```

Raport z ekranu możesz też zapisać do pliku:

```bash
python -m energia sync --raport dane/raport_sync.txt
```

Z folderu `budget-app` działa również `npm run energia:sync` (bez włączania środowiska).

| Ostatnia linia | Kod | Co zrobić |
|---|---|---|
| `WYNIK: OK` | 0 | nic, dane są w bazie |
| `WYNIK: BŁĄD W ŹRÓDŁACH: …` | 1 | wymienione źródło zawiodło, pozostałe się zapisały; przyczyna jest w „Podsumowaniu” |
| `WYNIK: BŁĄD` | 2 lub 3 | przeczytaj linię „BŁĄD” wyżej (konfiguracja, logowanie do Supabase, przerwanie), popraw i powtórz |

Polecenie można powtarzać: drugie uruchomienie nie dodaje wierszy. Gdy nie ma linii `WYNIK`, skrypt nie
dobiegł do końca — uruchom go ponownie.

Sekcja „Braki w bazie” pokazuje dni bez danych z ostatnich 90 dni (albo z całego pobieranego zakresu, jeśli jest dłuższy) i gotowe polecenie do ponownej próby, np.:

```bash
python -m energia sync --zrodlo elicznik --od 2026-12-01
```

Wyjątek: luki w pogodzie uzupełniają się same przy każdym uruchomieniu, więc polecenie pojawia się tylko dla dni sprzed
początku zakresu pogody (niżej), o które synchronizacja sama nie pyta.

### Gdy pobieranie nie działa

Tauron i Panasonic nie udostępniają oficjalnego API, więc po zmianach na ich stronach pobieranie może przestać działać.

| Komunikat | Co zrobić |
|---|---|
| `logowanie do eLicznika nieudane` | zaloguj się w przeglądarce; jeśli działa, `python -m energia setup tauron`. Nie próbuj wiele razy pod rząd, Tauron może zablokować konto |
| `Tauron czasowo zablokował dostęp` | odczekaj kilka godzin |
| `logowanie do Panasonic nieudane` / `przerwane w nieznanym kroku` | zaloguj się tym kontem w aplikacji Panasonic, zaakceptuj regulamin; konto z kodem SMS (2FA) nie zadziała. Potem `python -m energia setup panasonic` |
| `konto Panasonic widzi 0 pomp` | udostępnij pompę temu kontu w aplikacji |
| `Brak danych logowania w pęku kluczy` | `python -m energia setup` |
| `brak biblioteki …` | `pip install -r requirements-lock.txt` |
| `Open-Meteo: limit zapytań (HTTP 429)` | spróbuj później, najdalej jutro; pozostałe źródła się zapisały |
| `brak współrzędnych domu` | [Współrzędne domu](#współrzędne-domu) |
| `nie oddał żadnych odczytów za: …` | reszta zakresu się zapisała; spróbuj później z `--od` i pierwszą z podanych dat |
| `wierszy z pustym statusem` | nic się nie zapisało; wyeksportuj dane ponownie albo zgłoś błąd |
| `CSV z innymi kolumnami` / `zamiast CSV` | użyj ręcznego pliku (niżej) i zgłoś błąd |

**Ręczny plik CSV.** Wyeksportuj dane ze strony eLicznika (CSV, godzinowo, wszystkie cztery rodzaje energii), utwórz
folder i przenieś do niego plik bez zmiany treści:

```bash
mkdir -p dane/wejscie
```

```bash
open dane/wejscie
```

```bash
python -m energia sync --zrodlo csv
```

Wczytany plik trafia do `dane/przetworzone/`, a błędny zostaje w `dane/wejscie/`. Zwykłe `energia sync` też sprawdza ten
folder. Dla pompy zadziała plik w formacie `aquarea_dzienne.csv`.

### Opcje i reguły

| Opcja | Znaczenie |
|---|---|
| `--dry-run` | loguje się i pobiera, ale nic nie zapisuje i nie przenosi plików |
| `--zrodlo` | jedno lub kilka z: `csv`, `elicznik`, `aquarea`, `pogoda` |
| `--od`, `--do` | własny zakres (RRRR-MM-DD); domyślnie ostatni dzień z danymi minus 3 dni, dla pogody 14 (wyjątki niżej) … wczoraj |
| `--raport` | raport także do pliku (nadpisuje poprzedni) |

- Reguły danych są te same co w imporcie ([niżej](#reguły-danych-166)); eLicznik i ręczny CSV czyta ten sam parser.
- **Lepsze dane zostają:** NULL i same zera nie nadpisują wartości w bazie, a szacunek nie nadpisuje odczytu.
  Prawdziwy odczyt nadpisuje szacunek i zdejmuje jego flagę, także nadaną z arkusza.
- Godzina, w której pobór i oddanie są zerem, a wartości po bilansowaniu są zerem albo ich nie ma, to brak odczytu (NULL):
  świeża doba bywa gotowa tylko częściowo. Import historii takie pojedyncze zera zostawia.
- Wiersze bez odczytu nie przesuwają początku zakresu, więc spóźnione dane dociągną się same.
- **Szacunki i braki w eLiczniku:** pobieranie cofa się do najstarszego szacunku lub brakującej godziny z ostatnich
  60 dni, żeby podmienić je na odczyt. Starsze tylko przez `--od`. Raport podaje w linii „Zakres”, skąd wynika data początku.
- eLicznik: jedno logowanie, okna po 31 dni. Brak kolumny lub wartości „Status” = błąd źródła, bez zapisu.
- Pogoda: domyślny model Open-Meteo, ten sam co w arkuszu (zapytanie bez parametru `models`). Ostatnie 14 dni jest
  pobierane ponownie, więc późniejsze korekty modelu i spóźnione dni wchodzą same; `zmienione` większe od zera przy pogodzie
  jest wtedy prawidłowe.
- Zakres pogody: od 1 stycznia roku z pola `data_uruchomienia` w `[inwestycja]` (bez niego: od
  początku danych licznika). Brakujący początek i luki w środku (np. po przerwanym
  uruchomieniu) uzupełniają się same: luki starsze niż 14 dni są pobierane osobno, po świeżych dniach,
  najwyżej 5 zapytaniami (bliskie luki razem). Dni między lukami zostają bez zmian.
  Jeśli dostawca nie ma starego dnia, raport mówi o tym osobno, a następne uruchomienia nadal o niego pytają (#212).
- Hasła, loginy i współrzędne są w raporcie zasłaniane. Raport zawiera Twoje zużycie, więc trzymaj go w `dane/`.

## Instrukcja krok po kroku (Mac)

Wszystko robisz w aplikacji **Terminal**. Wklejaj po jednym bloku, zatwierdzaj Enterem
i czekaj, aż znów pojawi się znak zachęty. Kolejność: kroki 1–5 jednorazowo, krok 6
(dry-run) aż do `WYNIK: OK`, potem krok 7 (import).

### 1. Repozytorium

Wpisz `cd` i spację, przeciągnij z Findera do Terminala folder `budget-app`, naciśnij Enter.
Jeśli nie masz jeszcze tego folderu, pobierz go (powstanie w bieżącym katalogu):

```bash
git clone https://github.com/YouChill/budget-app.git
```

i wejdź do niego jak wyżej. Potem przejdź na główną gałąź i pobierz najnowszą wersję:

```bash
git switch main
```

```bash
git pull
```

### 2. Python

Potrzebny jest Python 3.11 lub nowszy, a ten z macOS bywa starszy, dlatego instalujemy 3.12
przez [Homebrew](https://brew.sh/). Sprawdź, czy masz Homebrew:

```bash
brew --version
```

Jeśli widzisz `command not found`, zainstaluj Homebrew poleceniem ze strony
[brew.sh](https://brew.sh/) i wykonaj polecenia, które instalator wypisze na końcu
w „Next steps”. Następnie:

```bash
brew install python@3.12
```

Wejdź do katalogu skryptu (z folderu `budget-app`):

```bash
cd scripts/energia
```

Utwórz osobne środowisko Pythona, włącz je i zainstaluj biblioteki:

```bash
python3.12 -m venv .venv
```

```bash
source .venv/bin/activate
```

```bash
pip install -r requirements-lock.txt
```

Na początku wiersza widać teraz `(.venv)`.

> **Po otwarciu nowego okna Terminala** wejdź ponownie do katalogu: `cd`, spacja, przeciągnij
> folder `budget-app/scripts/energia`, Enter. Potem jeszcze raz `source .venv/bin/activate`.
> Instalacji nie powtarzasz.

### 3. Adres bazy i logowanie

Skrypt czyta adres i publiczny klucz Supabase z pliku `.env` w folderze `budget-app` (ten sam,
którego używa aplikacja uruchamiana lokalnie). Sprawdź, czy plik istnieje:

```bash
ls ../../.env
```

Jeśli jest, przejdź do logowania. Jeśli widzisz `No such file or directory`, utwórz go z szablonu:

```bash
cp ../../.env.example ../../.env
```

```bash
open -e ../../.env
```

Uzupełnij dwie pierwsze linie i zapisz plik (Cmd+S):

- `VITE_SUPABASE_URL` — [panel Supabase](https://supabase.com/dashboard) → projekt aplikacji → przycisk **Connect** → adres projektu (`https://….supabase.co`);
- `VITE_SUPABASE_ANON_KEY` — **Settings → API Keys** → klucz `anon` (albo *publishable*).
  **Nie** wklejaj klucza `service_role` ani *secret*.

Obie wartości są też w Vercel → projekt → *Settings → Environment Variables*, pod tymi samymi nazwami.

Zapisz w pęku kluczy macOS email i hasło, którymi logujesz się do aplikacji Budżet
(hasło nie pokazuje się przy wpisywaniu):

```bash
python -m energia setup supabase
```

Hasło nie trafia do `.env` ani do raportu. Zmiana hasła: to samo polecenie jeszcze raz.
Gdy macOS przy imporcie zapyta o dostęp Pythona do pęku kluczy, zezwól.

### 4. Pliki z danymi

Utwórz katalog na dane i otwórz go w Finderze:

```bash
mkdir -p dane/surowe
```

```bash
open dane
```

Trzy zakładki arkusza „Fotowoltaika i pompa ciepła” wyeksportuj **osobno**: otwórz zakładkę,
*Plik → Pobierz → Wartości rozdzielane przecinkami (.csv)* (pobiera się tylko otwarta zakładka),
przenieś plik z Pobranych do `dane` i zmień nazwę:

| Co | Nazwa pliku w `dane` |
|---|---|
| zakładka „Odczyty” | `arkusz_odczyty.csv` |
| zakładka „eLicznik dziennie” | `arkusz_elicznik_dziennie.csv` |
| zakładka „Aquarea” | `arkusz_aquarea.csv` |
| połączony plik godzinowy eLicznika | `elicznik_godzinowe_2022-2026.csv` |
| dzienne dane pompy | `aquarea_dzienne.csv` |
| surowe eksporty eLicznika `Dane_….csv` (jeśli je masz) | do podkatalogu `surowe`, bez zmiany nazw |

**Nie masz surowych eksportów?** Usuń z poleceń w krokach 6 i 7 całą linię `--elicznik-surowe …`.
Z tą linią i pustym katalogiem zsh wypisze `no matches found` i niczego nie uruchomi.

### 5. Parametry (taryfy, faktury, inwestycja…)

> Jeśli `dane/parametry.toml` jest już wypełniony, pomiń ten krok. Polecenie `cp -n` nie nadpisze istniejącego pliku.

```bash
cp -n parametry.example.toml dane/parametry.toml
```

```bash
open -e dane/parametry.toml
```

> **Taryfy, faktury i dziennik ustawień edytuje się w aplikacji.** Import z pliku dodaje tylko brakujące wpisy, a istniejących
> nie zmienia ([zasady](#ponowny-import-parametrów)). Inwestycję, instalację i ceny węgla zmienia się w pliku.

Przepisz liczby z arkusza według komentarzy w pliku i zapisz. Wartości w szablonie są
przykładowe — zastąp wszystkie, a niepotrzebne sekcje usuń. Import odrzuca plik, w którym zostały
wartości z szablonu (daty z 2000 r., numer `XX/0000/0000`, `…`, zerowe ceny lub współrzędne).

### 6. Dry-run: sprawdzenie bez zapisu

```bash
python import_historii.py --dry-run --raport dane/raport_dry_run.txt \
  --elicznik dane/elicznik_godzinowe_2022-2026.csv \
  --elicznik-surowe dane/surowe/Dane_*.csv \
  --szacunki-z-arkusza dane/arkusz_elicznik_dziennie.csv \
  --aquarea dane/aquarea_dzienne.csv \
  --arkusz-odczyty dane/arkusz_odczyty.csv \
  --parametry dane/parametry.toml \
  --porownaj-elicznik-dziennie dane/arkusz_elicznik_dziennie.csv \
  --porownaj-aquarea dane/arkusz_aquarea.csv
```

Nic nie jest zapisywane w bazie. Z `--parametry` skrypt loguje się, żeby porównać taryfy, faktury i dziennik z bazą. Raport widać na ekranie i w pliku `dane/raport_dry_run.txt`.
Patrz na **ostatnią linię**:

| Ostatnia linia | Co zrobić |
|---|---|
| `WYNIK: OK` | sprawdź jeszcze, czy wyżej jest „Adres i klucz anon Supabase: znalezione”, i przejdź do kroku 7; przy parametrach przejrzyj też linie `DODANIE` i `POMINIĘTO` |
| `WYNIK: … (parametrów nie porównano z bazą)` | brak adresu albo hasła; przyczyna jest w linii „UWAGA”, popraw ją i powtórz |
| `WYNIK: ROZBIEŻNOŚCI: N` | nie importuj; szukaj w raporcie „rozbieżności”, „ROZBIEŻNOŚĆ” i „BŁĘDNE DOBY” |
| `WYNIK: ZAPISANO MIMO ROZBIEŻNOŚCI: N` | tylko przy imporcie z `--dopusc-…`: dane są w bazie, rozbieżności opisane w raporcie |
| `WYNIK: BŁĄD` | przeczytaj linię powyżej (`BRAK PLIKU` albo `BŁĄD FORMATU` z nazwą pliku i numerem wiersza, `BŁĄD SUPABASE`), popraw i powtórz |

### 7. Import

To samo polecenie bez `--dry-run` i z osobnym plikiem raportu:

```bash
python import_historii.py --raport dane/raport_import.txt \
  --elicznik dane/elicznik_godzinowe_2022-2026.csv \
  --elicznik-surowe dane/surowe/Dane_*.csv \
  --szacunki-z-arkusza dane/arkusz_elicznik_dziennie.csv \
  --aquarea dane/aquarea_dzienne.csv \
  --arkusz-odczyty dane/arkusz_odczyty.csv \
  --parametry dane/parametry.toml \
  --porownaj-elicznik-dziennie dane/arkusz_elicznik_dziennie.csv \
  --porownaj-aquarea dane/arkusz_aquarea.csv
```

Skrypt najpierw powtarza kontrolę. Przy rozbieżnościach przerywa **przed logowaniem** i nic nie
zapisuje. Potem pokazuje postęp po każdej paczce, a na końcu liczbę wierszy w tabelach przed → po
i `WYNIK: OK`.

**Import się przerwał** (brak sieci, uśpiony Mac, Ctrl+C, zamknięte okno)? Skrypt wypisuje, co
zdążył zapisać. Usuń przyczynę i uruchom **to samo polecenie jeszcze raz**: istniejące wiersze są
aktualizowane (taryfy, faktury i dziennik: pomijane), a nie dodawane, więc nic się nie zdubluje. Gdy na końcu raportu nie ma linii
`WYNIK`, skrypt nie dobiegł do końca — też uruchom go ponownie.

### Najczęstsze komunikaty

| Komunikat | Co zrobić |
|---|---|
| `zsh: command not found: python` albo `No module named 'httpx'` | środowisko nie jest włączone: `source .venv/bin/activate` |
| `can't open file … import_historii.py` | jesteś w złym katalogu, patrz ramka w kroku 2 |
| `zsh: no matches found: dane/surowe/Dane_*.csv` | brak surowych eksportów, patrz krok 4 |
| `Brak adresu Supabase` / `wartości z szablonu` | uzupełnij `.env`, krok 3 |
| `Brak danych logowania w pęku kluczy` / `logowanie do Supabase nieudane` | `python -m energia setup` |
| `brak połączenia z Supabase` / `nie odpowiedział na czas` | sprawdź internet i uruchom to samo polecenie ponownie |
| `HTTP 406 … PGRST106` | schemat `energia` niewystawiony w Data API ([README główne](../../README.md) → „Schematy budzet i energia”) |

## Ponowny import parametrów

| Sekcja pliku | Gdzie się edytuje | Co robi import z istniejącym wierszem |
|---|---|---|
| `inwestycja`, `instalacja`, `ceny_wegla` | plik | aktualizuje |
| `taryfy`, `faktury`, `zmiany_ustawien` | aplikacja | nie zmienia; różnicę wypisuje jako `POMINIĘTO` z nazwami pól |

Przed zapisem raport porównuje trzy tabele z aplikacji z bazą. To samo bez zapisu:

```bash
python import_historii.py --parametry dane/parametry.toml --dry-run
```

- **Sprawdź linie `DODANIE`.** Import nie odróżni wpisu brakującego od usuniętego w aplikacji albo takiego, któremu
  zmieniono tam datę lub numer: doda go jeszcze raz. Takie wpisy usuń z pliku.
- Taryfa, której okres nachodzi na inną w bazie, jest pomijana z uwagą, także z przełącznikiem niżej. Okresy nachodzące na siebie
  w samym pliku (np. poprzednia taryfa bez `do`) to `BŁĄD FORMATU`.
- `--nadpisz-parametry` zmienia istniejące wiersze na wartości z pliku, czyli **cofa zmiany z aplikacji**. Pól, których
  nie ma w pliku, nie czyści. Najpierw obejrzyj linie `NADPISANIE`:

```bash
python import_historii.py --parametry dane/parametry.toml --nadpisz-parametry --dry-run
```

## Opcje i raport

| Parametr | Źródło | Tabela |
|---|---|---|
| `--elicznik-surowe` (kilka plików, mogą się nakładać) | surowe eksporty eLicznika `Dane_*.csv` (`Data; Strefa; Wartość ;Rodzaj;Status;`) | `licznik_godzinowy` — wartości i flaga `szacunek` |
| `--elicznik` | połączony plik godzinowy (cała historia od 19.03.2022) | `licznik_godzinowy` — razem z `--elicznik-surowe`: surowe mają pierwszeństwo dla godzin, które obejmują |
| `--szacunki-z-arkusza` | zakładka „eLicznik dziennie”, kolumna „Godzin szacowanych przez Tauron (CBP)” | `licznik_godzinowy` — flaga `szacunek` dla godzin bez surowego eksportu |
| `--aquarea` (+ `--aquarea-do`, domyślnie wczoraj) | `aquarea_dzienne.csv` (kolumna temperatury wymagana) | `pompa_dzienna` |
| `--arkusz-odczyty` | zakładka „Odczyty” | `odczyty_miesieczne` (do `--odczyty-do`, domyślnie 2022-03) |
| `--parametry` | `dane/parametry.toml` | `inwestycja`, `taryfy`, `faktury`, `ceny_wegla`, `instalacja`, `zmiany_ustawien` |
| `--porownaj-elicznik-dziennie` | zakładka „eLicznik dziennie” | tylko porównanie |
| `--porownaj-aquarea` | zakładka „Aquarea” (tylko tabela miesięcy, tabela sezonów pod nią pomijana) | tylko porównanie |
| `--raport` | — | raport także do pliku (nadpisuje poprzedni) |
| `--nadpisz-parametry` | `--parametry` | nadpisuje istniejące `taryfy`, `faktury`, `zmiany_ustawien` ([zasady](#ponowny-import-parametrów)) |
| `--dopusc-rozbieznosci`, `--dopusc-bledne-doby` | — | świadomy zapis mimo rozbieżności / z pominięciem nieprzeliczalnych dób |

Kody wyjścia: `0` w porządku, `1` rozbieżności (w dry-runie także nieprzeliczalne doby),
`2` zły plik, argumenty albo nieprzeliczalne doby przy imporcie, `3` konfiguracja, Supabase, sieć
lub przerwanie. Przy `1` i `2` nic nie jest zapisywane.

Raport pokazuje: sumy miesięczne poboru i oddania (przed i po bilansowaniu), godziny z szacunkiem
i bez odczytu (NULL), dziury, doby pominięte (nieprzeliczalne godziny), doby wyzerowane regułami,
doby o identycznym profilu (podejrzenie szacunku), scalanie z surowymi eksportami, sumy pompy,
przerwy chmury, podejrzane zera i dni bez temperatury, sumy roczne odczytów i kontrolę
autokonsumpcji, a na końcu porównanie z arkuszem (tolerancja 0,1 kWh/dzień; zakładka „Aquarea” —
1 kWh/miesiąc, bo ma liczby całkowite).

| Kategoria w porównaniu | Co obejmuje |
|---|---|
| rozbieżności (blokują import) | wszystko poza dwiema kategoriami niżej, m.in. import 0 przy pustym arkuszu, import NULL przy wartości w arkuszu, dzień lub miesiąc tylko po jednej stronie; także kolumna arkusza pusta w ponad 5% dni (miesięcy), dla których import ma wartość ≠ 0 |
| import ma więcej niż arkusz | (a) komórka w arkuszu pusta, a import ma wartość ≠ 0; (b) jesienna doba 25 h, w której surowy eksport dodał godzinę 02:00–03:00 CEST zgubioną w połączonym pliku, a różnica równa się wartości tej godziny (± 0,1 kWh) |
| oczekiwane (tylko „eLicznik dziennie”) | import NULL nadany regułą (patrz „Reguły danych”), w arkuszu 0 |

Rozbieżnością jest też scalanie, w którym surowe eksporty zmieniły ponad 5% godzin wspólnych
z plikiem połączonym: to znak przesunięcia godzin w dobie.

Godziny (potwierdzone na plikach 2026-12-09): surowe eksporty — etykieta `1:00…24:00` = koniec
godziny lokalnej; połączony plik — `godzina_od` 0–23 = początek godziny (`--elicznik-godzina`,
domyślnie `poczatek`). Połączony plik jesienią ma tylko 24 wiersze: pojedyncze `2` to czas
zimowy, godzina 02:00–03:00 czasu letniego jest zgubiona — raport pokazuje ją jako dziurę
i „dobę niepełną”; surowy eksport z tego dnia ją uzupełnia.

Zapis idzie jako zalogowany użytkownik przez RLS (bez klucza service role). Upsert po kluczu
naturalnym; taryfy, faktury i dziennik: tylko brakujące wiersze (`ON CONFLICT DO NOTHING`), więc wpis dodany
w aplikacji w trakcie importu też zostaje. Klucz faktury bez numeru: typ, data wystawienia i okres.

## Reguły danych (#166)

- `od` = początek godziny (UTC w bazie), doby 23/25 h przy zmianie czasu: kompletna
  doba liczona pozycyjnie, niekompletna — wg etykiety (godzina podwójna: najpierw czas
  letni, potem zimowy).
- NULL ≠ 0: pusta komórka = NULL; wartości po bilansowaniu przed 1.04.2022 → NULL;
  doba z poborem i oddaniem = 0 przy bilansie > 0 → pobór i oddanie NULL.
- Doba samych zer: pobór, oddanie i obie wartości po bilansowaniu = 0 w każdej godzinie →
  wszystkie cztery NULL (dom nie zużywa zera przez dobę, to brak odczytu). Tylko pełne doby
  (23/24/25 h) od 1.04.2022; pojedyncze godziny z zerami zostają 0.
- Surowe eksporty: deduplikacja po (godzina, rodzaj); odczyt wygrywa z szacunkiem,
  przy równym statusie nowszy plik (mtime); różne wartości tej samej godziny w kilku plikach
  są liczone w raporcie. Brak wiersza danego rodzaju (np. po bilansowaniu przed 1.04.2022) = NULL.
- **Szacunek = status inny niż `licznik`** (`--status-odczytu`). Próbki zawierały tylko
  `licznik` — założenie do potwierdzenia; raport wypisuje wszystkie statusy z liczbą wierszy.
- Szacunek dla godzin **bez surowego eksportu** (`--szacunki-z-arkusza`): arkusz podaje tylko
  liczbę godzin szacowanych na dobę (całkowitą, 0–25), nie wiadomo których, więc każda liczba > 0 oznacza całą
  dobę. Doby z liczbą mniejszą niż liczba godzin w imporcie raport wypisuje jako „częściowe”:
  liczba z arkusza i liczba godzin faktycznie oznaczonych. Godziny z surowych eksportów zachowują status z eksportu.
  Doby z szacunkiem w arkuszu, których nie ma w imporcie, są wypisane w raporcie. Bez tej
  opcji godziny spoza surowych eksportów mają `szacunek = false`.
- Aquarea: wiersze przed 25.01.2023 pomijane; dni po ostatnim dniu z danymi i po `--aquarea-do`
  (plik sięga w przyszłość) pomijane.
- Aquarea, przerwa w chmurze: same zera i pusta temperatura → NULL, niezależnie od miesiąca.
  Same zera z temperaturą w dniu bezpośrednio przed przerwą albo po niej → też NULL
  (temperatura zostaje). Zera z temperaturą bez przyległej przerwy zostają 0 i są
  wypisane w raporcie jako podejrzane.

## Testy

```bash
pip install -r requirements-dev.txt
```

```bash
python -m pytest
```

`tests/test_parametry_baza.py` działa na atrapie w pamięci. Te same scenariusze idą na prawdziwym PostgREST, gdy ustawisz
`TEST_POSTGREST_URL` (tylko localhost; baza po `migration/tests/014_seed.sql` i migracjach, testy kasują jej tabele)
i `TEST_POSTGREST_JWT` (rola `authenticated`, użytkownik A z seeda). W CI ta część jest pomijana.

## Ustalenia i założenia

- Format surowego eksportu (F2) i `aquarea_dzienne.csv` (F3) — potwierdzone na próbkach 2026-12-09.
- Tekst statusu szacunku w surowych eksportach — w próbkach tylko `licznik`.
- Format połączonego `elicznik_godzinowe_2022-2026.csv` (F1) — potwierdzony 2026-12-09.
- Odczyty miesięczne do 2022-03 włącznie, licznik godzinowy w modelu zwrotu (#169) od 2022-04 —
  ustalone przez właściciela 2026-12-09.
- `aquarea_surowe.jsonl` — nieużywany (wystarcza CSV).
