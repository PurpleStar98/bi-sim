import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Dataset } from '../data/dataset';
import { bearing, formatDistance, haversine, LocalProjection, type LngLat } from '../geo/geo';
import { scoreFromDistance } from '../learning/quiz';
import { persistAnswer } from '../learning/answerQueue';
import { logError } from '../storage/errorLog';
import { useAnswerKey, useStepState } from '../components/StepMemory';
import { useSessionLog } from '../learning/session';
import { MapView, type MapHandle } from '../map/MapView';
import { useOrientation } from '../map/useOrientation';
import { describeRoute, evaluateRoute, formatDuration, type RouteFeedback } from '../routing/evaluate';
import { nearestNode, pathGeometry, routeVia, shortestPath, type Step } from '../routing/graph';
import { applyTips, tipDetail, tipsLocate, tipsRoute } from '../learning/tips';
import { TipButton, TipList, useTips } from '../components/Tips';
import { drawTips } from '../map/overlays';
import { matchDrawing } from '../routing/mapMatch';
import type { RouteTask } from '../tasks/routeTasks';
import { OrientationBar, Segmented } from '../components/ui';
import { UndoBar, useDelayedCommit } from '../components/UndoBar';
import { useSettings } from '../settings/settings';
import { useKnownLabels } from '../map/useKnownLabels';
import type { MatchResult } from '../routing/mapMatch';
import { segmentChain, pathThroughSelection } from '../routing/selection';
import { InfoPanel } from '../components/InfoPanel';
import { OWN_GAP, placeStreets, StartNote, StreetCluesPanel, useStreetClues } from '../components/StreetClues';

type InputMode = 'draw' | 'segments' | 'via';
const REF_COLORS = ['#1c7ed6', '#7048e8', '#0ca678'];

interface Props {
  ds: Dataset;
  task: RouteTask;
  heading?: number | null; // z. B. aus der Simulation
  headingLabel?: string;
  onDone?: (fb: RouteFeedback | null) => void;
  onNewTask?: () => void;
  embedded?: boolean;
  /** Ziel wird nur genannt und muss zuerst auf der Karte gefunden werden */
  locateTarget?: boolean;
  onTargetFound?: (score: number) => void;
  info?: ReactNode;
}

