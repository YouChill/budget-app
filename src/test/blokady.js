// jsdom nie ma Web Locks. Atrapa jak w przeglądarce: zajętą blokadę z
// `ifAvailable` oddaje jako null. Bez niej kolejka używa zastępstwa z czekaniem.
export function wlaczBlokady() {
  const zajete = new Set();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request(nazwa, _opcje, fn) {
        if (zajete.has(nazwa)) return fn(null);
        zajete.add(nazwa);
        try {
          return await fn({ name: nazwa });
        } finally {
          zajete.delete(nazwa);
        }
      },
    },
  });
}
