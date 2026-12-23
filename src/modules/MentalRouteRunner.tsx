import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import { formatDistance } from '../geo/geo';
import { persistAnswer } from '../learning/answerQueue';
import { logError } from '../storage/errorLog';
import { useSessionLog } from '../learning/session';
import { MapView, type MapHandle } from '../map/MapView';
import { describeRoute, evaluateRoute, formatDuration, type RouteFeedback } from '../routing/evaluate';
import { pathGeometry, shortestPath } from '../routing/graph';
import { applyTips, tipDetail, tipsRoute } from '../learning/tips';
import { useSettings } from '../settings/settings';
import { makeTipsCtl, TipButton, TipList } from '../components/Tips';
import { useAnswerKey, useStepState } from '../components/StepMemory';
import { routeFromSequence, type SequenceResult } from '../routing/sequence';
import type { RouteTask } from '../tasks/routeTasks';
import { NameInput } from '../components/NameInput';
import { Hint } from '../components/ui';
import { InfoPanel } from '../components/InfoPanel';
import { placeStreets, StartNote, StreetCluesPanel, useStreetClues } from '../components/StreetClues';

const REF_COLORS = ['#1c7ed6', '#7048e8', '#0ca678'];

/**
 * Mentale Routenplanung: Start und Ziel werden nur genannt, die Karte ist ausgeblendet.
 * Du gibst die Straßen in Fahrreihenfolge ein; danach wird die Route rekonstruiert, geprüft und gezeigt.
 */
