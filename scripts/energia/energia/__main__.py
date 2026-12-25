"""python -m energia setup — hasła do pęku kluczy; python -m energia sync — synchronizacja."""
import sys

if sys.version_info < (3, 11):
    sys.exit(f"Wymagany Python ≥ 3.11 (jest {sys.version.split()[0]}) — README: brew install python@3.12")

from .konfiguracja import KONTA, setup  # noqa: E402

UZYCIE = f"""Użycie:
  python -m energia setup [{' | '.join(KONTA)}]   hasła do pęku kluczy
  python -m energia sync [--dry-run]                 synchronizacja (opcje: sync --help)
Import historii: python import_historii.py --help"""


def main(argv: list[str]) -> int:
    polecenie, reszta = (argv[0], argv[1:]) if argv else (None, [])
    if polecenie == "setup" and all(k in KONTA for k in reszta):
        setup(reszta)
        return 0
    if polecenie == "sync":
        from .sync import main as sync
        return sync(reszta)
    print(f"{UZYCIE}\n\nWYNIK: BŁĄD")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
