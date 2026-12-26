import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import PaskiZmian from '../kolejka/PaskiZmian';

// jsdom nie liczy układu. Atrapa robi to, co przeglądarka: strona rośnie i maleje
// razem z paskami, a pomiar po zmianie przycina przewinięcie do jej końca.
const PASEK = 57;
let strona, przewin;
beforeEach(() => {
  strona = { y: 0, bezPaskow: 2000 };
  const wysokosc = () => document.querySelectorAll('button').length * PASEK;
  const przytnij = (y) => Math.max(0, Math.min(y, strona.bezPaskow + wysokosc() - window.innerHeight));
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => (strona.y = przytnij(strona.y)));
  przewin = vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => { strona.y = przytnij(y); });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
    strona.y = przytnij(strona.y);
    return { height: wysokosc() };
  });
});
afterEach(() => vi.restoreAllMocks());

const widok = (props) => <PaskiZmian rozliczone={[]} doszlo={0} pokazywanie={false} onUsun={() => {}} onPokaz={() => {}} {...props} />;

it('przewija stronę o tyle, ile zajął pasek, w obie strony', () => {
  strona.y = 120;
  const { rerender } = render(widok());
  expect(przewin).not.toHaveBeenCalled();
  rerender(widok({ doszlo: 1 }));
  expect(strona.y).toBe(120 + PASEK);
  rerender(widok({ doszlo: 2 })); // ta sama wysokość
  expect(przewin).toHaveBeenCalledTimes(1);
  rerender(widok());
  expect(strona.y).toBe(120);
});

it('pasek znika sam na dole strony: jedna korekta, nie dwie', () => {
  const { rerender } = render(widok({ doszlo: 1 }));
  const dol = strona.bezPaskow + PASEK - window.innerHeight;
  strona.y = dol;
  rerender(widok());
  expect(strona.y).toBe(dol - PASEK);
});
