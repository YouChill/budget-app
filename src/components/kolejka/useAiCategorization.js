import { useEffect, useRef, useState } from 'react';
import * as categoryAI from '../../services/categoryAI';
import { domyslnieWybrana } from '../../lib/csvImport/rozliczenie';
import { validateCategoryExists } from '../../lib/csvImport/kategoryzacja';
import { logger } from '../../utils/logger';

// Przebieg AI po załadowaniu kolejki: wiersze bez dopasowanej kategorii
// (Inne/Nieprzewidziane) dostają propozycję z embeddingów, zweryfikowaną
// względem słownika kategorii. Uruchamiany raz na każde `doAi` (null = jeszcze
// nie): po załadowaniu listy dla wszystkich wierszy (`ids: null`), po „Pokaż"
// tylko dla tych, które doszły — pozostałych nie ruszamy. Następny przebieg nie
// przerywa trwającego, bo każdy dotyczy innych wierszy. Propozycje nie trafiają
// do bazy — tylko do stanu widoku.
export function useAiCategorization({ doAi, aiEnabled, transactions, setTransactions, kategorie }) {
  const [trwa, setTrwa] = useState(0); // ile przebiegów
  const [aiMatchCount, setAiMatchCount] = useState(0);

  const odmontowanyRef = useRef(false);
  useEffect(() => {
    odmontowanyRef.current = false;
    return () => { odmontowanyRef.current = true; };
  }, []);

  useEffect(() => {
    if (!doAi || !aiEnabled) return;

    const sprawdzane = doAi.ids ? transactions.filter(tx => doAi.ids.has(tx.dowodId)) : transactions;
    if (!sprawdzane.some(tx => tx.kategoria === 'Inne' && tx.podkategoria === 'Nieprzewidziane')) return;

    setTrwa(n => n + 1);
    if (!doAi.ids) setAiMatchCount(0);

    const run = async () => {
      try {
        const descriptions = sprawdzane.map(tx => tx.opis || '');
        const aiResults = await categoryAI.categorizeWithAI(descriptions);
        if (odmontowanyRef.current) return;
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
            const next = { ...tx, ...p };
            return { ...next, _dedup: { ...next._dedup, wybrana: domyslnieWybrana(next) } };
          })
        );
        const matched = propozycje.size;
        setAiMatchCount(n => n + matched);
      } catch (err) {
        if (!odmontowanyRef.current) logger.error('Kolejka', 'AI categorization pass failed:', err);
      } finally {
        setTrwa(n => n - 1);
      }
    };

    run();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doAi]);

  return { aiLoading: trwa > 0, aiMatchCount };
}
