# Moduł Prąd — import historii (#166)

Jednorazowe załadowanie historii do schematu `energia`: licznik godzinowy
(eLicznik od 03.2022), pompa ciepła (Aquarea od 01.2023), odczyty miesięczne
2019 – 03.2022 i parametry (taryfy, faktury, inwestycja, ceny węgla, instalacja,
zmiany ustawień). Te same parsery wykorzysta `energia sync` (#167) w ścieżce
awaryjnej CSV.

> **Repo jest publiczne.** Pliki z danymi trzymaj wyłącznie w
> `scripts/energia/dane/` (cały katalog i pliki `*.csv`/`*.jsonl` w `scripts/energia/`
> są w `.gitignore`). W `tests/fixtures/` są tylko liczby syntetyczne.

## Instalacja (Mac, jednorazowo)

```bash
cd scripts/energia
python3 --version                   # wymagany ≥ 3.11; systemowy Python macOS bywa starszy:
# brew install python@3.12 && python3.12 -m venv .venv
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m energia setup             # email i hasło użytkownika aplikacji → pęk kluczy macOS
```

- Hasło trafia do pęku kluczy (usługa `budget-app-energia`), **nie** do `.env` ani logów.
  Zmiana hasła: ponownie `python -m energia setup`; podgląd/usunięcie: aplikacja *Dostęp do pęku kluczy*.
- Adres i klucz anon (publiczne, te same co we froncie): `VITE_SUPABASE_URL` i
  `VITE_SUPABASE_ANON_KEY` z `.env` w korzeniu repo albo zmienne `SUPABASE_URL` / `SUPABASE_ANON_KEY`.
- Zapis idzie jako zalogowany użytkownik przez RLS — klucz service role nie jest potrzebny.

## Pliki wejściowe (w `dane/`)

| Parametr | Plik | Tabela |
|---|---|---|
| `--elicznik-surowe` (kilka plików, mogą się nakładać) | surowe eksporty eLicznika `Dane_*.csv` (`Data; Strefa; Wartość ;Rodzaj;Status;`) | `licznik_godzinowy` — wartości i flaga `szacunek` |
| `--elicznik` | połączony `elicznik_godzinowe_2022-2026.csv` (cała historia od 19.03.2022) | `licznik_godzinowy` — razem z `--elicznik-surowe`: surowe mają pierwszeństwo dla godzin, które obejmują |
| `--szacunki-z-arkusza` | zakładka „eLicznik dziennie” (CSV, kolumna „Godzin szacowanych przez Tauron (CBP)”) | `licznik_godzinowy` — flaga `szacunek` dla godzin bez surowego eksportu |
| `--aquarea` (+ `--aquarea-do`, domyślnie wczoraj) | `aquarea_dzienne.csv` | `pompa_dzienna` |
| `--arkusz-odczyty` | zakładka „Odczyty” → *Plik → Pobierz → CSV* | `odczyty_miesieczne` (do `--odczyty-do`, domyślnie 2022-03) |
| `--parametry` | `dane/parametry.toml` (kopia `parametry.example.toml`) | `inwestycja`, `taryfy`, `faktury`, `ceny_wegla`, `instalacja`, `zmiany_ustawien` |
| `--porownaj-elicznik-dziennie` | zakładka „eLicznik dziennie” (CSV) | tylko porównanie |
| `--porownaj-aquarea` | zakładka „Aquarea” (CSV; czytana tylko tabela miesięcy, tabela sezonów pod nią pomijana) | tylko porównanie |

```bash
mkdir -p dane/surowe                              # tu surowe eksporty Dane_*.csv
cp parametry.example.toml dane/parametry.toml   # i wypełnij liczbami z arkusza
```

## Najpierw dry-run (bez logowania i zapisu)

```bash
python import_historii.py --dry-run \
  --elicznik dane/elicznik_godzinowe_2022-2026.csv \
  --elicznik-surowe dane/surowe/Dane_*.csv \
  --szacunki-z-arkusza dane/arkusz_elicznik_dziennie.csv \
  --aquarea dane/aquarea_dzienne.csv \
  --arkusz-odczyty dane/arkusz_odczyty.csv \
  --parametry dane/parametry.toml \
  --porownaj-elicznik-dziennie dane/arkusz_elicznik_dziennie.csv \
  --porownaj-aquarea dane/arkusz_aquarea.csv | tee dane/raport_dry_run.txt
```

Raport pokazuje: sumy miesięczne poboru/oddania (przed i po bilansowaniu), liczbę
godzin z szacunkiem i bez odczytu (NULL), dziury w danych, doby pominięte
(nieprzeliczalne godziny), doby wyzerowane regułą „pobór i oddanie = 0 przy
bilansie > 0”, doby samych zer, doby o identycznym profilu (podejrzenie szacunku),
sumy pompy, przerwy chmury i podejrzane zera, sumy roczne odczytów i kontrolę
autokonsumpcji, a na końcu **porównanie z arkuszem** (tolerancja 0,1 kWh/dzień;
zakładka Aquarea — 1 kWh/miesiąc, bo ma liczby całkowite).

Różnice z arkuszem są w trzech kategoriach; kod wyjścia 1 = są **rozbieżności**
albo błędne doby, dwie pozostałe na niego nie wpływają:

| Kategoria | Co obejmuje |
|---|---|
| rozbieżności | wszystko poza dwiema kategoriami niżej, m.in. import 0 przy pustym arkuszu, import NULL przy wartości w arkuszu, dzień lub miesiąc tylko po jednej stronie |
| import ma więcej niż arkusz | (a) komórka w arkuszu pusta, a import ma wartość ≠ 0; (b) jesienna doba 25 h, w której surowy eksport dodał godzinę 02:00–03:00 CEST zgubioną w połączonym pliku, a różnica równa się wartości tej godziny (± 0,1 kWh) |
| oczekiwane (tylko „eLicznik dziennie”) | import NULL nadany regułą (patrz „Reguły danych”), w arkuszu 0 |

Godziny (potwierdzone na plikach 2026-12-09): surowe eksporty — etykieta `1:00…24:00` = koniec
godziny lokalnej; połączony plik — `godzina_od` 0–23 = początek godziny (`--elicznik-godzina`,
domyślnie `poczatek`). Połączony plik jesienią ma tylko 24 wiersze: pojedyncze `2` to czas
zimowy, godzina 02:00–03:00 czasu letniego jest zgubiona — raport pokazuje ją jako dziurę
i „dobę niepełną”; surowy eksport z tego dnia ją uzupełnia.

## Import

To samo polecenie bez `--dry-run`. Na końcu liczba wierszy w każdej tabeli przed → po.
**Drugie uruchomienie nie zmienia liczby wierszy** (upsert po kluczu naturalnym;
faktury bez numeru: wyszukanie po typie, dacie wystawienia i okresie → aktualizacja
albo dodanie). Doby nieprzeliczalne blokują zapis (`--dopusc-bledne-doby` pomija je świadomie).

Błędy:
- `logowanie do Supabase nieudane` → `python -m energia setup`;
- `BŁĄD FORMATU …:wiersz` → plik ma inny nagłówek/format niż oczekiwany (patrz niżej);
- `HTTP 406 … PGRST106` → schemat `energia` niewystawiony w Data API (README główne → „Schematy budzet i energia”).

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
  liczbę godzin szacowanych na dobę, nie wiadomo których, więc każda liczba > 0 oznacza całą
  dobę. Doby z liczbą mniejszą niż liczba godzin w imporcie raport wypisuje jako „oznaczone
  z nadmiarem”, z liczbą z arkusza. Godziny z surowych eksportów zachowują status z eksportu.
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
python -m pytest
```

## Ustalenia i założenia

- Format surowego eksportu (F2) i `aquarea_dzienne.csv` (F3) — potwierdzone na próbkach 2026-12-09.
- Tekst statusu szacunku w surowych eksportach — w próbkach tylko `licznik`.
- Format połączonego `elicznik_godzinowe_2022-2026.csv` (F1) — potwierdzony 2026-12-09.
- Odczyty miesięczne do 2022-03 włącznie, licznik godzinowy w modelu zwrotu (#169) od 2022-04 —
  ustalone przez właściciela 2026-12-09.
- `aquarea_surowe.jsonl` — nieużywany (wystarcza CSV).
