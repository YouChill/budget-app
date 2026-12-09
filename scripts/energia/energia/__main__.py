"""python -m energia setup — zapis danych logowania do pęku kluczy."""
import sys

from .konfiguracja import setup


def main() -> None:
    if sys.argv[1:] == ["setup"]:
        setup()
    else:
        print("Użycie: python -m energia setup\nImport historii: python import_historii.py --help")
        sys.exit(2)


if __name__ == "__main__":
    main()
