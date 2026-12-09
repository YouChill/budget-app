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
python3 -m venv .venv               # Python ≥ 3.11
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
| `--elicznik` + `--elicznik-godzina koniec\|poczatek` | `elicznik_godzinowe_2022-2026.csv` | `licznik_godzinowy` |
| `--elicznik-surowe` (kilka plików) | surowe eksporty eLicznika z kolumną `Status` | flaga `szacunek` |
| `--aquarea` | `aquarea_dzienne.csv` | `pompa_dzienna` |
| `--arkusz-odczyty` | zakładka „Odczyty” → *Plik → Pobierz → CSV* | `odczyty_miesieczne` (do `--odczyty-do`, domyślnie 2022-03) |
| `--parametry` | `dane/parametry.toml` (kopia `parametry.example.toml`) | `inwestycja`, `taryfy`, `faktury`, `ceny_wegla`, `instalacja`, `zmiany_ustawien` |
| `--porownaj-elicznik-dziennie` | zakładka „eLicznik dziennie” (CSV) | tylko porównanie |
| `--porownaj-aquarea` | zakładka „Aquarea” (CSV) | tylko porównanie |

```bash
cp parametry.example.toml dane/parametry.toml   # i wypełnij liczbami z arkusza
```

## Najpierw dry-run (bez logowania i zapisu)

```bash
python import_historii.py --dry-run \
  --elicznik dane/elicznik_godzinowe_2022-2026.csv --elicznik-godzina koniec \
  --elicznik-surowe dane/surowe/*.csv \
  --aquarea dane/aquarea_dzienne.csv \
  --arkusz-odczyty dane/arkusz_odczyty.csv \
  --parametry dane/parametry.toml \
  --porownaj-elicznik-dziennie dane/arkusz_elicznik_dziennie.csv \
  --porownaj-aquarea dane/arkusz_aquarea.csv | tee dane/raport_dry_run.txt
```

Raport pokazuje: sumy miesięczne poboru/oddania (przed i po bilansowaniu), liczbę
godzin z szacunkiem i bez odczytu (NULL), dziury w danych, doby pominięte
(nieprzeliczalne godziny), doby wyzerowane regułą „pobór i oddanie = 0 przy
bilansie > 0”, doby o identycznym profilu (podejrzenie szacunku), sumy pompy,
przerwy chmury i podejrzane zera, sumy roczne odczytów i kontrolę autokonsumpcji,
a na końcu **rozbieżności z arkuszem** (tolerancja 0,1 kWh/dzień; zakładka
Aquarea — 1 kWh/miesiąc, bo ma liczby całkowite). Kod wyjścia 1 = są rozbieżności
albo błędne doby.

`--elicznik-godzina`: `koniec`, jeśli etykieta to koniec godziny (1–24, „1:00” = 00:00–01:00),
`poczatek`, jeśli 0–23. Zła wartość zwykle daje błędne doby albo rozbieżności z arkuszem
przesunięte o godzinę.

## Import

To samo polecenie bez `--dry-run`. Na końcu liczba wierszy w każdej tabeli przed → po.
**Drugie uruchomienie nie zmienia liczby wierszy** (upsert po kluczu naturalnym;
faktury bez numeru: wyszukanie po typie, dacie wystawienia i okresie → aktualizacja
albo dodanie). Doby nieprzeliczalne blokują zapis (`--dopusc-bledne-doby` pomija je świadomie).

Błędy:
- `logowanie do Supabase nieudane` → `python -m energia setup`;
- `BŁĄD FORMATU …:wiersz` → plik ma inny nagłówek/format niż oczekiwany (patrz niżej);
- `HTTP 404 … schema` → schemat `energia` niewystawiony w Data API (README główne → „Schematy budzet i energia”).

## Reguły danych (#166)

- `od` = początek godziny (UTC w bazie), doby 23/25 h przy zmianie czasu: kompletna
  doba liczona pozycyjnie, niekompletna — wg etykiety (godzina podwójna: najpierw czas
  letni, potem zimowy).
- NULL ≠ 0: pusta komórka = NULL; wartości po bilansowaniu przed 1.04.2022 → NULL;
  doba z poborem i oddaniem = 0 przy bilansie > 0 → pobór i oddanie NULL.
- Surowe eksporty: deduplikacja po (godzina, rodzaj); odczyt wygrywa z szacunkiem,
  przy równym statusie nowszy plik. Szacunek = status pasujący do `--szacunek-wzorzec`
  (domyślnie `szac|cbp`).
- Aquarea: wiersze przed 25.01.2023 pomijane; zera w przerwie chmury 27.01–03.02.2024 → NULL.

## Testy

```bash
pip install -r requirements-dev.txt
python -m pytest
```

## Otwarte pytania (formaty plików lokalnych — do potwierdzenia na próbkach)

Parsery F1–F3 są napisane na założeniach poniżej, z testami na obu semantykach godzin.

- **F1** `elicznik_godzinowe_2022-2026.csv`: `godzina_od` — początek (0–23) czy koniec (1–24)?
  Format godziny i daty, separator dziesiętny, zapis dób zmiany czasu.
- **F2** surowe eksporty: nagłówek (zakładany `Data;Wartość kWh;Rodzaj;Status`, `Data` = „data godzina”),
  wartości `Rodzaj` i dokładny tekst statusu szacunku, semantyka godziny.
- **F3** `aquarea_dzienne.csv`: nagłówek (kolumny rozpoznawane po nazwach: data, ogrzewanie, CWU,
  opcjonalnie chłodzenie i temperatura), czy potrzebny jest też `aquarea_surowe.jsonl`.
