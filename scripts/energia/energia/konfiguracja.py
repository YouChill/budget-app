"""Konfiguracja połączenia: URL i klucz anon (publiczne) z env lub `.env`,
email i hasło Supabase wyłącznie z pęku kluczy (keyring) — nigdy z plików.
"""
from __future__ import annotations

import os
from pathlib import Path

USLUGA = "budget-app-energia"
KLUCZ_EMAIL = "supabase_email"
KLUCZ_HASLO = "supabase_haslo"
KONTA = {  # konto → (opis przy pytaniu o login, klucz loginu, klucz hasła)
    "supabase": ("Email użytkownika aplikacji Budżet (Supabase)", KLUCZ_EMAIL, KLUCZ_HASLO),
    "tauron": ("Login do eLicznika Tauron", "tauron_login", "tauron_haslo"),
    "panasonic": ("Email konta Panasonic (Aquarea Smart Cloud)", "panasonic_login", "panasonic_haslo"),
}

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


def dane_logowania(konto: str = "supabase") -> tuple[str, str]:
    _, klucz_loginu, klucz_hasla = KONTA[konto]
    import keyring
    import keyring.errors
    try:
        email = keyring.get_password(USLUGA, klucz_loginu)
        haslo = keyring.get_password(USLUGA, klucz_hasla)
    except keyring.errors.KeyringError as e:
        raise SystemExit(f"Nie da się odczytać pęku kluczy ({e}) — odblokuj go i zezwól Pythonowi na dostęp.") from e
    if not email or not haslo:
        raise SystemExit(f"Brak danych logowania w pęku kluczy ({konto}) — uruchom: python -m energia setup {konto}")
    return email, haslo


def setup(konta: list[str] | None = None) -> None:
    """Loginy i hasła do pęku kluczy. Pusty login = konto pominięte (zostaje to, co było)."""
    import getpass
    import keyring
    import keyring.errors
    for konto in konta or list(KONTA):
        opis, klucz_loginu, klucz_hasla = KONTA[konto]
        login = input(f"{opis} [Enter = pomiń]: ").strip()
        if not login:
            print("  pominięto")
            continue
        haslo = getpass.getpass("  Hasło (nie jest wyświetlane): ")
        if not haslo:
            raise SystemExit("Przerwano — puste hasło. Tego konta nie zapisano.")
        try:
            keyring.set_password(USLUGA, klucz_loginu, login)
            keyring.set_password(USLUGA, klucz_hasla, haslo)
        except keyring.errors.KeyringError as e:
            raise SystemExit(f"Nie da się zapisać w pęku kluczy ({type(e).__name__}) — odblokuj go i powtórz.") from e
        print(f"  zapisano w pęku kluczy (usługa „{USLUGA}”)")
