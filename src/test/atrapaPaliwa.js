// Zmyślone auto i tankowania do testów i zrzutów ekranu modułu Paliwo (#289). Liczby
// z prostego wzoru, żadna nie pochodzi z prawdziwych tankowań. Nie importować w aplikacji.

const AUTA = [{ id: 'a1', nazwa: 'Auto miejskie', paliwo: 'benzyna', aktywne_do: null, kolejnosc: 1 }];

const iso = (d) => d.toISOString().slice(0, 10);

/** Tankowania od najstarszych → wiersze jak w pojazdy.v_tankowania (jego SQL ma własne testy). */
export function widokTankowan(wpisy) {
  let start = null;
  let odcinek = [];
  return wpisy.map((t) => {
    const w = { transakcja_id: null, uwagi: null, pominieto_poprzednie: false, kwota_paragonu: null, wydatek_kwota: null, ...t,
      dystans_odcinka_km: null, litry_odcinka: null, spalanie_l_100km: null, koszt_odcinka: null };
    odcinek.push(w);
    if (!w.do_pelna || !w.przebieg_km) return w;
    const dystans = start === null ? 0 : w.przebieg_km - start;
    if (dystans > 0 && !odcinek.some(x => x.pominieto_poprzednie)) {
      const litry = odcinek.reduce((s, x) => s + x.litry, 0);
      Object.assign(w, { dystans_odcinka_km: dystans, litry_odcinka: litry, spalanie_l_100km: Math.round((litry * 10000) / dystans) / 100 });
      if (odcinek.every(x => x.transakcja_id)) w.koszt_odcinka = odcinek.reduce((s, x) => s + (x.kwota_paragonu ?? x.wydatek_kwota), 0);
    }
    start = w.przebieg_km;
    odcinek = [];
    return w;
  });
}

function zbuduj() {
  const wpisy = [];
  let przebieg = 50000;
  for (let i = 0; i < 24; i++) {
    const dystans = 480 + (i % 4) * 40;
    const litry = i % 9 === 5 ? 20 : Math.round(dystans * (6.4 + Math.sin(i / 3)) ) / 100;
    przebieg += dystans;
    const kwota = Math.round(litry * (6 + (i % 5) * 0.1) * 100) / 100;
    const zWydatkiem = i < 22;
    wpisy.push({
      id: `t${i}`, auto_id: 'a1', data: iso(new Date(Date.UTC(2026, 0, 6 + i * 15))), litry, przebieg_km: przebieg, do_pelna: i % 9 !== 5,
      kwota_paragonu: kwota, transakcja_id: zWydatkiem ? `w${i}` : null, wydatek_kwota: zWydatkiem ? kwota : null,
      pominieto_poprzednie: i === 12, uwagi: i === 21 ? 'Trasa nad morze' : null,
    });
  }
  return widokTankowan(wpisy);
}

const wydatek = (id, data, kwota, komentarz = null, podkategoria = 'Paliwo') => ({
  id, data, kwota, kwota_pelna: null, typ: 'Wydatek', kategoria: podkategoria === 'Paliwo' ? 'Transport' : 'Jedzenie', podkategoria, osoba: 'Osoba A', komentarz,
});
/** Wydatki od najnowszych: połączone, jeden pasujący, jeden z zakupami na stacji, jeden bez tankowania i codzienne zakupy. */
function wydatki(tankowania) {
  const przedostatnie = tankowania.at(-2);
  return [
    wydatek('w24', '2026-12-18', 168.4, 'Stacja paliw'), wydatek('w-inny', '2026-12-16', 126.5, 'Sklep', 'Zakupy domowe'),
    ...Array.from({ length: 25 }, (_, i) => wydatek(`w-d${i}`, `2026-12-${10 + (i % 10)}`, 20 + 7 * i, `Sklep ${i + 1}`, 'Zakupy domowe')),
    wydatek('w22', '2026-12-03', przedostatnie.kwota_paragonu, 'Stacja paliw'), wydatek('w-bez', '2026-10-25', 80, 'Stacja przy autostradzie'),
    ...tankowania.filter(t => t.transakcja_id).map(t => wydatek(t.transakcja_id, t.data, t.wydatek_kwota)).toReversed(),
  ];
}
const naPaliwo = (w) => w.podkategoria === 'Paliwo';

/** Jak pojazdy.v_miesieczne. */
function miesieczne(tankowania, naPaliwoWydatki) {
  return [...new Set(tankowania.map(t => `${t.data.slice(0, 7)}-01`))].map((miesiac) => {
    const jego = tankowania.filter(t => t.data.startsWith(miesiac.slice(0, 7)));
    const suma = (pole, lista = jego) => lista.reduce((s, t) => s + (t[pole] ?? 0), 0);
    const koszty = naPaliwoWydatki.filter(w => w.data.startsWith(miesiac.slice(0, 7)));
    const zKosztem = jego.filter(t => t.koszt_odcinka != null);
    return {
      miesiac, koszt_wydatkow: suma('kwota', koszty), liczba_wydatkow: koszty.length,
      wydatki_bez_tankowania: koszty.length - jego.filter(t => t.transakcja_id).length,
      litry: suma('litry'), liczba_tankowan: jego.length, tankowania_bez_wydatku: jego.filter(t => !t.transakcja_id).length,
      spalanie_l_100km: suma('dystans_odcinka_km') ? (suma('litry_odcinka') * 100) / suma('dystans_odcinka_km') : null,
      koszt_km: zKosztem.length ? suma('koszt_odcinka', zKosztem) / suma('dystans_odcinka_km', zKosztem) : null,
    };
  });
}

/** 'dane' | 'pusto' | 'same-wydatki' (bez auta) → wiersze według tabel schematu pojazdy i wydatki w `transakcje`. */
export function paliwoZBazy(scenariusz = 'dane') {
  if (scenariusz === 'pusto') return {};
  const tankowania = zbuduj();
  const transakcje = wydatki(tankowania);
  const miesiace = miesieczne(tankowania, transakcje.filter(naPaliwo));
  if (scenariusz === 'same-wydatki') {
    return { v_miesieczne: miesiace.map(m => ({ ...m, litry: null, liczba_tankowan: 0, tankowania_bez_wydatku: 0, spalanie_l_100km: null, koszt_km: null })) };
  }
  return { transakcje, auta: AUTA, v_tankowania: tankowania.toReversed(), v_miesieczne: miesiace };
}
