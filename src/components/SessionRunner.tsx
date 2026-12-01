import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Dataset } from '../data/dataset';
import type { Plan } from '../learning/planner';
import type { SessionStatus, StepResult } from '../learning/sessionStore';
import { QuizRunner } from '../modules/QuizRunner';
import { NetworkRunner } from '../modules/NetworkRunner';
import { RouteRunner } from '../modules/RouteRunner';
import { SimStageRunner } from '../modules/SimStageRunner';
import { StepMemoryProvider, type StepMemory } from './StepMemory';
import { Page } from './Layout';
import { pct } from './ui';

const KIND_LABEL = { quiz: 'Straßenquiz', net: 'Kreuzungen/Netz', route: 'Route', sim: 'Simulation' };

/** Fortsetzbare Sitzung: Anfangszustand und Speicherfunktion (Tagestraining) */
export interface SessionPersist {
  id: string;
  initial?: { i: number; results: StepResult[]; stepState: Record<string, unknown> };
  save(state: { i: number; results: StepResult[]; stepState: Record<string, unknown>; status: SessionStatus }, immediate?: boolean): void;
  /** Hinweis (z. B. „fortgesetzt“), bis zum nächsten Schritt sichtbar */
  notice?: string | null;
  /** neuen Plan zusammenstellen (vor dem Start und nach dem Abschluss angeboten) */
  onReplan?: () => void;
}

const wide = () => typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 900px) and (min-height: 561px)').matches;

