import { formatCurrency } from '../../utils/calculations';

/** Kwota ze znakiem: +300,00 zł. */
export const zmiana = (n) => `${n > 0 ? '+' : ''}${formatCurrency(n)}`;

/** „dodane konta +300,00 zł, zamknięte -500,00 zł” albo null, gdy nic się nie zmieniło. */
export const opisZmianyKont = ({ dodane, zamkniete }) =>
  [dodane > 0 && `dodane konta ${zmiana(dodane)}`, zamkniete > 0 && `zamknięte konta ${zmiana(-zamkniete)}`].filter(Boolean).join(', ') || null;
