// Ogłoszenia „dane w tych tabelach mogły się zmienić” (#188). Widoki same
// pobierają to, co pokazują, więc każdy wypisuje się na swoje tabele.
// Ogłasza useSynchronizacja: po zdarzeniach z bazy i po powrocie do aplikacji.

export const TABELE = ['transakcje', 'kategorie', 'osoby', 'transakcje_dowody', 'budzety', 'zobowiazania'];
// Bez zdarzeń na żywo: ogłasza je tylko odświeżenie wszystkiego, np. powrót do
// aplikacji. `energia` dopisuje synchronizacja na Macu, a salda oszczędności
// i tankowania oraz faktury i odczyty mediów wpisuje się rzadko.
export const WSZYSTKO = [...TABELE, 'energia', 'oszczednosci', 'paliwo', 'media'];

const sluchacze = new Set();

export function oglosZmiany(tabele) {
  const zmienione = new Set(tabele);
  [...sluchacze].forEach(fn => fn(zmienione));
}

/** `fn(tabele)` po ogłoszeniu, które obejmuje choć jedną z `tabele`. Zwraca funkcję wypisującą. */
export function poZmianie(tabele, fn) {
  const sluchacz = (zmienione) => {
    const nasze = tabele.filter(t => zmienione.has(t));
    if (nasze.length > 0) fn(nasze);
  };
  sluchacze.add(sluchacz);
  return () => { sluchacze.delete(sluchacz); };
}
