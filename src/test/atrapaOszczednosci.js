// Zmyślone konta i salda do testów i zrzutów ekranu oszczędności (#292). Okrągłe
// kwoty z prostego wzoru, żadna nie pochodzi z prawdziwych kont. Nie importować w aplikacji.
import { przesun } from '../components/oszczednosci/obliczenia';

const konto = (id, nazwa, inne = {}) => ({ id, nazwa, rodzaj: 'konto', opakowanie: null, kolejnosc: Number(id.slice(1)), zamkniete_od: null, ...inne });
const KONTA = [
  konto('k1', 'Konto oszczędnościowe'),
  konto('k2', 'Lokata półroczna', { rodzaj: 'lokata', zamkniete_od: '2026-09-01' }),
  konto('k3', 'Obligacje dziesięcioletnie', { rodzaj: 'obligacje', opakowanie: 'ike' }),
  konto('k4', 'Fundusz światowy', { rodzaj: 'etf', opakowanie: 'ikze' }),
  konto('k5', 'Złoto', { rodzaj: 'zloto' }),
];

const seria = (konto_id, od, ile, kwota, pomin = []) => Array.from({ length: ile }, (_, i) => ({ konto_id, miesiac: przesun(od, i), saldo: kwota(i) }))
  .filter(s => !pomin.includes(s.miesiac));
const SALDA = [
  ...seria('k1', '2024-10-01', 26, i => 4000 + 250 * i + (i % 5 === 3 ? -600 : 0) + (i >= 23 ? 3000 : 0)),
  ...seria('k2', '2026-03-01', 6, i => 3000 + 10 * i),
  ...seria('k3', '2025-01-01', 23, i => 2000 + 100 * i),
  ...seria('k4', '2025-06-01', 18, i => 1000 + 150 * i + (i % 3 === 1 ? -220 : 0), ['2026-05-01']),
  ...seria('k5', '2026-01-01', 11, i => 1500 + [0, 80, -60, 40, 160, 90, 210, 300, 250, 380, 340][i]),
].sort((a, b) => a.miesiac.localeCompare(b.miesiac) || a.konto_id.localeCompare(b.konto_id));

/** To samo co widok budzet.v_oszczednosci_miesieczne (jego SQL ma własne testy). */
export function widokMiesieczny(konta, salda, biezacy = '2026-12-01') {
  // Jak w SQL: konto liczy się od pierwszego salda sprzed zamknięcia, późniejsze pomijamy.
  konta = konta.filter(k => salda.some(s => s.konto_id === k.id && (!k.zamkniete_od || s.miesiac < k.zamkniete_od)));
  const daty = salda.filter(s => konta.some(k => k.id === s.konto_id && (!k.zamkniete_od || s.miesiac < k.zamkniete_od))).map(s => s.miesiac);
  if (!daty.length) return [];
  const koniec = [...daty, ...konta.map(k => k.zamkniete_od).filter(z => z && z <= biezacy)].sort().at(-1);
  const stan = (k, m) => (k.zamkniete_od && k.zamkniete_od <= m ? undefined : salda.filter(s => s.konto_id === k.id && s.miesiac <= m).sort((a, b) => a.miesiac.localeCompare(b.miesiac)).at(-1));
  const wiersze = [];
  for (let m = [...daty].sort()[0]; m <= koniec; m = przesun(m, 1)) {
    const w = { miesiac: m, stan: 0, przyrost: wiersze.length ? 0 : null, dodane: 0, zamkniete: 0, konta: 0, konta_z_wpisem: 0 };
    for (const k of konta) {
      const [teraz, przedtem] = [stan(k, m), stan(k, przesun(m, -1))];
      if (teraz) { w.stan += teraz.saldo; w.konta++; if (teraz.miesiac === m) w.konta_z_wpisem++; }
      if (teraz && przedtem) w.przyrost += teraz.saldo - przedtem.saldo;
      if (teraz && !przedtem) w.dodane += teraz.saldo;
      if (!teraz && przedtem) w.zamkniete += przedtem.saldo;
    }
    w.komplet = w.konta === w.konta_z_wpisem;
    w.przyrost_pewny = w.komplet && (wiersze.at(-1)?.komplet ?? false);
    wiersze.push(w);
  }
  return wiersze;
}

/** 'dane' | 'braki' (nie wpisano listopada) | 'pusto' → wiersze według tabel. */
export function oszczednosciZBazy(scenariusz = 'dane') {
  if (scenariusz === 'pusto') return {};
  const salda = scenariusz === 'braki' ? SALDA.filter(s => s.miesiac < '2026-11-01' || s.konto_id === 'k1') : SALDA;
  return { konta_oszczednosci: KONTA, salda_oszczednosci: salda, v_oszczednosci_miesieczne: widokMiesieczny(KONTA, salda) };
}
