import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { resolveArea, useAreas } from '../data/areas';
import { planFocus, type Plan } from '../learning/planner';
import { useKnowledge } from '../stats/useKnowledge';
import type { Mode } from '../stats/knowledge';
import { SessionRunner, type SessionPersist } from '../components/SessionRunner';
import { newPlanSnapshot, planFromSnapshot, planPersist } from '../components/RunHost';
import { discardRun, loadRun, saveRun, usableRun } from '../learning/sessionStore';
import { useSettings } from '../settings/settings';
import { ErrorBox, Loading } from '../components/ui';

/**
 * Gezieltes Training aus der Ortskenntnis-Karte (einzelne Straße, schwache/fällige/neue Straßen eines Gebiets).
 * Fortsetzbar: Ein laufendes Fokus-Training mit derselben Auswahl wird nach Neuladen/Rückkehr fortgesetzt.
 */
export function FocusPage() {
  const { ds, error } = useDataset();
  const [params] = useSearchParams();
  const { areas } = useAreas();
  const { settings } = useSettings();
  const { model, items } = useKnowledge(ds);
  const [view, setView] = useState<{ plan: Plan; persist: SessionPersist; id: string } | null>(null);
  const started = useRef<string | null>(null);
  const sig = params.toString();

  useEffect(() => {
    if (!ds || !model || !items || !areas || started.current === sig) return;
    started.current = sig;
    (async () => {
      const area = resolveArea(ds, params.get('area') ?? settings.areaKey, areas);
      const prev = await loadRun('fokus');
      const sameSelection = (prev?.payload as { sig?: string } | undefined)?.sig === sig;
      if (sameSelection && prev && usableRun('fokus', prev, ds)) {
        try {
          setView({ plan: planFromSnapshot(prev, ds, area), persist: planPersist('fokus', prev, ds, { notice: 'Fortgesetzt – dein bisheriger Fortschritt ist erhalten.' }), id: prev.id });
          return;
        } catch (e) {
          discardRun('fokus', e);
        }
      }
      const ids = (params.get('streets') ?? '').split(',').filter(Boolean);
      const streets = ids.map((id) => ds.streets.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
      // ohne ausdrückliche Angabe gilt das gewählte Trainingsgebiet
      const plan = planFocus({
        ds, items, model, area, minutes: 8,
        streets: streets.length ? streets : undefined,
        set: (params.get('set') as 'weak' | 'due' | 'untrained' | 'auto') ?? 'auto',
        mode: (params.get('mode') as Mode) ?? 'gesamt',
        kind: params.get('kind') === 'sim' ? 'sim' : 'all',
      });
      const snap = newPlanSnapshot('fokus', plan, ds, { title: 'Fokus-Training', areaKey: area?.key ?? '', areaName: area?.name ?? 'Ganz Bielefeld', payload: { sig } });
      saveRun('fokus', snap, true);
      setView({ plan, persist: planPersist('fokus', snap, ds), id: snap.id });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, !!model, !!items, !!areas, sig]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !view) return <Loading text="Stelle das Fokus-Training zusammen …" />;
  return <SessionRunner key={view.id} ds={ds} plan={view.plan} title="Fokus-Training" persist={view.persist} />;
}
