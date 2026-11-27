import { useCallback, useEffect, useState } from 'react';
import type { Dataset } from '../data/dataset';
import type { LearnItem } from '../learning/srs';
import { allAttempts, allItems, type Attempt } from '../storage/db';
import { buildKnowledge, type KnowledgeModel } from './knowledge';

/** Lädt Antworten und Lernstand und berechnet daraus das Kenntnismodell (nur lesen, nichts wird verändert). */
export function useKnowledge(ds: Dataset | null) {
  const [state, setState] = useState<{ model: KnowledgeModel; items: LearnItem[]; attempts: Attempt[] } | null>(null);
  const reload = useCallback(async () => {
    if (!ds) return;
    const [items, attempts] = await Promise.all([allItems(), allAttempts()]);
    setState({ model: buildKnowledge(ds, attempts, items), items, attempts });
  }, [ds]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { ...state, reload };
}
