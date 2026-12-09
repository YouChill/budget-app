# Moduł Prąd — import historii (#166) — STAN PRACY (wstrzymane)

Praca wstrzymana na prośbę orkiestratora do czasu dostarczenia próbek formatów.

## Zrobione
- Migracja `supabase/migrations/20261209140000_energia_odczyty_miesieczne.sql`:
  tabela `energia.odczyty_miesieczne` (PK `household_id, miesiac` = 1. dzień miesiąca;
  `pobor_kwh`, `produkcja_kwh`, `oddanie_kwh` numeric(9,1) ≥ 0, NULL = brak odczytu; `uwagi`,
  `zaktualizowano` z triggerem), RLS z `(select auth.uid())`, polityki TO authenticated,
  jawne GRANT; test, rollback i test po rollbacku. `run_sql_tests.sh` zielone lokalnie (PG 16).
- `.gitignore`: `scripts/energia/dane/`, `*.csv`/`*.jsonl` w `scripts/energia/` (poza `tests/fixtures/`), `.venv/`.

## Decyzje przyjęte
- D1 (właściciel): parametry (taryfy, faktury, inwestycja, ceny węgla, instalacja, zmiany ustawień)
  z `parametry.example.toml` (szablon w repo, wypełniona kopia w `dane/`), import przez REST
  jako zalogowany użytkownik (RLS).
- Drobne (do wypisania w PR): httpx + PostgREST (`Prefer: resolution=merge-duplicates`,
  `Content-Profile: energia`); URL i anon key z env/`.env` (VITE_*), email+hasło Supabase z keyring;
  duplikaty (godzina, rodzaj) w surowych eksportach: wygrywa odczyt nie-szacunkowy, przy równym
  statusie nowszy plik; `szacunek` = pobór lub oddanie ze statusem szacunku.

## Do zrobienia
Parsery (eLicznik CSV + surowe ze statusem, Aquarea, arkusz), konwersja czasu (Europe/Warsaw,
doby 23/25 h), reguły NULL ≠ 0, klient Supabase (logowanie, upsert wsadowy), `--dry-run`
z raportem (sumy miesięczne, dziury, szacunki, porównanie z arkuszem), import parametrów (D1),
testy pytest + job CI, instrukcja uruchomienia na Macu (venv, keyring).

## Otwarte pytania
- **F1** `elicznik_godzinowe_2022-2026.csv`: `godzina_od` to początek (0–23) czy koniec (1–24)?
  Format wartości, format `data`, separator dziesiętny, wygląd dni zmiany czasu (23/25 wierszy,
  powtórzona etykieta czy numeracja 1–25).
- **F2** Surowe eksporty eLicznika: nagłówek, wartości `Rodzaj` i `Status` (dokładny tekst szacunku),
  format daty/godziny.
- **F3** `aquarea_dzienne.csv`: nagłówek, jednostki, separator; czy `aquarea_surowe.jsonl` jest potrzebny.
- **F4** Arkusz, odczyty 2019–2022: nagłówek; miesięczne ilości kWh czy stany licznika (narastające)?
  Źródło produkcji. Nagłówki zakładek „eLicznik dziennie” i „Aquarea” (do porównania sum).
- **Faktury bez numeru**: sposób idempotencji importu — czeka na decyzję właściciela.
