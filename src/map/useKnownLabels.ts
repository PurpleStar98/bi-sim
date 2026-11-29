import { useEffect, useMemo, useState } from 'react';
import type { Dataset } from '../data/dataset';
import { useSettings } from '../settings/settings';
import { allAttempts, allItems } from '../storage/db';
import { buildKnowledge, streetEstimate } from '../stats/knowledge';

/**
 * Straßen, deren Lage du sicher kennst (Straßenerkennung „gefestigt“), werden auf Trainingskarten beschriftet –
 * solange sie diesen Status haben. Die gerade gefragten Straßen werden nie beschriftet.
 */
let cache: { at: number; set: Set<number> } | null = null;

export async function knownStreets(ds: Dataset): Promise<Set<number>> {
  if (cache && Date.now() - cache.at < 30000) return cache.set;
  const [attempts, items] = await Promise.all([allAttempts(), allItems()]);
  const model = buildKnowledge(ds, attempts, items);
  const set = new Set<number>();
  for (const [s, k] of model.streets) if (streetEstimate(k, 'erkennung').level === 'gruen') set.add(s);
  cache = { at: Date.now(), set };
  return set;
}

export function invalidateKnownStreets() {
  cache = null;
}

export function useKnownLabels(ds: Dataset | null, exclude?: Set<number>): number[] | undefined {
  const { settings } = useSettings();
  const [known, setKnown] = useState<Set<number> | null>(null);
  useEffect(() => {
    if (!ds || !settings.labelKnown) return;
    let alive = true;
    knownStreets(ds).then((s) => alive && setKnown(s));
    return () => {
      alive = false;
    };
  }, [ds, settings.labelKnown]);
  // stabile Liste (sonst würde die Karte bei jedem Rendern neu beschriftet)
  const excludeKey = exclude ? [...exclude].sort((a, b) => a - b).join(',') : '';
  return useMemo(() => {
    if (!settings.labelKnown || !known) return undefined;
    const ex = new Set(excludeKey ? excludeKey.split(',').map(Number) : []);
    return [...known].filter((i) => !ex.has(i));
  }, [settings.labelKnown, known, excludeKey]);
}
