import { useMemo } from 'react';
import { useDataset } from '../data/useDataset';
import { planDaily } from '../learning/planner';
import { useKnowledge } from '../stats/useKnowledge';
import { useSettings } from '../settings/settings';
import { useArea } from '../components/AreaSelect';
import { SessionRunner } from '../components/SessionRunner';
import { useChosenStart } from '../components/StartSelect';
import { useStartPoints } from '../data/startPoints';
import { ErrorBox, Loading } from '../components/ui';

/** Adaptives Tagestraining (Planung: src/learning/planner.ts) */
export function DailyPage() {
  const { ds, error } = useDataset();
  const { settings } = useSettings();
  const { area, ready } = useArea(ds);
  const { model, items } = useKnowledge(ds);
  const chosen = useChosenStart(ds);
  const { points } = useStartPoints();
  const plan = useMemo(() => {
    if (!ds || !model || !items || !ready || points === null) return null;
    return planDaily({ ds, items, model, area, minutes: settings.dailyMinutes, startPoint: settings.dailyFromStart && chosen ? { node: chosen.node, label: chosen.sp.name } : null });
    // Plan einmal je Aufruf erstellen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, !!model, !!items, ready, points === null]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !plan) return <Loading text="Stelle dein Training zusammen …" />;
  return <SessionRunner ds={ds} plan={plan} title="Tagestraining" />;
}