/** Führt einen Trainingsplan Schritt für Schritt aus und zeigt, warum jeder Schritt gewählt wurde. */
export function SessionRunner({ ds, plan, title, persist, onAgain, againLabel = 'Weiteres Training', autoStart }: { ds: Dataset; plan: Plan; title: string; persist?: SessionPersist; onAgain?: () => void; againLabel?: string; autoStart?: boolean }) {
  const [i, setI] = useState(persist?.initial?.i ?? (autoStart && plan.steps.length ? 0 : -1));
  const [results, setResults] = useState<StepResult[]>(persist?.initial?.results ?? []);
  // Begründung: am PC sichtbar, auf dem Handy auf Wunsch (spart Platz für Karte und Antworten)
  const [showWhy, setShowWhy] = useState(wide);
  const [notice, setNotice] = useState(persist?.notice ?? null);
  // Gedächtnis des aktuellen Schritts (Antworten, Eingaben …) – wird mit dem Zwischenstand gespeichert
  const stepState = useRef<Record<string, unknown>>(persist?.initial?.stepState ?? {});
  const getters = useRef(new Map<string, () => unknown>());
  const stateRef = useRef({ i, results });
  stateRef.current = { i, results };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const nSteps = plan.steps.length;

  const save = useCallback(
    (immediate = false) => {
      const p = persistRef.current;
      if (!p) return;
      for (const [name, g] of getters.current) stepState.current[name] = g();
      const { i: k, results: r } = stateRef.current;
      const status: SessionStatus = k < 0 ? 'geplant' : k >= nSteps ? 'abgeschlossen' : 'laufend';
      p.save({ i: k, results: r, stepState: { ...stepState.current }, status }, immediate);
    },
    [nSteps],
  );

  const sessionId = persist?.id;
  const memory: StepMemory | null = useMemo(() => {
    if (!sessionId) return null;
    return {
      key: `${sessionId}:${i}`,
      get: <T,>(name: string) => stepState.current[name] as T | undefined,
      set: (name, v) => {
        if (stateRef.current.i !== i) return; // verspätete Meldung eines bereits verlassenen Schritts
        stepState.current[name] = v;
        save();
      },
      track: (name, g) => {
        getters.current.set(name, g);
        return () => {
          if (getters.current.get(name) === g) getters.current.delete(name);
        };
      },
    };
  }, [sessionId, i, save]);

  // Schrittwechsel und Ergebnisse sofort speichern
  useEffect(() => {
    save(true);
  }, [i, results, save]);

  const goTo = (k: number, r: StepResult[]) => {
    stepState.current = {};
    getters.current.clear();
    stateRef.current = { i: k, results: r };
    setNotice(null);
    setResults(r);
    setI(k);
  };
  const done = (score: number | null) => {
    const { i: k, results: r } = stateRef.current;
    if (k < 0 || k >= nSteps) return;
    goTo(k + 1, [...r, { title: plan.steps[k].title, score }]);
  };
  const stop = () => {
    if (!confirm('Training jetzt beenden? Deine bisherigen Antworten bleiben gespeichert; offene Schritte entfallen.')) return;
    const { i: k, results: r } = stateRef.current;
    goTo(nSteps, [...r, ...plan.steps.slice(k).map((s) => ({ title: `${s.title} (nicht bearbeitet)`, score: null }))]);
  };

  if (i < 0)
    return (
      <Page title={title}>
        {notice && <p className="notice small">{notice}</p>}
        <div className="card goal" data-testid="plan-goal">
          {plan.goal}
        </div>
        {plan.steps.length === 0 ? (
          <p className="notice">Keine passenden Aufgaben gefunden. Wähle ein anderes Gebiet oder trainiere zuerst ein paar Straßen.</p>
        ) : (
          <ol className="plan-list">
            {plan.steps.map((s, k) => (
              <li key={k}>
                <strong>{s.title}</strong> <span className="pill">{KIND_LABEL[s.kind]}</span>
                <div className="reason">Warum: {s.reason}</div>
              </li>
            ))}
          </ol>
        )}
        <div className="row wrap">
          {plan.steps.length > 0 && (
            <button type="button" className="btn primary big" onClick={() => goTo(0, [])} data-testid="plan-start">
              Los geht’s
            </button>
          )}
          {persist?.onReplan && (
            <button type="button" className="btn" onClick={persist.onReplan} data-testid="plan-replan">
              Neu zusammenstellen
            </button>
          )}
        </div>
      </Page>
    );
  if (i >= nSteps)
    return (
      <Page title={`${title} abgeschlossen`}>
        {notice && <p className="notice small">{notice}</p>}
        <div className="card summary" data-testid="daily-summary">
          <table className="table">
            <tbody>
              {results.map((r, k) => (
                <tr key={k}>
                  <td>{r.title}</td>
                  <td className="num">{r.score === null ? '–' : pct(r.score)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row wrap">
            <Link className="btn primary" to="/uebersicht">
              Ortskenntnis-Karte ansehen
            </Link>
            <Link className="btn" to="/">
              Zur Startseite
            </Link>
            {(persist?.onReplan ?? onAgain) && (
              <button type="button" className="btn" onClick={persist?.onReplan ?? onAgain} data-testid="daily-again">
                {againLabel}
              </button>
            )}
          </div>
        </div>
      </Page>
    );
  const step = plan.steps[i];
  const runner = (
    <>
      {step.kind === 'quiz' && <QuizRunner key={i} ds={ds} streets={step.streets!} area={step.area} hideLabels={step.hideLabels} embedded onDone={(s) => done(s.avgScore)} />}
      {step.kind === 'net' && <NetworkRunner key={i} ds={ds} tasks={step.tasks!} area={step.area} embedded onDone={(s) => done(s.avgScore)} />}
      {step.kind === 'route' && <RouteRunner key={i} ds={ds} task={step.task!} embedded onDone={(fb) => done(fb?.score ?? null)} />}
      {step.kind === 'sim' && <SimStageRunner key={i} ds={ds} stage={step.simStage ?? 1} area={step.area ?? null} embedded onDone={(v) => done(v)} />}
    </>
  );
  return (
    <div className="daily">
      <div className="daily-head">
        <span className="pill" data-testid="daily-step">
          <span className="step-word">Schritt </span>
          {i + 1}/{nSteps}
        </span>
        <span className="daily-title" title={step.reason}>
          {step.title}
        </span>
        <button type="button" className="link-btn small" onClick={() => setShowWhy((v) => !v)} aria-expanded={showWhy} data-testid="daily-why">
          Warum?
        </button>
        <button type="button" className="link-btn small" onClick={() => done(null)}>
          Überspringen
        </button>
        {(persist || onAgain) && (
          <button type="button" className="link-btn small" onClick={stop} data-testid="daily-stop">
            Beenden
          </button>
        )}
      </div>
      {(showWhy || notice) && (
        <div className="daily-reason reason small" data-testid="daily-reason">
          {notice && <strong data-testid="daily-notice">{notice} </strong>}
          {showWhy && <>Warum: {step.reason}</>}
        </div>
      )}
      {memory ? (
        <StepMemoryProvider key={memory.key} value={memory}>
          {runner}
        </StepMemoryProvider>
      ) : (
        runner
      )}
    </div>
  );
}
