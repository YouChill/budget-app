import { POLE } from '../oszczednosci/okno';

/** Właściwości pola tekstowego, liczby i daty dla stanu { nazwa: tekst }. */
export const polaZe = (pola, ustaw) => {
  const tekst = (nazwa) => ({ name: nazwa, value: pola[nazwa], onChange: (e) => ustaw(nazwa)(e.target.value), className: POLE, type: 'text', autoComplete: 'off' });
  return {
    tekst,
    liczba: (nazwa) => ({ ...tekst(nazwa), inputMode: 'decimal' }),
    data: (nazwa) => ({ ...tekst(nazwa), type: 'date', min: '2000-01-01', max: '2100-12-31' }),
  };
};
export const naTekst = (n) => (n == null ? '' : String(n).replace('.', ','));
/** Niedokończona data ma w polu pustą wartość, więc pytamy samo pole. */
export const niedokonczona = (formularz) => [...(formularz?.querySelectorAll('input[type=date]') ?? [])].some(p => p.validity.badInput);
export const pozaZakresem = (data) => Boolean(data) && (data < '2000-01-01' || data > '2100-12-31');
