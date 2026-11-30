import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { resolveArea, useAreas } from '../data/areas';
import { planFocus } from '../learning/planner';
import { useKnowledge } from '../stats/useKnowledge';
import type { Mode } from '../stats/knowledge';
import { SessionRunner } from '../components/SessionRunner';
import { useSettings } from '../settings/settings';
import { ErrorBox, Loading } from '../components/ui';

/** Gezieltes Training aus der Ortskenntnis-Karte (einzelne Straße, schwache/fällige/neue Straßen eines Gebiets) */
export function FocusPage() {
  const { ds, error } = useDataset();
  const [params] = useSearchParams();
  const { areas } = useAreas();
  const { settings } = useSettings();
  const { model, items } = useKnowledge(ds);
  const plan = useMemo(() => {
    if (!ds || !model || !items || !areas) return null;
    const ids = (params.get('streets') ?? '').split(',').filter(Boolean);
    const streets = ids.map((id) => ds.streets.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
    // ohne ausdrückliche Angabe gilt das gewählte Trainingsgebiet
    const area = resolveArea(ds, params.get('area') ?? settings.areaKey, areas);
    return planFocus({
      ds, items, model, area, minutes: 8,
      streets: streets.length ? streets : undefined,
      set: (params.get('set') as 'weak' | 'due' | 'untrained' | 'auto') ?? 'auto',
      mode: (params.get('mode') as Mode) ?? 'gesamt',
      kind: params.get('kind') === 'sim' ? 'sim' : 'all',
    });
    // Plan nur einmal beim Öffnen erstellen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, !!model, !!items, !!areas]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !plan) return <Loading text="Stelle das Fokus-Training zusammen …" />;
  return <SessionRunner ds={ds} plan={plan} title="Fokus-Training" />;
}
