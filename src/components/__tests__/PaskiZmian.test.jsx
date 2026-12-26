import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import PaskiZmian from '../kolejka/PaskiZmian';

// jsdom nie liczy układu: wysokość pasków, przewinięcie i strona są podstawione.
const PASEK = 57;
let strona, przewin;
beforeEach(() => {
  strona = { y: 0, wysokosc: 2000 };
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => strona.y);
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => strona.wysokosc);
  przewin = vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => { strona.y = y; });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function ramka() {
    const height = Math.max(this.querySelectorAll('button').length * PASEK, parseFloat(this.style.minHeight) || 0);
    return { height, top: 300 - strona.y, left: 20 };
  });
});
afterEach(() => vi.restoreAllMocks());

const widok = (props) => <PaskiZmian rozliczone={[]} doszlo={0} pokazywanie={false} onUsun={() => {}} onPokaz={() => {}} {...props} />;
const pudlo = () => screen.getByRole('status');
const dol = () => pudlo().firstChild;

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
  expect(dol()).not.toBeVisible();
});

it('za krótką stronę wydłuża, żeby było dokąd przewinąć', () => {
  strona.wysokosc = window.innerHeight;
  const { rerender } = render(widok());
  rerender(widok({ doszlo: 1 }));
  expect(strona.y).toBe(PASEK);
  expect(dol()).toBeVisible();
  // Dolna krawędź (300 px od góry strony) sięga końca przewiniętego okna.
  expect(300 + parseFloat(dol().style.top) + parseFloat(dol().style.height)).toBe(PASEK + window.innerHeight);
});

it('na samej górze strony miejsce po zniknięciu paska zostaje, ale nie po kliknięciu', () => {
  const { rerender } = render(widok({ doszlo: 1 }));
  rerender(widok());
  expect(pudlo()).toHaveStyle({ minHeight: `${PASEK}px` });
  rerender(widok({ doszlo: 1 }));
  expect(strona.y).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Pokaż' }));
  rerender(widok());
  expect(pudlo().style.minHeight).toBe('');
});
