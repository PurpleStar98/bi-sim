import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Dataset } from '../data/dataset';
import { dehydrate, discardRun, loadRun, newSessionId, rehydrate, restoreSteps, saveRun, serializeSteps, usableRun, type RunKey, type SessionSnapshot } from '../learning/sessionStore';
import type { Plan } from '../learning/planner';
import type { AreaFilter } from '../data/areas';
import type { SessionPersist } from './SessionRunner';
import { StepMemoryProvider, type StepMemory } from './StepMemory';

export interface RunState<P> {
  id: string;
  payload: P;
  /** Nummer der Einzelaufgabe innerhalb des Durchgangs (Simulation Stufe 1–3: jede Aufgabe ein Schritt) */
  step: number;
  /** gesetzt, wenn der Durchgang aus einem gespeicherten Zwischenstand fortgesetzt wurde */
  resumed: boolean;
}

/**
 * Fortsetzbarer Durchgang eines Menüpunkts (Straßenquiz, Kreuzungen & Netz, Simulation, Routen).
 *
 * Gespeichert werden der Inhalt (payload: Straßen, Aufgaben, Stufe …) und der Zustand des Trainingsbausteins
 * (über StepMemory: Antworten, Eingaben, Tipps, erzeugter Startort …) – laufend und beim Verlassen sofort.
 * Nach Neuladen, geschlossenem Tab oder Rückkehr aus einem anderen Menüpunkt geht es genau dort weiter.
 * Maßgeblich bleibt die Datenbank: gewertete Antworten stehen dort sofort; der Zwischenstand dient nur dem
 * Fortsetzen (Antwortschlüssel verhindern doppelte Wertungen).
 */
