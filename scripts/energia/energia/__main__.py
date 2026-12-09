"""python -m energia setup — zapis danych logowania do pęku kluczy."""
import sys

if sys.version_info < (3, 11):
    sys.exit(f"Wymagany Python ≥ 3.11 (jest {sys.version.split()[0]}) — README: brew install python@3.12")

from .konfiguracja import setup  # noqa: E402


def main() -> None:
    if sys.argv[1:] == ["setup"]:
        setup()
    else:
        print("Użycie: python -m energia setup\nImport historii: python import_historii.py --help")
        sys.exit(2)


if __name__ == "__main__":
    main()
