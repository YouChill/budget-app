import { useEffect, useState } from 'react';
import * as categoryAI from '../../services/categoryAI';
import { validateCategoryExists } from '../../lib/csvImport/kategoryzacja';
import { logger } from '../../utils/logger';

// Przebieg AI po załadowaniu kolejki: wiersze bez dopasowanej kategorii
// (Inne/Nieprzewidziane) dostają propozycję z embeddingów, zweryfikowaną
// względem słownika kategorii. Uruchamiany raz na każde `doAi` (null = jeszcze
// nie): po załadowaniu listy dla wszystkich wierszy (`ids: null`), po „Pokaż"
// tylko dla tych, które doszły — pozostałych nie ruszamy. Propozycje nie
// trafiają do bazy — tylko do stanu widoku.
export function useAiCategorization({ doAi, aiEnabled, transactions, setTransactions, kategorie }) {
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMatchCount, setAiMatchCount] = useState(0);

  useEffect(() => {
    if (!doAi || !aiEnabled) return;

    const sprawdzane = doAi.ids ? transactions.filter(tx => doAi.ids.has(tx.dowodId)) : transactions;
    if (!sprawdzane.some(tx => tx.kategoria === 'Inne' && tx.podkategoria === 'Nieprzewidziane')) {
      setAiLoading(false); // poprzedni przebieg został przerwany
      return;
    }

    setAiLoading(true);
    setAiMatchCount(0);

    let cancelled = false;
    const run = async () => {
      try {
        const descriptions = sprawdzane.map(tx => tx.opis || '');
        const aiResults = await categoryAI.categorizeWithAI(descriptions);
        if (cancelled) return;
        // Po dowodId, nie po indeksie — lista mogła się zmienić w trakcie
        // (wykluczenie wiersza, zatwierdzenie partii).
        const propozycje = new Map();
        sprawdzane.forEach((tx, i) => {
          if (!aiResults[i] || tx.kategoria !== 'Inne' || tx.podkategoria !== 'Nieprzewidziane') return;
          const validated = validateCategoryExists(aiResults[i].kategoria, aiResults[i].podkategoria, kategorie, tx.typ, tx.opis);
          if (validated.kategoria !== 'Inne') propozycje.set(tx.dowodId, validated);
        });

        // Po dowodId, nie po indeksie — lista mogła się zmienić w trakcie
        // (wykluczenie wiersza, zatwierdzenie partii). Wiersz z propozycją AI
        // trafia do domyślnie zaznaczonych.
        setTransactions(prev =>
          prev.map((tx) => {
            const p = propozycje.get(tx.dowodId);
            if (!p || tx.kategoria !== 'Inne' || tx.podkategoria !== 'Nieprzewidziane') return tx;
            return { ...tx, ...p, _dedup: { ...tx._dedup, wybrana: true } };
          })
        );
        const matched = propozycje.size;
        setAiMatchCount(matched);
      } catch (err) {
        if (!cancelled) logger.error('Kolejka', 'AI categorization pass failed:', err);
      } finally {
        if (!cancelled) setAiLoading(false);
      }
    };

    run();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doAi]);

  return { aiLoading, aiMatchCount };
}
