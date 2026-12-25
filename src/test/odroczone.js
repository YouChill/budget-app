// Atrapa API z odpowiedziami rozstrzyganymi ręcznie, w dowolnej kolejności.
// Kolejne wywołania z tymi samymi argumentami czekają w kolejce pod jednym kluczem.
export function odroczone(mock) {
  const czekajace = [];
  mock.mockImplementation((...args) => new Promise((ok, blad) => {
    czekajace.push({ klucz: args.join('/'), ok, blad });
  }));
  const zdejmij = (klucz) => {
    const i = czekajace.findIndex(z => z.klucz === klucz);
    if (i < 0) throw new Error(`Brak zapytania ${klucz}; czekają: ${czekajace.map(z => z.klucz).join(', ')}`);
    return czekajace.splice(i, 1)[0];
  };
  return {
    oddaj: (klucz, dane) => zdejmij(klucz).ok(dane),
    oddajOstatnie: (dane) => czekajace.pop().ok(dane),
    odrzuc: (klucz) => zdejmij(klucz).blad(new Error('timeout')),
    klucze: () => czekajace.map(z => z.klucz),
  };
}
