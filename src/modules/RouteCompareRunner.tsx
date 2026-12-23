import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { formatDistance, pointAlong, type LngLat } from '../geo/geo';
import { persistAnswer } from '../learning/answerQueue';
import { MapView, type MapHandle } from '../map/MapView';
import { describeRoute, formatDuration } from '../routing/evaluate';
import { pathGeometry, plausibleRoutes, type Path } from '../routing/graph';
import { generateRouteTask, withOwnStart, type RouteTask } from '../tasks/routeTasks';
import { lineLength } from '../geo/geo';
import { DelayedChoices } from '../components/UndoBar';
import { InfoPanel } from '../components/InfoPanel';
import { StartNote } from '../components/StreetClues';

const COLORS = ['#1c7ed6', '#7048e8', '#0ca678'];
const LETTERS = ['A', 'B', 'C'];

/** Routen vergleichen: Welche ist die kürzeste, welche die schnellste? (geschätzte Zeiten aus Tempolimits) */
export function RouteCompareRunner({ ds, area, onDone, from }: { ds: Dataset; area: AreaFilter | null; onDone?: (score: number) => void; from?: { node: number; label: string; point?: LngLat } }) {
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [answers, setAnswers] = useState<{ kurz?: number; schnell?: number }>({});
  const t0 = useRef(performance.now());
  const data = useMemo(() => {
    for (let k = 0; k < 15; k++) {
      const t0: RouteTask | null = generateRouteTask(ds, { difficulty: 2, area, intersectionsOnly: true, from: from ? { node: from.node } : undefined });
      if (!t0) continue;
      const task = from ? withOwnStart(t0, from) : t0;
      const refs = plausibleRoutes(ds, task.start.node, task.target.node, 3);
      if (refs.length < 2) continue;
      const lens = refs.map((r) => r.len).sort((a, b) => a - b);
      if (lens[1] / lens[0] < 1.06) continue; // sonst nicht sinnvoll unterscheidbar
      const routes: Path[] = refs.map((r) => ({ ...r }));
      const order = routes.map((_, i) => i).sort(() => Math.random() - 0.5);
      const shuffled = order.map((i) => routes[i]);
      const shortest = shuffled.reduce((b, r, i) => (r.len < shuffled[b].len ? i : b), 0);
      const fastest = shuffled.reduce((b, r, i) => (r.time < shuffled[b].time ? i : b), 0);
      return { task, routes: shuffled, shortest, fastest };
    }
    return null;
  }, [ds, area, from?.node]);

  useEffect(() => {
    if (!handle || !data) return;
    const labels: { p: LngLat; text: string; tone: 'info' }[] = [];
    data.routes.forEach((r, i) => {
      const g = pathGeometry(ds, r.steps);
      handle.setLines(`r${i}`, [{ coords: [g], color: COLORS[i], width: 5, opacity: 0.85, casing: true }]);
      labels.push({ p: pointAlong(g, lineLength(g) * (0.3 + 0.2 * i)), text: `Route ${LETTERS[i]}`, tone: 'info' });
    });
    handle.setLabels('letters', labels);
    handle.setPoints('ends', [
      { p: data.task.start.point, color: '#2f9e44', radius: 9 },
      { p: data.task.target.point, color: '#e03131', radius: 9 },
    ]);
    handle.fit(data.routes.flatMap((r) => pathGeometry(ds, r.steps)), { padding: 40, maxZoom: 16, bar: true });
  }, [handle, data, ds]);

  const done = answers.kurz !== undefined && answers.schnell !== undefined;
  useEffect(() => {
    if (!done || !data) return;
    const score = ((answers.kurz === data.shortest ? 1 : 0) + (answers.schnell === data.fastest ? 1 : 0)) / 2;
    persistAnswer({
      id: `route:${data.task.id}`, kind: 'route', ref: data.task.id, label: `${data.task.start.label} → ${data.task.target.label}`, module: 'route', score, ms: performance.now() - t0.current, slowMs: 90000,
      errorType: score < 0.5 ? 'umweg' : undefined, detail: { input: 'vergleich' },
      streets: [...new Set(data.routes.flatMap((r) => r.steps.map((s) => ds.edges[s.edge].street)).filter((x) => x >= 0))].slice(0, 30).map((i) => ds.streets[i].id),
    });
  }, [done, data, answers, ds]);

  if (!data) return <p className="muted">Für dieses Gebiet ließ sich kein Routenvergleich mit unterschiedlichen Routen erzeugen.</p>;
  const question = answers.kurz === undefined ? 'Welche Route ist am kürzesten?' : answers.schnell === undefined ? 'Welche ist voraussichtlich am schnellsten (Tempolimits, Abbiegen)?' : 'Auflösung';
  const score = ((answers.kurz === data.shortest ? 1 : 0) + (answers.schnell === data.fastest ? 1 : 0)) / 2;
  return (
    <div className="trainer">
      <InfoPanel
        id="aufgabe"
        title="Vergleich"
        summary={question}
        className="task-bar"
        head={
          <div className="task-q" data-testid="compare-question">
            {question}
          </div>
        }
      >
        <div className="route-ends">
          <div>
            <span className="dot" style={{ background: '#2f9e44' }} /> <strong>{data.task.start.label}</strong>
          </div>
          <div>
            <span className="dot" style={{ background: '#e03131' }} /> <strong>{data.task.target.label}</strong>
          </div>
          <StartNote ds={ds} start={data.task.start} />
        </div>
      </InfoPanel>
      <MapView ds={ds} onReady={setHandle} className="trainer-map" />
      {!done && <DelayedChoices key={answers.kurz === undefined ? 'kurz' : 'schnell'} options={data.routes.map((_, i) => `Route ${LETTERS[i]}`)} onPick={(_o, i) => setAnswers((a) => (a.kurz === undefined ? { kurz: i } : { ...a, schnell: i }))} />}
      {done && (
        <InfoPanel
          id="loesung"
          title="Lösung"
          summary={`Kürzeste: ${LETTERS[data.shortest]} · Schnellste: ${LETTERS[data.fastest]}`}
          className="sheet"
          testId="compare-feedback"
          head={
            <div className="sheet-head">
              <strong>{score === 1 ? 'Beides richtig' : score ? 'Teilweise richtig' : 'Nicht richtig'}</strong>
              <span>{Math.round(score * 100)} %</span>
            </div>
          }
          footer={
            <button type="button" className="btn primary block" onClick={() => onDone?.(score)} data-testid="compare-done">
              Weiter
            </button>
          }
        >
          <ul className="feedback-list">
            <li className={answers.kurz === data.shortest ? 'tone-text-ok' : 'tone-text-bad'}>Kürzeste: Route {LETTERS[data.shortest]} {answers.kurz === data.shortest ? '✓' : `(du: ${LETTERS[answers.kurz!]})`}</li>
            <li className={answers.schnell === data.fastest ? 'tone-text-ok' : 'tone-text-bad'}>Schnellste: Route {LETTERS[data.fastest]} {answers.schnell === data.fastest ? '✓' : `(du: ${LETTERS[answers.schnell!]})`}</li>
            {data.routes.map((r, i) => (
              <li key={i}>
                <span className="swatch" style={{ background: COLORS[i] }} /> Route {LETTERS[i]}: {formatDistance(r.len)}, ca. {formatDuration(r.time)}
                <div className="muted small">{describeRoute(ds, r.steps).filter((x) => x.len > 60).map((x) => x.name).slice(0, 6).join(' → ')}</div>
              </li>
            ))}
          </ul>
        </InfoPanel>
      )}
    </div>
  );
}
