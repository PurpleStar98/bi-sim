import { useEffect, useRef, useState } from 'react';
import { useDataset } from '../data/useDataset';
import { resolveArea, useAreas } from '../data/areas';
import { planDaily, type Plan } from '../learning/planner';
import { useKnowledge } from '../stats/useKnowledge';
import { useSettings } from '../settings/settings';
import { useArea } from '../components/AreaSelect';
import { SessionRunner, type SessionPersist } from '../components/SessionRunner';
import { useChosenStart } from '../components/StartSelect';
import { useStartPoints } from '../data/startPoints';
import { ErrorBox, Loading } from '../components/ui';
import { dehydrate, discardRun, loadSession, newSessionId, refsFit, rehydrate, restoreSteps, RESUME_MAX_MS, saveSession, serializeSteps, type SessionSnapshot } from '../learning/sessionStore';
import { dayKey } from '../stats/stats';

/**
 * Adaptives Tagestraining (Planung: src/learning/planner.ts).
 *
 * Fortsetzbar: Plan, Schritt, Ergebnisse und der Zustand des aktuellen Schritts werden laufend gespeichert
 * (src/learning/sessionStore.ts). Beim Öffnen:
 *  - laufende Sitzung (≤ 18 h unterbrochen, gleicher Datenstand) → genau dort weitermachen
 *  - heute abgeschlossen → Zusammenfassung (kein unbeabsichtigtes Wiederholen), „Weiteres Training“ möglich
 *  - heute geplant, noch nicht begonnen, gleiches Gebiet → derselbe Plan
 *  - sonst → neuer Plan
 * Zusätzlich bleibt die Seite beim Wechsel in andere Menüpunkte im Speicher (App.tsx, KeepAlive) – Eingaben
 * und Kartenansicht sind beim Zurückkehren unverändert.
 */
export function DailyPage() {
  const [epoch, setEpoch] = useState(0);
  return <DailyInner key={epoch} fresh={epoch > 0} onNew={() => setEpoch((e) => e + 1)} />;
}

type View = { plan: Plan; persist: SessionPersist };

function DailyInner({ fresh, onNew }: { fresh: boolean; onNew: () => void }) {
  const { ds, error } = useDataset();
  const { settings } = useSettings();
  const { area, ready } = useArea(ds);
  const { areas } = useAreas();
  const { model, items } = useKnowledge(ds);
  const chosen = useChosenStart(ds);
  const { points } = useStartPoints();
  const [view, setView] = useState<View | null>(null);
  const started = useRef(false);
  const snapRef = useRef<SessionSnapshot | null>(null);

  useEffect(() => {
    if (started.current || !ds || !model || !items || !ready || points === null || !areas) return;
    started.current = true;
    (async () => {
      const prev = await loadSession();
      const now = Date.now();
      let snap: SessionSnapshot | null = null;
      let notice: string | null = null;
      if (prev && prev.v === 1 && prev.data === ds.meta.builtAt && !fresh) {
        if (prev.status === 'laufend' && now - prev.updatedAt < RESUME_MAX_MS) {
          snap = prev;
          notice = 'Fortgesetzt – dein bisheriger Fortschritt ist erhalten.';
        } else if (prev.status === 'abgeschlossen' && dayKey(prev.completedAt ?? prev.updatedAt) === dayKey(now)) {
          snap = prev;
          notice = 'Das heutige Tagestraining ist bereits abgeschlossen.';
        } else if (prev.status === 'geplant' && dayKey(prev.createdAt) === dayKey(now) && prev.areaKey === settings.areaKey) {
          snap = prev;
        } else if (prev.status === 'laufend') {
          notice = 'Das unterbrochene Training vom letzten Mal wurde beendet – deine Antworten sind gespeichert.';
        }
      }
      let plan: Plan | null = null;
      if (snap && !(refsFit(snap.steps, ds) && refsFit(snap.stepState, ds))) {
        discardRun('daily', new Error('Verweise passen nicht zum Datenstand'));
        snap = null;
        notice = 'Der gespeicherte Zwischenstand war unvollständig und wurde verworfen – deine Antworten sind gespeichert.';
      }
      if (snap) {
        // Gebiet der Sitzung (auch wenn inzwischen ein anderes gewählt ist)
        try {
          const sArea = resolveArea(ds, snap.areaKey, areas);
          plan = { goal: snap.goal, steps: restoreSteps(snap.steps, ds, sArea) };
        } catch (e) {
          discardRun('daily', e);
          snap = null;
          notice = 'Der gespeicherte Zwischenstand ließ sich nicht wiederherstellen und wurde verworfen – deine Antworten sind gespeichert.';
        }
      }
      if (!snap || !plan) {
        plan = planDaily({ ds, items, model, area, minutes: settings.dailyMinutes, startPoint: settings.dailyFromStart && chosen ? { node: chosen.node, label: chosen.sp.name, point: chosen.sp.point } : null });
        snap = {
          v: 1,
          id: newSessionId(),
          data: ds.meta.builtAt,
          createdAt: now,
          updatedAt: now,
          status: 'geplant',
          areaKey: settings.areaKey,
          areaName: area ? area.name : 'Ganz Bielefeld',
          goal: plan.goal,
          steps: serializeSteps(plan, ds),
          i: -1,
          results: [],
          stepState: {},
        };
        saveSession(snap, true);
      }
      snapRef.current = snap;
      const persist: SessionPersist = {
        id: snap.id,
        initial: { i: snap.i, results: snap.results, stepState: rehydrate<Record<string, unknown>>(snap.stepState, ds) },
        notice,
        onReplan: onNew,
        save: (st, immediate) => {
          const cur = snapRef.current;
          if (!cur) return;
          const next: SessionSnapshot = {
            ...cur,
            i: st.i,
            results: st.results,
            status: st.status,
            stepState: dehydrate(st.stepState, ds) as Record<string, unknown>,
            completedAt: st.status === 'abgeschlossen' ? (cur.completedAt ?? Date.now()) : undefined,
          };
          snapRef.current = next;
          saveSession(next, immediate);
        },
      };
      setView({ plan, persist });
    })();
    // einmal je Aufruf
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, !!model, !!items, ready, points === null, !!areas]);

  // Gebiet gewechselt, solange das Training noch nicht begonnen hat → neu planen
  const areaKey = settings.areaKey;
  useEffect(() => {
    const cur = snapRef.current;
    if (view && cur && cur.status === 'geplant' && cur.areaKey !== areaKey) onNew();
  }, [areaKey, view, onNew]);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !view) return <Loading text="Stelle dein Training zusammen …" />;
  return <SessionRunner ds={ds} plan={view.plan} title="Tagestraining" persist={view.persist} />;
}
