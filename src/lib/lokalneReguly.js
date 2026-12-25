// Reguły rozpoznawania, które przed #133 leżały w localStorage tego urządzenia.
// Dziś tylko do jednorazowego przeniesienia do bazy; nieprzeniesione znikają
// przy wylogowaniu (#215), żeby nie zobaczyła ich następna osoba.
export const RULES_STORAGE_KEY = 'csv_recognition_rules';
export const MIN_KEYWORD = 3;

/** Reguły z localStorage tego urządzenia: { doPrzeniesienia, krotkie } albo null. */
export function czytajLokalneReguly() {
  try {
    const lista = JSON.parse(localStorage.getItem(RULES_STORAGE_KEY) || 'null');
    if (!Array.isArray(lista) || lista.length === 0) return null;
    const poprawne = lista.filter(r => typeof r?.keyword === 'string' && r.kategoria);
    return {
      doPrzeniesienia: poprawne.filter(r => r.keyword.trim().length >= MIN_KEYWORD),
      krotkie: poprawne.filter(r => r.keyword.trim().length < MIN_KEYWORD),
    };
  } catch {
    return null;
  }
}

/** Ile nieprzeniesionych reguł przepadnie przy wylogowaniu. */
export function ileLokalnychRegul() {
  const reguly = czytajLokalneReguly();
  return reguly ? reguly.doPrzeniesienia.length + reguly.krotkie.length : 0;
}

export function usunLokalneReguly() {
  try { localStorage.removeItem(RULES_STORAGE_KEY); } catch { /* ignore */ }
}
