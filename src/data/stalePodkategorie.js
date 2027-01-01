// Podkategorie, z których moduły gazu oraz wody i ścieków liczą koszty (#300). Usunięcia i zmiany
// nazwy pilnuje baza (trigger kategorie_straznik, kod 23001); tu tylko, żeby nie proponować usuwania.
const STALE = { Wydatek: { Mieszkanie: ['Gaz', 'Woda', 'Ścieki'] } };

/** Czy to stała podkategoria albo, bez `podkategoria`, kategoria, która taką zawiera. */
export const czyStala = (typ, kategoria, podkategoria = null) => {
  const stale = STALE[typ]?.[kategoria] ?? [];
  return podkategoria ? stale.includes(podkategoria) : stale.length > 0;
};
