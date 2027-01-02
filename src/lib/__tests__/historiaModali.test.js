import { beforeEach, it, expect, vi } from 'vitest';
import { otworzWpisModala } from '../historiaModali';

const spokoj = () => new Promise(r => setTimeout(r, 20));
const idx = () => window.history.state?.idx;

beforeEach(async () => {
  await spokoj();
  window.history.pushState({ idx: 5 }, '');
});

it('dwa okna zamknięte naraz: „wstecz" w następnym oknie działa', async () => {
  const zamknijDol = otworzWpisModala(() => {});
  const zamknijGore = otworzWpisModala(() => {});
  expect(idx()).toBe(7);
  zamknijGore();
  zamknijDol();
  await spokoj();
  expect(idx()).toBe(5);

  const zamknij = vi.fn();
  const posprzataj = otworzWpisModala(zamknij);
  window.history.back();
  await spokoj();
  expect(zamknij).toHaveBeenCalledTimes(1);
  posprzataj();
  await spokoj();
  expect(idx()).toBe(5);
});

// Cofanie po pierwszym oknie jeszcze trwa, gdy otwiera się drugie (#234).
it('okno otwarte w trakcie cofania poprzedniego: zostaje otwarte i ma własny wpis', async () => {
  otworzWpisModala(() => {})();
  await Promise.resolve(); // cofanie ruszyło, popstate jeszcze nie przyszedł
  const zamknij = vi.fn();
  const posprzataj = otworzWpisModala(zamknij);
  await spokoj();
  expect(zamknij).not.toHaveBeenCalled();
  expect(window.history.state).toMatchObject({ modal: true, idx: 6 });

  window.history.back();
  await spokoj();
  expect(zamknij).toHaveBeenCalledTimes(1);
  posprzataj();
  await spokoj();
  expect(idx()).toBe(5);
});

it('zamknięcie dolnego okna nie zamyka górnego', async () => {
  const gorne = vi.fn();
  const zamknijDol = otworzWpisModala(() => {});
  const zamknijGore = otworzWpisModala(gorne);
  zamknijDol();
  await spokoj();
  expect(gorne).not.toHaveBeenCalled();
  expect(idx()).toBe(6);
  zamknijGore();
  await spokoj();
  expect(idx()).toBe(5);
});

it('widok otwarty znad okna: następne okno cofa tylko swój wpis', async () => {
  const dolne = vi.fn();
  const zamknijDol = otworzWpisModala(dolne);
  window.history.pushState({ idx: 7 }, ''); // przejście routera
  const zamknijGore = otworzWpisModala(() => {});
  zamknijGore();
  await spokoj();
  expect(idx()).toBe(7);
  expect(dolne).not.toHaveBeenCalled();
  zamknijDol();
  await spokoj();
  expect(idx()).toBe(7);
});

it('„wstecz" w oknie otwartym po przejściu routera zamyka tylko to okno', async () => {
  const dolne = vi.fn();
  const gorne = vi.fn();
  const zamknijDol = otworzWpisModala(dolne);
  window.history.pushState({ idx: 7 }, '');
  const zamknijGore = otworzWpisModala(gorne);
  window.history.back();
  await spokoj();
  expect(gorne).toHaveBeenCalledTimes(1);
  expect(dolne).not.toHaveBeenCalled();
  zamknijGore();
  zamknijDol();
  await spokoj();
  expect(idx()).toBe(7);
});

it('router podmienił wpis okna (`replace`): po zamknięciu nie zostaje nadmiarowy', async () => {
  const zamknij = otworzWpisModala(() => {});
  window.history.replaceState({ idx: 6 }, '', '/inny');
  zamknij();
  await spokoj();
  expect(idx()).toBe(5);
});

it('cofnięcie przepadło: po limicie następne okno dostaje swój wpis', async () => {
  const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let posprzataj;
  try {
    otworzWpisModala(() => {})();
    await Promise.resolve();
    expect(go).toHaveBeenCalledTimes(1);
    posprzataj = otworzWpisModala(() => {});
    expect(idx()).toBe(6);
    vi.advanceTimersByTime(500);
    expect(idx()).toBe(7);
  } finally {
    vi.useRealTimers();
    go.mockRestore();
  }
  posprzataj();
  await spokoj();
});

it('losowe otwieranie i zamykanie: w historii jest dokładnie tyle wpisów, ile okien', async () => {
  let ziarno = 1;
  const los = () => (ziarno = (ziarno * 48271) % 2147483647) / 2147483647;
  const okna = [];
  for (let i = 0; i < 150; i++) {
    if (okna.length > 0 && los() < 0.5) okna.splice(Math.floor(los() * okna.length), 1)[0]();
    else okna.push(otworzWpisModala(() => { throw new Error('nikt nie naciskał „wstecz"'); }));
    if (los() < 0.5) await new Promise(r => setTimeout(r, los() * 4));
  }
  await spokoj();
  expect(idx()).toBe(5 + okna.length);
  okna.forEach(f => f());
  await spokoj();
  expect(idx()).toBe(5);
});
