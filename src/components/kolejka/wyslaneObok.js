// Druga karta tej samej przeglądarki też jest „tym urządzeniem": gdy zatwierdza
// albo wyklucza operacje, mówi pozostałym kartom które (#254).

/** Treść nieznana — wysłała ją inna karta. */
export const TRESC_NIEZNANA = 'inna karta';

/** `odbierz(ids)`: operacje wysłane w innej karcie. Zwraca { powiadom, zamknij }. */
export function polaczKarty(odbierz) {
  if (typeof BroadcastChannel === 'undefined') return { powiadom() {}, zamknij() {} };
  const kanal = new BroadcastChannel('kolejka-wyslane');
  kanal.onmessage = (e) => odbierz(e.data);
  return { powiadom: (ids) => kanal.postMessage(ids), zamknij: () => kanal.close() };
}
