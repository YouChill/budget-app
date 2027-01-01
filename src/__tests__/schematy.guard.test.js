// Strażnik schematów (#163): tabele i RPC modułu wydatków tylko przez schemat
// budzet, w public wyłącznie część wspólna. Od #164 w public nie ma już
// widoków zgodności, więc `supabase.from('transakcje')` na produkcji zwraca 404.
//
// Zasada „zamknięte domyślnie”: nieznana nazwa, nazwa ze zmiennej i nieznany
// odbiorca też są błędem. Nowy obiekt → dopisz go do OBIEKTY w src/test/mocks/supabase.js.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OBIEKTY } from '../test/mocks/supabase';

const ROOT = path.resolve(__dirname, '../..');
const NIE_SUPABASE = /^(Array|Buffer|Object|[A-Z]\w*Array)$/; // Array.from itp.

function naruszenia(kod, odbiorcy, { zmienneTabele = [] } = {}) {
  const bledy = [];
  for (const m of kod.matchAll(/(?:\?\.|\.)\s*(from|rpc|schema)\s*\(\s*(?:(['"`])([^'"`]*)\2|([^\s,)]*))/g)) {
    const [, metoda, , nazwa, zmienna] = m;
    const odbiorca = kod.slice(0, m.index).match(/([\w$]+(?:\.[\w$]+)*)\s*$/)?.[1] ?? '?';
    if (metoda === 'from' && NIE_SUPABASE.test(odbiorca)) continue;
    const linia = kod.slice(0, m.index).split('\n').length;
    const opis = `${linia}: ${odbiorca}.${metoda}(${nazwa ?? zmienna})`;
    if (metoda === 'schema') { bledy.push(opis); continue; }
    const schemat = odbiorcy[odbiorca];
    const lista = OBIEKTY[schemat]?.[metoda === 'from' ? 'tabele' : 'rpc'] ?? [];
    const ok = nazwa !== undefined
      ? lista.includes(nazwa)
      : schemat === 'budzet' && zmienneTabele.includes(zmienna);
    if (!ok) bledy.push(opis);
  }
  return bledy;
}

// Funkcje skryptów, które dostają klienta w pierwszym argumencie: samo ciało
// (`budzet.from(table)`) wygląda dobrze, a zły klient może przyjść z wywołania.
function zlyKlientWArgumencie(kod) {
  return [...kod.matchAll(/\b(insertBatch|verify)\s*\(\s*([^\s,)]*)/g)]
    .filter(([, , klient]) => klient !== 'budzet')
    .map((m) => `${kod.slice(0, m.index).split('\n').length}: ${m[1]}(${m[2]}, …)`);
}

function pliki(katalog, wzorzec) {
  return fs.readdirSync(path.join(ROOT, katalog), { recursive: true })
    .map((p) => path.join(katalog, p).split(path.sep).join('/'))
    .filter((p) => wzorzec.test(p) && !/node_modules|__tests__|^src\/test\//.test(p));
}
const czytaj = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const FRONT = { supabase: 'public', 'db.budzet': 'budzet', 'db.energia': 'energia', 'db.pojazdy': 'pojazdy', 'db.media': 'media' };
const zrodla = pliki('src', /\.(js|jsx|mjs|ts|tsx)$/).filter((p) => p !== 'src/lib/supabase.js');

describe('schematy w src/', () => {
  it('tabele i RPC budżetu idą przez db.budzet, w public tylko profiles i households', () => {
    const wszystkie = zrodla.flatMap((p) => naruszenia(czytaj(p), FRONT).map((b) => `${p}:${b}`));
    expect(wszystkie).toEqual([]);
  });

  it('skan faktycznie widzi wywołania (nie przechodzi na pusto)', () => {
    const api = czytaj('src/services/api.js');
    expect(zrodla).toContain('src/services/api.js');
    expect(naruszenia(api, {}).length).toBeGreaterThan(30);
  });

  it('brak surowych żądań do Data API (rest/v1) — omijałyby db.budzet', () => {
    expect(zrodla.filter((p) => czytaj(p).includes('rest/v1'))).toEqual([]);
  });

  it('klient powstaje tylko w src/lib/supabase.js, dokładnie raz (jedna sesja)', () => {
    expect(zrodla.filter((p) => /createClient|@supabase\/supabase-js/.test(czytaj(p)))).toEqual([]);
    expect(czytaj('src/lib/supabase.js').match(/createClient\(/g)).toHaveLength(1);
  });
});

describe('schematy w migration/*.mjs', () => {
  const skrypty = pliki('migration', /^migration\/[^/]+\.mjs$/);

  it.each(skrypty)('%s', (p) => {
    const kod = czytaj(p);
    const deklaracja = "const budzet = supabase.schema('budzet');";
    expect(kod.split(deklaracja)).toHaveLength(2);
    expect(naruszenia(kod.replace(deklaracja, ''), { supabase: 'public', budzet: 'budzet' }, { zmienneTabele: ['table'] })).toEqual([]);
    expect(zlyKlientWArgumencie(kod)).toEqual([]);
  });
});

describe('reguły strażnika', () => {
  it('klient w argumencie insertBatch / verify musi być budzet', () => {
    expect(zlyKlientWArgumencie("await insertBatch(budzet, 'osoby', osoby); verify(\n  budzet, id)")).toEqual([]);
    expect(zlyKlientWArgumencie("await insertBatch(supabase, 'osoby', osoby);\nverify(\n  supabase, id)")).toHaveLength(2);
  });

  it.each([
    "supabase.from('transakcje')",
    "supabase\n    .from('transakcje')",
    'supabase.from("kategorie")',
    "supabase.rpc('kolejka_dodaj', { p })",
    "supabase.schema('public').from('osoby')",
    "db.energia.from('transakcje')",
    "db.budzet.from('profiles')",
    "db.budzet.from('faktury')",
    "supabase.from(tabela)",
    "db.budzet.from(tabela)",
    "klient.from('transakcje')",
    "supabase // komentarz\n  .from('transakcje')",
    "db.budzet.from('nowa_tabela')",
  ])('odrzuca: %s', (kod) => expect(naruszenia(kod, FRONT)).not.toEqual([]));

  it.each([
    "supabase.from('profiles')",
    "db.budzet\n    .from('transakcje')",
    "db.budzet.rpc('kolejka_dodaj', { p })",
    'Array.from(zbior)',
    "db.energia.from('v_miesieczne')",
  ])('przepuszcza: %s', (kod) => expect(naruszenia(kod, FRONT)).toEqual([]));
});