export function useRun<P>(key: RunKey, ds: Dataset | null) {
  const [state, setState] = useState<{ loaded: boolean; run: RunState<P> | null }>({ loaded: false, run: null });
  const snapRef = useRef<SessionSnapshot | null>(null);
  const stepState = useRef<Record<string, unknown>>({});
  const getters = useRef(new Map<string, () => unknown>());
  const dsRef = useRef(ds);
  dsRef.current = ds;

  useEffect(() => {
    if (!ds) return;
    let alive = true;
    loadRun(key).then((s) => {
      if (!alive) return;
      if (usableRun(key, s, ds) && s.payload !== undefined) {
        try {
          const payload = rehydrate<P>(s.payload, ds);
          stepState.current = rehydrate<Record<string, unknown>>(s.stepState ?? {}, ds);
          snapRef.current = s;
          getters.current.clear();
          setState({ loaded: true, run: { id: s.id, payload, step: s.i ?? 0, resumed: true } });
          return;
        } catch (e) {
          discardRun(key, e);
        }
      }
      setState({ loaded: true, run: null });
    });
    return () => {
      alive = false;
    };
  }, [ds, key]);

  const persist = (immediate = false) => {
    const s = snapRef.current;
    const d = dsRef.current;
    if (!s || !d) return;
    for (const [n, g] of getters.current) stepState.current[n] = g();
    const next = { ...s, stepState: dehydrate(stepState.current, d) as Record<string, unknown> };
    snapRef.current = next;
    saveRun(key, next, immediate);
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;

  /** Neuen Durchgang beginnen (ersetzt einen alten) */
  const begin = (payload: P, meta: { title?: string; areaKey?: string; areaName?: string; total?: number }) => {
    const d = dsRef.current;
    if (!d) return;
    const now = Date.now();
    const s: SessionSnapshot = {
      v: 1,
      key,
      id: newSessionId(),
      data: d.meta.builtAt,
      createdAt: now,
      updatedAt: now,
      status: 'laufend',
      areaKey: meta.areaKey ?? '',
      areaName: meta.areaName ?? '',
      title: meta.title,
      goal: meta.title ?? '',
      steps: [],
      i: 0,
      results: [],
      stepState: {},
      payload: dehydrate(payload, d),
      total: meta.total,
    };
    snapRef.current = s;
    stepState.current = {};
    getters.current.clear();
    saveRun(key, s, true);
    setState({ loaded: true, run: { id: s.id, payload, step: 0, resumed: false } });
  };

  /** Nächste Einzelaufgabe im selben Durchgang (eigener Zwischenstand, neue Antwortschlüssel) */
  const nextStep = (payload?: P) => {
    const s = snapRef.current;
    const d = dsRef.current;
    if (!s || !d) return;
    const p = payload ?? (rehydrate<P>(s.payload, d) as P);
    stepState.current = {};
    getters.current.clear();
    const next: SessionSnapshot = { ...s, i: (s.i ?? 0) + 1, stepState: {}, payload: dehydrate(p, d) };
    snapRef.current = next;
    saveRun(key, next, true);
    setState({ loaded: true, run: { id: s.id, payload: p, step: next.i, resumed: false } });
  };

  /** Inhalt ändern, ohne den Schritt zu wechseln (z. B. Ergebnisliste der bisherigen Aufgaben) */
  const updatePayload = (payload: P) => {
    const s = snapRef.current;
    const d = dsRef.current;
    if (!s || !d) return;
    snapRef.current = { ...s, payload: dehydrate(payload, d) };
    persistRef.current(true);
    setState((st) => (st.run ? { loaded: true, run: { ...st.run, payload } } : st));
  };

  /** Durchgang beenden (abgeschlossen oder abgebrochen) – Antworten sind bereits gespeichert */
  const end = () => {
    snapRef.current = null;
    stepState.current = {};
    getters.current.clear();
    saveRun(key, null, true);
    setState({ loaded: true, run: null });
  };

  const run = state.run;
  const runId = run?.id;
  const runStep = run?.step;
  const memory: StepMemory | null = useMemo(() => {
    if (!runId || runStep === undefined) return null;
    return {
      key: `${runId}:${runStep}`,
      get: <T,>(name: string) => stepState.current[name] as T | undefined,
      set: (name, v) => {
        // verspätete Meldung eines bereits beendeten Durchgangs oder Schritts ignorieren
        const s = snapRef.current;
        if (!s || s.id !== runId || (s.i ?? 0) !== runStep) return;
        stepState.current[name] = v;
        persistRef.current();
      },
      track: (name, g) => {
        getters.current.set(name, g);
        return () => {
          if (getters.current.get(name) === g) getters.current.delete(name);
        };
      },
    };
  }, [runId, runStep]);

  return { loaded: state.loaded, run, memory, begin, nextStep, updatePayload, end };
}

/**
 * Rahmen eines laufenden Durchgangs: schmale Kopfzeile (Titel, Hinweis „Fortgesetzt“, Beenden) und das
 * Gedächtnis für den Trainingsbaustein.
 */
export function RunFrame({ title, resumed, memory, onEnd, children, progress }: { title: string; resumed: boolean; memory: StepMemory | null; onEnd: () => void; children: ReactNode; progress?: string }) {
  const [showNotice, setShowNotice] = useState(resumed);
  useEffect(() => {
    if (!resumed) return;
    const t = setTimeout(() => setShowNotice(false), 6000);
    return () => clearTimeout(t);
  }, [resumed]);
  return (
    <div className="daily run-frame">
      <div className="daily-head">
        <span className="daily-title">{title}</span>
        {progress && <span className="pill">{progress}</span>}
        {showNotice && (
          <span className="run-notice small" data-testid="run-notice" role="status">
            Fortgesetzt – nichts verloren
          </span>
        )}
        <button
          type="button"
          className="link-btn small"
          onClick={() => {
            if (confirm(`${title} beenden? Bereits gewertete Antworten bleiben gespeichert.`)) onEnd();
          }}
          data-testid="run-end"
        >
          Beenden
        </button>
      </div>
      {memory ? (
        <StepMemoryProvider key={memory.key} value={memory}>
          {children}
        </StepMemoryProvider>
      ) : (
        children
      )}
    </div>
  );
}

// ------------------------------------------------------------ Plan-basierte Sitzungen (Fokus, Nachbarstraßen)

/** Neuer Zwischenstand für einen Plan (Tagestraining, Fokus-Training, Nachbarstraßen) */
export function newPlanSnapshot(key: RunKey, plan: Plan, ds: Dataset, meta: { title: string; areaKey?: string; areaName?: string; payload?: unknown; started?: boolean }): SessionSnapshot {
  const now = Date.now();
  return {
    v: 1,
    key,
    id: newSessionId(),
    data: ds.meta.builtAt,
    createdAt: now,
    updatedAt: now,
    status: meta.started ? 'laufend' : 'geplant',
    areaKey: meta.areaKey ?? '',
    areaName: meta.areaName ?? '',
    title: meta.title,
    goal: plan.goal,
    steps: serializeSteps(plan, ds),
    i: meta.started ? 0 : -1,
    results: [],
    stepState: {},
    payload: meta.payload,
  };
}

/** Speicheranbindung des SessionRunner für einen Plan-Zwischenstand */
export function planPersist(key: RunKey, snap: SessionSnapshot, ds: Dataset, opts: { notice?: string | null; onReplan?: () => void } = {}): SessionPersist {
  let cur: SessionSnapshot = snap;
  return {
    id: snap.id,
    initial: { i: snap.i, results: snap.results, stepState: rehydrate<Record<string, unknown>>(snap.stepState, ds) },
    notice: opts.notice ?? null,
    onReplan: opts.onReplan,
    save: (st, immediate) => {
      cur = {
        ...cur,
        i: st.i,
        results: st.results,
        status: st.status,
        stepState: dehydrate(st.stepState, ds) as Record<string, unknown>,
        completedAt: st.status === 'abgeschlossen' ? (cur.completedAt ?? Date.now()) : undefined,
      };
      saveRun(key, cur, immediate);
    },
  };
}

/** Plan aus einem Zwischenstand wiederherstellen (Gebiete der Schritte exakt) */
export function planFromSnapshot(snap: SessionSnapshot, ds: Dataset, sessionArea: AreaFilter | null): Plan {
  return { goal: snap.goal, steps: restoreSteps(snap.steps, ds, sessionArea) };
}
