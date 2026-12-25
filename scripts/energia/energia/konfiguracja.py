"""Konfiguracja połączenia: URL i klucz anon (publiczne) z env lub `.env`,
email i hasło Supabase wyłącznie z pęku kluczy (keyring) — nigdy z plików.
"""
from __future__ import annotations

import os
from pathlib import Path

USLUGA = "budget-app-energia"
KLUCZ_EMAIL = "supabase_email"
KLUCZ_HASLO = "supabase_haslo"

KORZEN_REPO = Path(__file__).resolve().parents[3]


def _env_z_pliku(sciezka: Path) -> dict[str, str]:
    wynik: dict[str, str] = {}
    if not sciezka.is_file():
        return wynik
    for linia in sciezka.read_text(encoding="utf-8").splitlines():
        linia = linia.strip()
        if not linia or linia.startswith("#") or "=" not in linia:
            continue
        k, v = linia.split("=", 1)
        wynik[k.strip()] = v.strip().strip('"').strip("'")
    return wynik


def adres_i_klucz(env: dict[str, str] | None = None, plik_env: Path | None = None) -> tuple[str, str]:
    """SUPABASE_URL / SUPABASE_ANON_KEY z env, inaczej VITE_* z env lub `.env` repo.
    Hasła NIE są czytane z .env."""
    env = dict(os.environ if env is None else env)
    plik = _env_z_pliku(plik_env or KORZEN_REPO / ".env")
    def wez(*nazwy):
        for n in nazwy:
            if env.get(n):
                return env[n]
        for n in nazwy:
            if plik.get(n):
                return plik[n]
        return None
    url = wez("SUPABASE_URL", "VITE_SUPABASE_URL")
    klucz = wez("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY")
    if url and "twoj-projekt" in url or klucz == "twoj-anon-key":
        raise SystemExit(f"W pliku {plik_env or KORZEN_REPO / '.env'} są wartości z szablonu .env.example — "
                         "wpisz prawdziwy adres i klucz anon.")
    if not url or not klucz:
        raise SystemExit("Brak adresu Supabase: ustaw SUPABASE_URL i SUPABASE_ANON_KEY "
                         "(albo VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY w .env w korzeniu repo).")
    return url, klucz


def dane_logowania() -> tuple[str, str]:
    import keyring
    import keyring.errors
    try:
        email = keyring.get_password(USLUGA, KLUCZ_EMAIL)
        haslo = keyring.get_password(USLUGA, KLUCZ_HASLO)
    except keyring.errors.KeyringError as e:
        raise SystemExit(f"Nie da się odczytać pęku kluczy ({e}) — odblokuj go i zezwól Pythonowi na dostęp.") from e
    if not email or not haslo:
        raise SystemExit("Brak danych logowania w pęku kluczy — uruchom: python -m energia setup")
    return email, haslo


def setup() -> None:
    """Jednorazowo: email i hasło użytkownika aplikacji do pęku kluczy (#167 dopisze Tauron/Panasonic)."""
    import getpass
    import keyring
    email = input("Email użytkownika aplikacji (Supabase): ").strip()
    haslo = getpass.getpass("Hasło (nie jest wyświetlane): ")
    if not email or not haslo:
        raise SystemExit("Przerwano — puste pole.")
    keyring.set_password(USLUGA, KLUCZ_EMAIL, email)
    keyring.set_password(USLUGA, KLUCZ_HASLO, haslo)
    print(f"Zapisano w pęku kluczy (usługa „{USLUGA}”).")
