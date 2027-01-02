import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// „Wyloguj” ma uprzedzać od wywołania zapisu, a nie od wysłania żądania (#321).
// Sesja nie odpowiada, dopóki test jej nie zwolni: tak wygląda czekanie na token.
const sesja = vi.hoisted(() => ({ zwolnij: [] }));
vi.mock('../../lib/supabase', () => {
  const zajete = () => { throw new Error('zapytanie przed odpowiedzią sesji'); };
  return {
    supabase: { auth: { getSession: () => new Promise((_, nie) => { sesja.zwolnij.push(() => nie(new Error('koniec'))); }) } },
    db: new Proxy({}, { get: () => ({ from: zajete, rpc: zajete }) }),
  };
});

import * as api from '../api';
import * as categoryAI from '../categoryAI';
import * as energia from '../energia';
import * as media from '../media';
import * as oszczednosci from '../oszczednosci';
import * as paliwo from '../paliwo';
import { trwaInnyZapis } from '../../lib/niezapisane';
import { ustawBiezacego } from '../../lib/wlasciciel';

// Zapisy, o których „Wyloguj” mówi inaczej albo wcale.
const OSOBNO = [
  'addTransakcja', 'updateTransakcja', 'deleteTransakcja', 'processOfflineOperation', // liczy je useTransactionActions i kolejka
  'seedDefaultKategorie', // samoczynny, nikt niczego nie wpisał
];
const BEZ_ZAPISU = /^(get|hmac|zHmac|sprawdz|potwierdz|clear|handle|wynik|kandydaci|dzis|is|categorize)/;

const ARGUMENTY = {
  importujTransakcje: [[{}]], dodajDoKolejki: [[{}]], zatwierdzKolejke: [[{}]],
  addTransakcjeBatch: [[]], ustawStatusKolejki: [['1'], 'nowy'], addKategoria: ['Wydatek', 'Dom'],
  saveCategoryRule: ['opis', 'Dom'], saveCategoryRulesBatch: [[{ opis: 'x', kategoria: 'Dom' }]],
  zapiszSalda: [[]], addRegula: [{}], setBudget: [{}], deleteBudget: [{}],
};

const zapisy = Object.entries({ api, categoryAI, energia, media, oszczednosci, paliwo }).flatMap(([modul, funkcje]) =>
  Object.entries(funkcje)
    .filter(([nazwa, f]) => typeof f === 'function' && !BEZ_ZAPISU.test(nazwa) && !OSOBNO.includes(nazwa))
    .map(([nazwa, f]) => [`${modul}.${nazwa}`, nazwa, f]));

beforeEach(() => ustawBiezacego('A', 'token')); // bez autora RPC nie pytają o sesję
afterEach(() => {
  ustawBiezacego(undefined);
  vi.unstubAllEnvs();
});

describe('zapis zgłasza się od wywołania do końca', () => {
  it('lista obejmuje wszystkie moduły', () => expect(zapisy.length).toBeGreaterThanOrEqual(37));

  it.each(zapisy)('%s', async (_, nazwa, f) => {
    vi.stubEnv('VITE_AI_ENABLED', 'true');
    expect(trwaInnyZapis()).toBe(false);
    const zapis = f(...(ARGUMENTY[nazwa] ?? ['id', {}, {}])).catch(() => {});
    await new Promise(ok => { setTimeout(ok); });
    expect(trwaInnyZapis()).toBe(true);
    sesja.zwolnij.splice(0).forEach(fn => fn());
    await zapis;
    expect(trwaInnyZapis()).toBe(false);
  });
});