export function MentalRouteRunner({ ds, task, onDone, embedded, suggestions = true, startStreet }: { ds: Dataset; task: RouteTask; onDone?: (score: number | null) => void; embedded?: boolean; suggestions?: boolean; startStreet?: string | null }) {
  // Startstraße des eigenen Startpunkts als Vorbelegung (nur ein Vorschlag – mit ✕ entfernbar)
  // fortsetzbar (Tagestraining): bereits eingegebene Straßen und Tipps bleiben nach einer Unterbrechung erhalten
  const [seq, setSeq] = useStepState<string[]>('mental.seq', () => (startStreet ? [startStreet] : []));
  const prefilled = !!startStreet && seq[0] === startStreet;
  const { settings } = useSettings();
  const keyStreets = useMemo(() => {
    // tragende Straßen der schnellsten Route (ohne erste Straße und Zielstraßen) – für Tipps
    const p = shortestPath(ds, task.start.node, task.target.node, 'car-time', { startStep: task.startStep });
    if (!p) return [];
    const parts = describeRoute(ds, p.steps).filter((x) => x.len > 250 && x.name);
    const endNames = new Set(ds.adj[task.target.node].map((e) => ds.edgeName(ds.edges[e])));
    return [...new Set(parts.slice(1).map((x) => x.name))].filter((n) => !endNames.has(n) && n !== startStreet);
  }, [ds, task, startStreet]);
  const tipList = useMemo(() => (settings.tipsEnabled ? tipsRoute(keyStreets) : []), [settings.tipsEnabled, keyStreets]);
  const [tipsN, setTipsN] = useStepState('mental.tipsN', 0);
  const [checked, setChecked] = useStepState('mental.checked', false);
  const answerKey = useAnswerKey();
  const [input, setInput] = useStepState('mental.input', '');
  const [result, setResult] = useState<{ seqRes: SequenceResult; fb: RouteFeedback | null; score: number | null } | null>(null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const t0 = useRef(0);
  const session = useSessionLog('route');
  const allNames = useMemo(() => [...new Set(ds.streets.map((s) => s.name))].sort((a, b) => a.localeCompare(b, 'de')), [ds]);
  useEffect(() => {
    t0.current = performance.now();
  }, [task]);

  const add = () => {
    const v = input.trim();
    if (!v) return;
    const exact = allNames.find((n) => n.toLowerCase() === v.toLowerCase()) ?? v;
    setSeq((s) => [...s, exact]);
    setInput('');
  };

  const tips = makeTipsCtl(tipList, tipsN, setTipsN, checked);
  const clueStreets = useMemo(() => [...placeStreets(ds, task.target, 'Ziel'), ...placeStreets(ds, task.start, 'Start')], [ds, task]);
  const clues = useStreetClues(ds, clueStreets);
  const helps = [...tips.used, ...clues.used];
  const check = async () => {
    setChecked(true);
    const seqRes = routeFromSequence(ds, seq, task.start.node, task.target.node);
    let fb: RouteFeedback | null = null;
    let score: number | null = 0;
    if (seqRes.path && seqRes.path.steps.length) {
      fb = evaluateRoute(ds, seqRes.path.steps, task.start.node, task.target.node, { startStep: task.startStep });
      score = fb.score === null ? null : fb.score * Math.min(1, 0.3 + (0.7 * seqRes.coverage) / 0.85);
    }
    if (seqRes.breaks.length && score !== null) score = Math.min(score, 0.4);
    const raw = score;
    if (score !== null) score = applyTips(score, helps);
    const ms = performance.now() - t0.current;
    if (score !== null) {
      const ids = seq.map((n) => ds.byStreetName.get(n)?.[0]?.id).filter((x): x is string => !!x);
      persistAnswer({
        id: `route:${task.id}`, kind: 'route', ref: task.id, label: `${task.start.label} → ${task.target.label}`, module: 'route', score, ms, slowMs: 300000, dedupeKey: answerKey('mental'),
        errorType: seqRes.breaks.length || seqRes.coverage < 0.6 ? 'zusammenhang' : fb?.turnIssues.length || fb?.onewayViolations.length ? 'route-unfahrbar' : 'umweg',
        detail: { input: 'mental', sequence: seq, coverage: seqRes.coverage, ...(startStreet ? { startStreet, startStreetKept: prefilled } : {}), ...tipDetail(raw ?? 0, helps) }, streets: ids,
      });
      session.log(score, ms);
      session.finish().catch((e) => logError('Trainingseinheit speichern', e, { silent: true }));
    }
    setResult({ seqRes, fb, score });
  };

  // wiederaufgenommen nach dem Prüfen: Auswertung erneut anzeigen (ohne doppeltes Lernereignis)
  useEffect(() => {
    if (checked && !result) check();
    // nur beim Start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!handle || !result) return;
    handle.clear();
    result.fb?.references.forEach((r, i) => handle.setLines(`ref${i}`, [{ coords: [pathGeometry(ds, r.steps)], color: REF_COLORS[i], width: 4, opacity: 0.75, dash: i ? [2, 1] : undefined }]));
    if (result.seqRes.path) handle.setLines('user', [{ coords: [pathGeometry(ds, result.seqRes.path.steps)], color: '#e8590c', width: 6, casing: true }]);
    handle.setPoints('ends', [
      { p: task.start.point, color: '#2f9e44', radius: 9 },
      { p: task.target.point, color: '#e03131', radius: 9 },
    ]);
    const streets = new Set<number>();
    for (const n of seq) for (const s of ds.byStreetName.get(n) ?? []) streets.add(s.idx);
    handle.setLabels(
      'names',
      [...streets].slice(0, 12).map((i) => ({ p: ds.streets[i].c, text: ds.streets[i].name, tone: 'info' as const })),
    );
    const pts = [task.start.point, task.target.point, ...(result.seqRes.path ? pathGeometry(ds, result.seqRes.path.steps) : [])];
    handle.fit(pts, { padding: 40, maxZoom: 16, sheet: true });
  }, [handle, result, ds, task, seq]);

  if (!result)
    return (
      <div className={`trainer mental ${embedded ? 'embedded' : ''}`} data-testid="mental-route">
        <InfoPanel
          id="aufgabe"
          title="Route"
          summary={`${task.start.label} → ${task.target.label}`}
          className="task-bar"
          head={
            <div className="task-meta">
              <span className="pill">Route im Kopf</span>
              <span className="muted small">Luftlinie {formatDistance(task.straight)}</span>
              <span className="grow" />
              <TipButton ctl={tips} />
            </div>
          }
        >
          <div className="route-ends">
            <div>
              <span className="dot" style={{ background: '#2f9e44' }} /> <strong>{task.start.label}</strong>
            </div>
            <div>
              <span className="dot" style={{ background: '#e03131' }} /> <strong>{task.target.label}</strong>
            </div>
            <StartNote ds={ds} start={task.start} />
          </div>
          <Hint>Keine Karte: Über welche Straßen fährst du? Gib sie in Fahrreihenfolge ein (erste Straße = die, auf der du losfährst).</Hint>
          {prefilled && (
            <div className="task-hint" data-testid="start-street-hint">
              Startstraße „{startStreet}“ vom Startpunkt vorausgefüllt – mit ✕ entfernen, falls du anders losfährst.
            </div>
          )}
          <TipList ctl={tips} />
          <StreetCluesPanel ctl={clues} note="Jeder Hinweis zählt als kleine Hilfe (−3 %)." />
        </InfoPanel>
        <div className="mental-body">
          <ol className="seq-list" data-testid="seq-list">
            {seq.map((n, i) => (
              <li key={`${n}-${i}`}>
                <span className="grow">{n}</span>
                <button type="button" className="icon-btn" aria-label={`${n} entfernen`} onClick={() => setSeq((s) => s.filter((_, k) => k !== i))}>
                  ✕
                </button>
              </li>
            ))}
          </ol>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <div className="grow">
              <NameInput value={input} onChange={setInput} names={suggestions ? allNames : []} placeholder={seq.length ? 'nächste Straße' : 'erste Straße'} testId="seq-input" />
            </div>
            <button type="submit" className="btn" disabled={!input.trim()} data-testid="seq-add">
              + Hinzufügen
            </button>
          </form>
          <button type="button" className="btn primary big" disabled={!seq.length} onClick={check} data-testid="seq-check">
            Route prüfen
          </button>
        </div>
      </div>
    );

  const { seqRes, fb, score } = result;
  const verdict = !seqRes.path ? 'Keine Route möglich' : (fb?.verdict ?? 'Ausgewertet');
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title="Route"
        summary={`${task.start.label} → ${task.target.label}`}
        className="task-bar"
        head={
          <div className="task-q">
            {task.start.label} → {task.target.label}
          </div>
        }
      />
      <MapView ds={ds} onReady={setHandle} className="trainer-map" />
      <InfoPanel
        id="loesung"
        title="Lösung"
        summary={`${verdict}${score !== null ? ` · ${Math.round(score * 100)} %` : ''}`}
        className={`sheet tone-${score === null ? 'neutral' : score >= 0.7 ? 'ok' : score >= 0.45 ? 'warn' : 'bad'}`}
        testId="mental-feedback"
        head={
          <div className="sheet-head">
            <strong>{verdict}</strong>
            {score !== null && <span>{Math.round(score * 100)} %</span>}
          </div>
        }
        footer={
          onDone && (
            <button type="button" className="btn primary block" onClick={() => onDone(score)} data-testid="mental-done">
              Weiter
            </button>
          )
        }
      >
        <ul className="feedback-list">
          <li>Deine Folge: {seq.join(' → ')}</li>
          {clues.used.length > 0 && <li className="muted small">Mit {clues.used.length} Lagehinweis{clues.used.length === 1 ? '' : 'en'} (je −3 %).</li>}
          {seqRes.unknown.length > 0 && <li className="note">Unbekannte Namen: {seqRes.unknown.join(', ')}</li>}
          {seqRes.breaks.map(([a, b]) => (
            <li key={a + b} className="note">
              {a} und {b} treffen sich nicht direkt.
            </li>
          ))}
          {seqRes.path && (
            <li>
              <span className="swatch" style={{ background: '#e8590c' }} /> Rekonstruierte Route: {formatDistance(seqRes.path.len)}, ca. {formatDuration(seqRes.path.time)} · {Math.round(seqRes.coverage * 100)} % auf deinen Straßen
            </li>
          )}
          {seqRes.offSequence.filter((o) => o.len > 80).slice(0, 3).map((o) => (
            <li key={o.name} className="muted small">
              Zusätzlich nötig: {o.name} ({formatDistance(o.len)})
            </li>
          ))}
          {fb?.references.map((r, i) => (
            <li key={i}>
              <span className="swatch" style={{ background: REF_COLORS[i] }} /> {r.label}: {describeRoute(ds, r.steps).filter((x) => x.len > 60).map((x) => x.name).slice(0, 6).join(' → ')} ({formatDistance(r.len)})
            </li>
          ))}
          {fb?.notes.map((n, i) => (
            <li key={`n${i}`} className="note">
              {n}
            </li>
          ))}
        </ul>
      </InfoPanel>
    </div>
  );
}
