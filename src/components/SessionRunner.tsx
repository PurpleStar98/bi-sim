import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Dataset } from '../data/dataset';
import type { Plan } from '../learning/planner';
import { QuizRunner } from '../modules/QuizRunner';
import { NetworkRunner } from '../modules/NetworkRunner';
import { RouteRunner } from '../modules/RouteRunner';
import { SimStageRunner } from '../modules/SimStageRunner';
import { Page } from './Layout';
import { pct } from './ui';

const KIND_LABEL = { quiz: 'Straßenquiz', net: 'Kreuzungen/Netz', route: 'Route', sim: 'Simulation' };

/** Führt einen Trainingsplan Schritt für Schritt aus und zeigt, warum jeder Schritt gewählt wurde. */
export function SessionRunner({ ds, plan, title }: { ds: Dataset; plan: Plan; title: string }) {
  const [i, setI] = useState(-1);
  const [results, setResults] = useState<{ title: string; score: number | null }[]>([]);
  const done = (score: number | null) => {
    setResults((r) => [...r, { title: plan.steps[i].title, score }]);
    setI(i + 1);
  };
  if (i < 0)
    return (
      <Page title={title}>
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
        {plan.steps.length > 0 && (
          <button type="button" className="btn primary big" onClick={() => setI(0)} data-testid="plan-start">
            Los geht’s
          </button>
        )}
      </Page>
    );
  if (i >= plan.steps.length)
    return (
      <Page title={`${title} abgeschlossen`}>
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
          </div>
        </div>
      </Page>
    );
  const step = plan.steps[i];
  return (
    <div className="daily">
      <div className="daily-head">
        <span className="pill">
          Schritt {i + 1}/{plan.steps.length}
        </span>
        <span title={step.reason}>{step.title}</span>
        <button type="button" className="link-btn small" onClick={() => done(null)}>
          Überspringen
        </button>
      </div>
      <div className="daily-reason reason">Warum: {step.reason}</div>
      {step.kind === 'quiz' && <QuizRunner key={i} ds={ds} streets={step.streets!} area={step.area} embedded onDone={(s) => done(s.avgScore)} />}
      {step.kind === 'net' && <NetworkRunner key={i} ds={ds} tasks={step.tasks!} area={step.area} embedded onDone={(s) => done(s.avgScore)} />}
      {step.kind === 'route' && <RouteRunner key={i} ds={ds} task={step.task!} embedded onDone={(fb) => done(fb?.score ?? null)} />}
      {step.kind === 'sim' && <SimStageRunner key={i} ds={ds} stage={step.simStage ?? 1} area={step.area ?? null} embedded onDone={(v) => done(v)} />}
    </div>
  );
}
