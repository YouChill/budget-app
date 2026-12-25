// Strażnik osi kwot (#205): każda oś wartości na wykresach recharts ma wspólny
// format z utils/format (#195). Sprawdzamy kod, bo jsdom nie rysuje wykresów
// (kontener ma zerowy rozmiar), więc brak formattera nie psuje żadnego testu.
//
// Oś opisowa (miesiące, kategorie) ma `dataKey` i nie ma `type="number"`.
// Oś wartości niebędących kwotą (np. kWh) → dopisz tu jej formatter.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '..');

function osieWartosci(kod) {
  return [...kod.matchAll(/<(?:XAxis|YAxis)\b[\s\S]*?\/>/g)]
    .map(m => ({ jsx: m[0], linia: kod.slice(0, m.index).split('\n').length }))
    .filter(({ jsx }) => !/\bdataKey=/.test(jsx) || /\btype=(?:"number"|\{'number'\})/.test(jsx));
}
const bezFormatu = (kod) => osieWartosci(kod).filter(({ jsx }) => !/\btickFormatter=\{formatOsKwot\}/.test(jsx));

const pliki = fs.readdirSync(SRC, { recursive: true })
  .filter(p => /\.jsx$/.test(p) && !p.includes('__tests__'))
  .map(p => ({ plik: p, kod: fs.readFileSync(path.join(SRC, p), 'utf8') }));

describe('osie kwot na wykresach', () => {
  it('każda używa formatOsKwot', () => {
    const zle = pliki.flatMap(({ plik, kod }) => bezFormatu(kod).map(({ linia }) => `${plik}:${linia}`));
    expect(zle).toEqual([]);
    // Zmiana zapisu osi nie może po cichu wyłączyć strażnika.
    expect(pliki.flatMap(({ kod }) => osieWartosci(kod)).length).toBeGreaterThanOrEqual(5);
  });

  it('wykrywa brak i inny formatter, pomija oś opisową', () => {
    expect(bezFormatu('<YAxis tick={{ fontSize: 11 }} width={45} />')).toHaveLength(1);
    expect(bezFormatu('<YAxis tickFormatter={v => `${v}k`} />')).toHaveLength(1);
    expect(bezFormatu('<XAxis type="number" dataKey="kwota" />')).toHaveLength(1);
    expect(bezFormatu('<XAxis dataKey="month" />')).toHaveLength(0);
    expect(bezFormatu('<YAxis\n  tickFormatter={formatOsKwot}\n/>')).toHaveLength(0);
  });
});