export function RouteRunner({ ds, task, heading, headingLabel, onDone, onNewTask, embedded, locateTarget, onTargetFound, info }: Props) {
  const [handle, setHandle] = useState<MapHandle | null>(null);
  // fortsetzbar (Tagestraining): gezeichnete Linien, gewählte Abschnitte und Zwischenpunkte bleiben erhalten
  const [input, setInput] = useStepState<InputMode>('route.input', 'draw');
  const [drawing, setDrawing] = useState(true); // true = Zeichnen, false = Karte bewegen
  const [strokes, setStrokes] = useStepState<LngLat[][]>('route.strokes', []);
  const [selected, setSelected] = useStepState<number[]>('route.selected', []);
  const [via, setVia] = useStepState<number[]>('route.via', []);
  const answerKey = useAnswerKey();
  const [fb, setFb] = useState<RouteFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [found, setFound] = useStepState<{ dist: number; score: number; clues?: number } | null>('route.found', null);
  const finding = !!locateTarget && !found;
  const mppAtDraw = useRef(3);
  const t0 = useRef(performance.now());
  const session = useSessionLog('route');
  const dirToTarget = useMemo(() => bearing(task.start.point, task.target.point), [task]);
  const orient = useOrientation(handle, heading ?? dirToTarget, heading != null ? { initial: 'heading' } : {});
  const pendingCtl = useDelayedCommit();
  const { settings, update } = useSettings();
  const [matched, setMatched] = useState<MatchResult | null>(null);
  // bekannte Straßen beschriften – bei der Zielsuche nicht die Straßen am Ziel
  const targetStreets = useMemo(() => new Set(ds.intersections.find((i) => i.id === task.target.intersectionId)?.s ?? (task.target.street !== undefined ? [task.target.street] : [])), [ds, task]);
  const labels = useKnownLabels(ds, finding ? targetStreets : undefined);
  // Tipps: Zielsuche (Eingrenzung) bzw. Routenplanung (tragende Straßen der schnellsten Route)
  const keyStreets = useMemo(() => {
    const p = shortestPath(ds, task.start.node, task.target.node, 'car-time', { startStep: task.startStep });
    if (!p) return [];
    const ends = new Set([...ds.adj[task.start.node], ...ds.adj[task.target.node]].map((e) => ds.edgeName(ds.edges[e])));
    return [...new Set(describeRoute(ds, p.steps).filter((x) => x.len > 250 && x.name && !ends.has(x.name)).map((x) => x.name))];
  }, [ds, task]);
  const findTips = useTips(settings.tipsEnabled && locateTarget ? tipsLocate(ds, task.target.point, `${task.id}:find`) : [], `${task.id}:find`, !finding);
  const routeTipList = useMemo(() => (settings.tipsEnabled ? tipsRoute(keyStreets) : []), [settings.tipsEnabled, keyStreets]);
  const routeTips = useTips(routeTipList, `${task.id}:route`, !!fb);
  const tips = finding ? findTips : routeTips;
  // Lagehinweise zu Ziel- und Startstraße: bei der Zielsuche genutzte zählen dort, spätere bei der Route
  const clueStreets = useMemo(() => [...placeStreets(ds, task.target, 'Ziel'), ...placeStreets(ds, task.start, 'Start')], [ds, task]);
  const clues = useStreetClues(ds, clueStreets);
  const findHelps = [...findTips.used, ...clues.used];
  const routeClues = clues.used.slice(found?.clues ?? 0);
  const routeHelps = [...routeTips.used, ...routeClues];
  useEffect(() => {
    if (handle && finding) drawTips(handle, ds, findTips.used, { fit: true });
    else handle?.clear('tips');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, finding, findTips.n]);

  // Neue Aufgabe: Eingaben zurücksetzen (nicht erst, wenn die Karte fertig geladen ist –
  // sonst gingen Eingaben verloren, die schon vor dem „load“-Ereignis gemacht wurden)
  // Beim ersten Anzeigen nicht: eine fortgesetzte Aufgabe behält Zeichnung und gefundenes Ziel.
  const shownTask = useRef(task);
  useEffect(() => {
    if (shownTask.current === task) return;
    shownTask.current = task;
    setStrokes([]);
    setSelected([]);
    setVia([]);
    setFb(null);
    setFound(null);
    t0.current = performance.now();
  }, [task]);

  // Aufgabe auf der Karte darstellen
  useEffect(() => {
    if (!handle) return;
    handle.clear();
    if (finding) {
      // Ziel noch verborgen: Ausschnitt rund um den Start (2,5 km), unabhängig von der Lage des Ziels
      const pr = new LocalProjection(task.start.point[1], task.start.point[0]);
      handle.fit([pr.toLngLat(-2500, -2500), pr.toLngLat(2500, 2500)], { padding: 10, bearing: handle.map.getBearing() });
    } else handle.fit([task.start.point, task.target.point], { padding: 50, maxZoom: 16, bearing: handle.map.getBearing(), bar: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, task]);

  // Start/Ziel und Eingaben zeichnen
  useEffect(() => {
    if (!handle) return;
    handle.setPoints('ends', [{ p: task.start.point, color: '#2f9e44', radius: 9 }, ...(finding ? [] : [{ p: task.target.point, color: '#e03131', radius: 9 }])]);
    handle.setLabels('ends', [{ p: task.start.point, text: 'Start', tone: 'ok' }, ...(finding ? [] : [{ p: task.target.point, text: 'Ziel', tone: 'bad' as const }])]);
    // eigener Startpunkt abseits der befahrbaren Straße: Verbindung zum gespeicherten Punkt zeigen
    if (task.start.own && haversine(task.start.own, task.start.point) > OWN_GAP) handle.setLines('own-start', [{ coords: [[task.start.own, task.start.point]], color: '#2f9e44', width: 2, dash: [2, 2] }]);
  }, [handle, task, fb, finding]);

  // Live-Vorschau: welche Straßen die App in deiner Zeichnung erkennt (eigene Zeichnung, keine Lösung)
  useEffect(() => {
    if (input !== 'draw' || !strokes.length) {
      setMatched(null);
      return;
    }
    const t = setTimeout(() => setMatched(matchDrawing(ds, strokes.flat(), { radius: Math.max(20, Math.min(70, mppAtDraw.current * 14)) })), 10);
    return () => clearTimeout(t);
  }, [ds, strokes, input]);

  useEffect(() => {
    if (!handle || fb) return;
    handle.setLines('strokes', input === 'draw' ? [{ coords: strokes, color: '#e8590c', width: 3, opacity: matched ? 0.35 : 0.9 }] : []);
    handle.setLines('snapped', input === 'draw' && matched?.steps.length ? [{ coords: [pathGeometry(ds, matched.steps)], color: '#e8590c', width: 6, casing: true }] : []);
    handle.setLines('selected', input === 'segments' ? [{ coords: selected.map((e) => ds.edges[e].coords), color: '#e8590c', width: 6, casing: true }] : []);
    // Zwischenpunkte: nur gerade Verbindungslinien als Reihenfolge – keine berechnete Route (sonst wäre die Lösung sichtbar)
    handle.setLines('via', input === 'via' && via.length ? [{ coords: [[task.start.point, ...via.map((n) => ds.nodes[n]), task.target.point]], color: '#fd7e14', width: 2, dash: [2, 2] }] : []);
    handle.setPoints('via-pts', input === 'via' ? via.map((n) => ({ p: ds.nodes[n], color: '#fd7e14', radius: 7 })) : []);
  }, [handle, strokes, matched, selected, via, input, ds, fb, task]);

  const onStroke = useCallback(
    (s: LngLat[]) => {
      if (handle) mppAtDraw.current = Math.max(mppAtDraw.current * 0.5, handle.metersPerPixel());
      setStrokes((cur) => [...cur, s]);
    },
    [handle],
  );

  const findTarget = async (p: LngLat) => {
    const st = task.target.street !== undefined ? ds.streets[task.target.street] : null;
    const dist = task.target.kind === 'strasse' && st ? ds.distanceToStreet(p, st).dist : haversine(p, task.target.point);
    const raw = scoreFromDistance(dist, 60);
    const score = applyTips(raw, findHelps);
    setFound({ dist, score, clues: clues.used.length });
    onTargetFound?.(score);
    if (task.target.intersectionId) {
      persistAnswer({ id: `intersection:${task.target.intersectionId}`, kind: 'intersection', ref: `intersection:${task.target.intersectionId}`, label: task.target.label.replace(/^Kreuzung /, ''), module: 'route', score, ms: performance.now() - t0.current, slowMs: 30000, dedupeKey: answerKey('find'), errorType: score < 0.5 ? 'falsche-gegend' : undefined, detail: tipDetail(raw, findHelps) });
    }
    t0.current = performance.now();
    if (handle) {
      handle.setPoints('find', [{ p, color: '#fd7e14', radius: 7 }]);
      handle.setLines('find', [{ coords: [[p, task.target.point]], color: '#fd7e14', width: 2, dash: [2, 2] }]);
      handle.fit([task.start.point, task.target.point, p], { padding: 50, maxZoom: 16, bar: true });
    }
  };

  const onClick = (p: LngLat, mpp: number) => {
    if (fb) return;
    if (finding) {
      handle?.setPoints('find-pending', [{ p, color: '#fd7e14', radius: 9 }]);
      pendingCtl.schedule('Ziel markiert', () => {
        handle?.clear('find-pending');
        findTarget(p);
      }, () => handle?.clear('find-pending'));
      return;
    }
    if (input === 'segments') {
      const near = ds.edgesNear(p, Math.max(15, mpp * 16))[0];
      if (!near) return setHint('Hier ist kein Straßenabschnitt – tippe direkt auf eine Straße.');
      setHint(null);
      const chain = segmentChain(ds, near.edge.id);
      setSelected((cur) => (cur.includes(near.edge.id) ? cur.filter((e) => !chain.includes(e)) : [...cur, ...chain.filter((e) => !cur.includes(e))]));
    } else if (input === 'via') {
      const n = nearestNode(ds, p, Math.max(60, mpp * 30));
      if (n === null) return setHint('Keine befahrbare Straße in der Nähe – tippe näher an eine Straße.');
      setHint(null);
      if (n !== task.start.node && n !== task.target.node) setVia((cur) => [...cur, n]);
    }
  };

  const undo = () => {
    if (input === 'draw') setStrokes((s) => s.slice(0, -1));
    if (input === 'segments') setSelected((s) => s.slice(0, -1));
    if (input === 'via') setVia((s) => s.slice(0, -1));
  };
  const clearAll = () => {
    setStrokes([]);
    setSelected([]);
    setVia([]);
  };
  const hasInput = input === 'draw' ? strokes.length > 0 : input === 'segments' ? selected.length > 0 : via.length > 0;

  const submit = async () => {
    setBusy(true);
    await new Promise((r) => setTimeout(r, 20));
    let steps: Step[] = [];
    let ctx: { offRoadShare?: number; gaps?: number } = {};
    const extraNotes: string[] = [];
    if (input === 'draw') {
      const m = matched ?? matchDrawing(ds, strokes.flat(), { radius: Math.max(20, Math.min(70, mppAtDraw.current * 14)) });
      steps = m.steps;
      ctx = { offRoadShare: m.offRoadShare, gaps: m.segments.length > 1 ? m.segments.length - 1 : 0 };
    } else if (input === 'segments') {
      const r = pathThroughSelection(ds, selected, task.start.node, task.target.node);
      steps = r.steps;
      if (!r.steps.length) extraNotes.push('Die gewählten Abschnitte schließen nicht an den Startpunkt an. Beginne die Auswahl am Start.');
      if (r.unused > 0) extraNotes.push(`${r.unused} gewählte Abschnitt(e) gehören nicht zur durchgehenden Strecke.`);
    } else {
      steps = routeVia(ds, [task.start.node, ...via, task.target.node], 'car-time')?.steps ?? [];
      extraNotes.push('Bei Zwischenpunkten wird zwischen den Punkten automatisch der schnellste Weg gewählt – bewertet wird deine Wahl der Zwischenpunkte.');
    }
    const res = evaluateRoute(ds, steps, task.start.node, task.target.node, { ...ctx, startStep: task.startStep });
    res.notes.push(...extraNotes);
    const rawScore = res.score;
    if (res.score !== null && routeHelps.length) {
      res.score = applyTips(res.score, routeHelps);
      const what = [routeTips.used.length && `${routeTips.used.length} Tipp(s)`, routeClues.length && `${routeClues.length} Lagehinweis(en)`].filter(Boolean).join(' und ');
      res.notes.push(`Mit ${what}: ${Math.round(rawScore! * 100)} % → ${Math.round(res.score * 100)} %`);
    }
    const ms = performance.now() - t0.current;
    if (res.score !== null) {
      persistAnswer({
        id: `route:${task.id}`, kind: 'route', ref: task.id, label: `${task.start.label} → ${task.target.label}`, district: task.district ?? ds.districtOf(task.start.point) ?? undefined,
        module: 'route', score: res.score, ms, slowMs: 240000, dedupeKey: answerKey('route'), errorType: res.score < 0.5 ? (!res.reachedTarget ? 'nicht-erreicht' : res.turnIssues.length || res.onewayViolations.length ? 'route-unfahrbar' : 'umweg') : undefined,
        streets: [...new Set((res.references[0]?.steps ?? []).map((s) => ds.edges[s.edge].street).filter((x) => x >= 0))].filter((i) => (res.references[0]?.steps ?? []).reduce((a, st) => a + (ds.edges[st.edge].street === i ? ds.edges[st.edge].len : 0), 0) >= 150).map((i) => ds.streets[i].id),
        detail: { input, ratio: res.ratioLen, len: Math.round(res.user.len), ...tipDetail(rawScore ?? 0, routeHelps) },
      });
      session.log(res.score, ms);
      session.finish().catch((e) => logError('Trainingseinheit speichern', e, { silent: true }));
    }
    setFb(res);
    setBusy(false);
    setDrawing(false);
    if (handle) {
      handle.clear('strokes');
      handle.clear('selected');
      handle.clear('via');
      handle.clear('via-pts');
      handle.clear('snapped');
      handle.clear('find');
      res.references.forEach((r, i) => handle.setLines(`ref${i}`, [{ coords: [pathGeometry(ds, r.steps)], color: REF_COLORS[i], width: 4, opacity: 0.75, dash: i ? [2, 1] : undefined }]));
      handle.setLines('user', [{ coords: [pathGeometry(ds, res.user.steps)], color: '#e8590c', width: 6, casing: true }]);
      if (input === 'draw') handle.setLines('drawn', [{ coords: strokes, color: '#e8590c', width: 2, opacity: 0.5, dash: [1, 2] }]);
      const pts = [task.start.point, task.target.point, ...pathGeometry(ds, res.user.steps)];
      handle.fit(pts, { padding: 40, maxZoom: 16, sheet: true });
    }
  };

  const retry = () => {
    if (!handle) return;
    ['user', 'drawn', 'ref0', 'ref1', 'ref2'].forEach((i) => handle.clear(i));
    setFb(null);
    clearAll();
    t0.current = performance.now();
  };

  /** Streckenangaben unter der Karte: erkannte Straßen bzw. kurze Bedienhilfe */
  const inputInfo =
    input === 'draw' && matched?.steps.length
      ? { title: 'Erkannt', testId: 'match-info', text: `${describeRoute(ds, matched.steps).filter((x) => x.len > 40).map((x) => x.name).slice(0, 5).join(' → ') || '–'}${matched.offRoadShare > 0.25 ? ' · Teile liegen neben Straßen' : ''}` }
      : input === 'draw'
        ? { title: 'Zeichnen', testId: 'input-info', text: `Mit einem Finger entlang der Straßen ziehen – mehrere Striche sind möglich.${handle && handle.metersPerPixel() > 6 ? ' Tipp: Weiter hineinzoomen, dann wird es genauer.' : ''}` }
        : input === 'segments'
          ? { title: 'Abschnitte', testId: 'input-info', text: `Tippe Straßenabschnitte an (${selected.length})` }
          : { title: 'Zwischenpunkte', testId: 'input-info', text: `Tippe Zwischenpunkte (${via.length})` };
  const scoreTone = fb?.score == null ? 'neutral' : fb.score >= 0.7 ? 'ok' : fb.score >= 0.45 ? 'warn' : 'bad';
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title={finding ? 'Ziel suchen' : 'Route'}
        summary={finding ? task.target.label : `${task.start.label} → ${task.target.label}`}
        className="task-bar"
        head={
          <div className="task-meta">
            <span className="pill">{finding ? 'Ziel suchen' : 'Route'}</span>
            <span className="muted small">Luftlinie {formatDistance(task.straight)}</span>
            <span className="grow" />
            {!fb && tips.count > 0 && <TipButton ctl={tips} />}
          </div>
        }
      >
        <div className="route-ends">
          <div>
            <span className="dot" style={{ background: '#2f9e44' }} /> <strong data-testid="route-start">{task.start.label}</strong>
          </div>
          <div>
            <span className="dot" style={{ background: '#e03131' }} /> <strong data-testid="route-target">{task.target.label}</strong>
          </div>
          <StartNote ds={ds} start={task.start} />
          {info}
          <TipList ctl={tips} />
          {finding ? (
            <div className="task-hint strong-hint" data-testid="find-hint">
              Wo liegt das Ziel? Tippe es zuerst auf der Karte an – danach zeichnest du die Route.
            </div>
          ) : found ? (
            <div className={`small tone-text-${found.score >= 0.75 ? 'ok' : found.score >= 0.4 ? 'warn' : 'bad'}`} data-testid="find-result">
              Ziel gesucht: {found.dist < 60 ? 'gefunden' : `${formatDistance(found.dist)} daneben`} · jetzt die Route planen
            </div>
          ) : (
            <div className="muted small">Plane die Route ohne Navigation.</div>
          )}
          {!fb && <StreetCluesPanel ctl={clues} note="Jeder Hinweis zählt als kleine Hilfe (−3 %)." />}
        </div>
        {!fb && !finding && (
          <div className="route-tools">
            <Segmented<InputMode>
              small
              ariaLabel="Eingabeart"
              value={input}
              onChange={(m) => {
                setInput(m);
                setDrawing(m === 'draw');
              }}
              options={[
                { value: 'draw', label: 'Zeichnen' },
                { value: 'segments', label: 'Abschnitte' },
                { value: 'via', label: 'Zwischenpunkte' },
              ]}
            />
          </div>
        )}
      </InfoPanel>
      <MapView ds={ds} onReady={setHandle} onClick={onClick} drawMode={!fb && !finding && input === 'draw' && drawing} onStroke={onStroke} allowRotate={orient.allowRotate} className="trainer-map" imagery={settings.imagery} streetLabels={labels}>
        <OrientationBar headingLabel={heading != null ? (headingLabel ?? 'Fahrtrichtung') : 'Ziel oben'} onHeading={orient.alignHeading} imagery={settings.imagery} onImagery={(v) => update({ imagery: v })} />
      </MapView>
      {finding && <UndoBar ctl={pendingCtl} />}
      {!fb && !finding && (
        <div className="action-bar">
          {input === 'draw' && (
            <button type="button" className={`btn mode-toggle ${drawing ? 'drawing' : ''}`} onClick={() => setDrawing((d) => !d)} aria-pressed={drawing} data-testid="draw-toggle">
              {drawing ? '✏️ Zeichnen – 2 Finger bewegen' : '✋ Nur Karte bewegen'}
            </button>
          )}
          <InfoPanel id="strecke" title={inputInfo.title} summary={inputInfo.text} className="action-info small" testId={inputInfo.testId} head={<span>{inputInfo.title}: {inputInfo.text}</span>} />
          {hint && input !== 'draw' && (
            <span className="small tone-text-warn" role="status">
              {hint}
            </span>
          )}
          <button type="button" className="btn" onClick={undo} disabled={!hasInput}>
            ↶
          </button>
          <button type="button" className="btn" onClick={clearAll} disabled={!hasInput}>
            Löschen
          </button>
          <button type="button" className="btn primary" onClick={submit} disabled={!hasInput || busy} data-testid="route-submit">
            {busy ? 'Prüfe …' : 'Einreichen'}
          </button>
        </div>
      )}
      {fb && (
        <InfoPanel
          id="loesung"
          title="Lösung"
          summary={`${fb.verdict}${fb.score !== null ? ` · ${Math.round(fb.score * 100)} %` : ''}`}
          className={`sheet tone-${scoreTone}`}
          testId="route-feedback"
          head={
            <div className="sheet-head">
              <strong>{fb.verdict}</strong>
              {fb.score !== null && <span>{Math.round(fb.score * 100)} %</span>}
            </div>
          }
          footer={
            <div className="row ip-actions">
              <button type="button" className="btn" onClick={retry}>
                Nochmal
              </button>
              {onNewTask && (
                <button type="button" className="btn" onClick={onNewTask}>
                  Neue Aufgabe
                </button>
              )}
              {onDone && (
                <button type="button" className="btn primary" onClick={() => onDone(fb)} data-testid="route-done">
                  Weiter
                </button>
              )}
            </div>
          }
        >
          <ul className="feedback-list">
            <li>
              <span className="swatch" style={{ background: '#e8590c' }} /> Deine Route: {formatDistance(fb.user.len)}, ca. {formatDuration(fb.user.time)}
              {fb.reachedStart && fb.reachedTarget && fb.connected && Number.isFinite(fb.ratioLen) && (
                <span className="muted"> ({fb.ratioLen <= 1.01 ? 'so kurz wie die kürzeste' : `${Math.round((fb.ratioLen - 1) * 100)} % länger als die kürzeste`})</span>
              )}
            </li>
            {fb.references.map((r, i) => (
              <li key={i}>
                <span className="swatch" style={{ background: REF_COLORS[i] }} /> {r.label}: {formatDistance(r.len)}, ca. {formatDuration(r.time)}
                <div className="muted small">{describeRoute(ds, r.steps).filter((x) => x.len > 60).map((x) => x.name).slice(0, 6).join(' → ')}</div>
              </li>
            ))}
            {fb.notes.map((n, i) => (
              <li key={`n${i}`} className="note">
                {n}
              </li>
            ))}
            {fb.score !== null && (
              <li className="muted small">
                Übereinstimmung mit einer plausiblen Route: {Math.round(fb.bestOverlap * 100)} % der Abschnitte · {Math.round(fb.corridorShare * 100)} % verlaufen höchstens 150 m neben einer plausiblen Route
              </li>
            )}
          </ul>
        </InfoPanel>
      )}
    </div>
  );
}
