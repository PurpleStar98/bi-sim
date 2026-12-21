/**
 * Navigationssimulation: Zielstraße als Text, ein Pfeil fährt auf dem echten Straßennetz und hält an
 * Entscheidungsstellen. Abbiegen, „Sonstiges“ (geradeaus bis …, über N Kreuzungen, Wenden,
 * Rückgängig, Tipps) und Auswertung. Der Zwischenstand wird bei jedem Schritt gespeichert.
 * Links, rechts, geradeaus und Wenden sind überall wählbar, wo es die Straße gibt – auch gegen
 * Einbahnstraßen/Abbiegeverbote der Kartendaten (mit ⚠ markiert, wird vermerkt, kein Fehler).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FLAG_ROUNDABOUT, type Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { MapView, type MapHandle } from '../map/MapView';
import { OrientationBar, pct } from '../components/ui';
import { NameInput } from '../components/NameInput';
import { useAnswerKey, useStepState } from '../components/StepMemory';
import { persistAnswer } from '../learning/answerQueue';
import { useSessionLog } from '../learning/session';
import { logError } from '../storage/errorLog';
import { bearing, compassName, formatDistance, pointAlong, type LngLat } from '../geo/geo';
import { pathGeometry, type Step } from '../routing/graph';
import { onStreet, theStreet } from '../data/grammar';
import { simStartAt } from '../data/startPoints';
import { useSettings } from '../settings/settings';
import {
  NAV_LEVELS, applyMove, directionToTarget, distanceToTarget, driveFrom, endNode, generateNavTask, idealPath, inHeading, initialNavState, navSummary, optionLabel, optionLabels, optionsAt,
  planStraightCrossings, planStraightUntil, ruleText, stepsBackToPreviousStreet, targetNodes, turnAroundOption, turnArrow, turnName, undoMove,
  type NavDecision, type NavOption, type NavState, type NavTask,
} from '../tasks/navsim';

export type NavLevelKey = keyof typeof NAV_LEVELS;

interface Props {
  ds: Dataset;
  area: AreaFilter | null;
  level: NavLevelKey;
  /** Straßennamen an Abzweigen und der aktuellen Straße anzeigen */
  names: boolean;
  fixedStart?: { node: number; label: string } | null;
  embedded?: boolean;
  onDone: (avg: number | null, scores?: Record<string, number>) => void;
  onNext?: (avg: number | null, scores?: Record<string, number>) => void;
}

const coordsOf = (ds: Dataset, s: Step): LngLat[] => (s.forward ? ds.edges[s.edge].coords : ds.edges[s.edge].coords.slice().reverse());
const norm = (a: number) => ((a + 540) % 360) - 180;
/** Pfeil im unteren Drittel: mehr Strecke voraus sichtbar */
const lookAhead = (h: MapHandle) => ({ top: Math.round(h.map.getContainer().clientHeight * 0.36), bottom: 0, left: 0, right: 0 });
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function NavSimRunner({ ds, area, level, names, fixedStart, embedded, onDone, onNext }: Props) {
  const [task, setTask] = useStepState<NavTask | null | undefined>('nav.task', undefined);
  const [state, setState] = useStepState<NavState | null>('nav.state', null);
  const [fb, setFb] = useStepState<{ ok: boolean; text: string } | null>('nav.fb', null);
  const [hint, setHint] = useStepState<string | null>('nav.hint', null);
  const [showBest, setShowBest] = useStepState('nav.best', false);
  const [recorded, setRecorded] = useStepState('nav.recorded', false);
  const [menu, setMenu] = useState(false);
  /** Begründung, wenn „geradeaus bis …“ bzw. „über N Kreuzungen“ so nicht geht (im Menü sichtbar) */
  const [menuErr, setMenuErr] = useState<string | null>(null);
  const [until, setUntil] = useState('');
  const [crossN, setCrossN] = useState(2);
  const [busy, setBusy] = useState(false);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const { settings, update } = useSettings();
  const answerKey = useAnswerKey();
  const session = useSessionLog('simulation');
  const t0 = useRef(0);
  useEffect(() => {
    t0.current = performance.now();
  }, []);
  const anim = useRef<number | null>(null);
  const moving = useRef(false);

  // Aufgabe erzeugen (einmalig; beim Fortsetzen bleibt sie erhalten)
  useEffect(() => {
    if (task !== undefined) return;
    const fs = fixedStart ? () => simStartAt(ds, fixedStart.node) : undefined;
    const t = generateNavTask(ds, { area, level: NAV_LEVELS[level], fixedStart: fs }) ?? (area ? null : generateNavTask(ds, { level: NAV_LEVELS.nah, fixedStart: fs }));
    setTask(t);
  }, [task, ds, area, level, fixedStart, setTask]);

  const dist = useMemo(() => (task ? distanceToTarget(ds, task.target) : null), [ds, task]);
  const targets = useMemo(() => (task ? targetNodes(ds, task.target) : null), [ds, task]);

  useEffect(() => {
    if (task && targets && !state) setState(initialNavState(ds, task, targets));
  }, [task, targets, state, ds, setState]);

  const options = useMemo(() => (state && dist && targets && state.status === 'fahrt' ? optionsAt(ds, state.cur, dist, targets) : []), [ds, state, dist, targets]);
  const turnAround = useMemo(() => (state && dist && targets && state.status === 'fahrt' ? turnAroundOption(ds, state.cur, dist, targets) : null), [ds, state, dist, targets]);
  const labels = useMemo(() => optionLabels(options, names), [options, names]);
  /** beste erlaubte Möglichkeit (für den Tipp) */
  const bestIdx = useMemo(() => {
    let bi = -1;
    options.forEach((o, i) => {
      if (!o.rule && (bi < 0 || o.value < options[bi].value)) bi = i;
    });
    return bi;
  }, [options]);
  const ruleNote = (o: NavOption) => (o.rule ? ruleText(o.rule, (ds.edges[o.step.edge].flags & FLAG_ROUNDABOUT) !== 0) : '');
  const overrides = state ? state.decisions.filter((d) => d.rule).length : 0;
  const streetNames = useMemo(() => [...ds.byStreetName.keys()].sort((a, b) => a.localeCompare(b, 'de')), [ds]);
  const curName = state ? ds.edgeName(ds.edges[state.cur.edge]) : '';
  const heading = state ? inHeading(ds, state.cur) : 0;
  const here: LngLat | null = state ? ds.nodes[endNode(ds, state.cur)] : null;
  const deadEnd = !!state && state.status === 'fahrt' && options.length === 0;
  const back = state ? stepsBackToPreviousStreet(ds, state) : null;

  // ------------------------------------------------------------------ Karte: Pfeil, Strecke, Kamera
  const drawStatic = useCallback(
    (h: MapHandle, s: NavState, center: boolean) => {
      h.setLines('nav-path', [{ coords: [pathGeometry(ds, s.path)], color: '#4c6ef5', width: 5, opacity: 0.75, casing: true }]);
      const p = ds.nodes[endNode(ds, s.cur)];
      const hd = inHeading(ds, s.cur);
      h.setArrow('nav', p, hd);
      if (center) h.map.jumpTo({ center: p, bearing: hd, zoom: Math.max(h.map.getZoom(), 15.6), padding: lookAhead(h) });
    },
    [ds],
  );

  // Erstes Zeichnen (auch nach dem Fortsetzen)
  const placed = useRef(false);
  useEffect(() => {
    if (!handle || !state || placed.current) return;
    placed.current = true;
    drawStatic(handle, state, true);
  }, [handle, state, drawStatic]);

  // Abzweige mit Namen beschriften (wie Straßenschilder)
  useEffect(() => {
    if (!handle) return;
    if (!names || busy || !state || state.status !== 'fahrt') {
      handle.clear('nav-opts');
      return;
    }
    handle.setLabels(
      'nav-opts',
      options.filter((o) => o.name).map((o) => ({ p: pointAlong(coordsOf(ds, o.step), Math.min(55, ds.edges[o.step.edge].len * 0.7)), text: `${turnArrow(o.turn)} ${o.name}${o.rule ? ' ⚠' : ''}`, tone: o.rule ? ('neutral' as const) : ('info' as const) })),
    );
  }, [handle, options, names, busy, state, ds]);

  useEffect(
    () => () => {
      if (anim.current !== null) cancelAnimationFrame(anim.current);
    },
    [],
  );

  /** Pfeil entlang der neuen Schritte bewegen; Kamera folgt mit Fahrtrichtung oben */
  const animate = (h: MapHandle, prev: NavState, added: Step[], next: NavState) => {
    const coords = pathGeometry(ds, added);
    const total = added.reduce((a, s) => a + ds.edges[s.edge].len, 0);
    h.setLines('nav-path', [{ coords: [pathGeometry(ds, prev.path)], color: '#4c6ef5', width: 5, opacity: 0.75, casing: true }]);
    if (reducedMotion() || total < 1 || coords.length < 2) {
      drawStatic(h, next, true);
      return Promise.resolve();
    }
    const dur = Math.max(500, Math.min(2600, 350 + total * 1.1));
    return new Promise<void>((resolve) => {
      const start = performance.now();
      let lastBearing = h.map.getBearing();
      const frame = (now: number) => {
        const t = Math.min(1, (now - start) / dur);
        const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const d = e * total;
        const p = pointAlong(coords, d);
        const ahead = pointAlong(coords, Math.min(total, d + 12));
        const behind = pointAlong(coords, Math.max(0, d - 12));
        const b = bearing(behind, ahead);
        // Kamera dreht weich mit (keine Sprünge an Knicken)
        lastBearing = lastBearing + norm(b - lastBearing) * 0.18;
        h.setArrow('nav', p, b);
        h.map.jumpTo({ center: p, bearing: lastBearing, padding: lookAhead(h) });
        if (t < 1) anim.current = requestAnimationFrame(frame);
        else {
          anim.current = null;
          drawStatic(h, next, true);
          resolve();
        }
      };
      anim.current = requestAnimationFrame(frame);
    });
  };

  // ------------------------------------------------------------------ Aktionen
  const doMove = async (steps: Step[], kind: NavDecision['kind'], label: string) => {
    if (!state || !dist || !targets || moving.current || !steps.length) return;
    moving.current = true;
    setBusy(true);
    setHint(null);
    setShowBest(false);
    setMenu(false);
    const r = applyMove(ds, state, { steps, kind, label }, dist, targets);
    // Zuerst speichern (Neuladen während der Animation verliert nichts), dann animieren
    setState(r.state);
    const d = r.decision;
    const reached = r.state.status === 'ziel';
    const note = d.rule ? ` ⚠ ${cap(ruleText(d.rule, steps.some((st) => (ds.edges[st.edge].flags & FLAG_ROUNDABOUT) !== 0)))} – Regel übergangen (wird vermerkt, kein Fehler).` : '';
    setFb(
      d.ok
        ? { ok: true, text: (reached ? `Ziel erreicht: ${task!.targetName}.` : kind === 'wenden' ? 'Gewendet.' : 'Gute Wahl.') + note }
        : { ok: false, text: `Umweg${d.detour < 99999 ? ` (ca. +${formatDistance(d.detour)})` : ' – von hier ist das Ziel nicht erreichbar'}. Besser wäre: ${d.best}.${note} Du kannst die Entscheidung rückgängig machen.` },
    );
    session.log(d.ok ? 1 : 0, performance.now() - t0.current);
    try {
      if (handle) await animate(handle, state, r.added, r.state);
    } catch (e) {
      logError('Navigationssimulation: Animation', e, { silent: true });
      if (handle) drawStatic(handle, r.state, true);
    } finally {
      moving.current = false;
      setBusy(false);
    }
  };

  const choose = (i: number) => {
    const o = options[i];
    if (!o || !targets) return;
    const r = driveFrom(ds, o.step, targets);
    void doMove(r.steps, 'abbiegen', optionLabel(o, true));
  };
  const wenden = () => {
    if (!turnAround || !targets) return;
    void doMove(driveFrom(ds, turnAround.step, targets).steps, 'wenden', 'wenden');
  };
  const straightUntil = () => {
    if (!state || !targets) return;
    const r = planStraightUntil(ds, state.cur, until, targets);
    if (!r.ok) {
      setMenuErr(r.reason);
      return;
    }
    setMenuErr(null);
    void doMove(r.steps, 'geradeaus-bis', `geradeaus bis ${until.trim()}`);
    setUntil('');
  };
  const straightCrossings = () => {
    if (!state || !targets) return;
    const r = planStraightCrossings(ds, state.cur, crossN, targets);
    if (!r.ok) {
      setMenuErr(r.reason);
      return;
    }
    setMenuErr(null);
    void doMove(r.steps, 'kreuzungen', `über ${crossN} Kreuzung${crossN === 1 ? '' : 'en'} geradeaus`);
  };
  const undo = (count = 1) => {
    if (!state || moving.current || !state.history.length) return;
    const s = undoMove(state, count);
    setState(s);
    setFb({ ok: true, text: count > 1 ? 'Zurück auf der vorherigen Straße.' : 'Letzte Entscheidung zurückgenommen.' });
    setHint(null);
    setShowBest(false);
    setMenu(false);
    if (handle) drawStatic(handle, s, true);
  };
  const tipDirection = () => {
    if (!state || !task || !here) return;
    const t = directionToTarget(ds, here, task.target);
    const rel = norm(t.bearing - heading);
    const relText = Math.abs(rel) > 140 ? 'hinter dir' : turnName(rel) === 'geradeaus' ? 'vor dir' : `${turnName(rel)} vor dir`;
    setState({ ...state, helps: state.helps + 1 });
    setHint(`${cap(theStreet(task.targetName))} liegt ca. ${formatDistance(t.dist)} Luftlinie entfernt, Richtung ${compassName(t.bearing)} (${relText}).`);
    setMenu(false);
  };
  const tipBest = () => {
    if (!state || bestIdx < 0) return;
    setState({ ...state, helps: state.helps + 1 });
    setShowBest(true);
    setHint('Die beste Möglichkeit ist markiert.');
    setMenu(false);
  };
  const giveUp = () => {
    if (!state || !confirm('Aufgeben und den Weg zum Ziel anzeigen?')) return;
    setState({ ...state, status: 'aufgegeben' });
    setMenu(false);
  };

  // Ende: Vergleich mit dem idealen Weg zeigen (nach „Rückgängig“ wieder ausblenden)
  const ended = state && state.status !== 'fahrt';
  useEffect(() => {
    if (!handle || !state || !task || !dist || !targets || busy) return;
    if (state.status === 'fahrt') {
      handle.clear('nav-ideal');
      handle.clear('nav-target');
      return;
    }
    const restFrom = state.status === 'aufgegeben' ? idealPath(ds, state.cur, dist, targets) : [];
    const ideal = [task.start, ...idealPath(ds, task.start, dist, targets)];
    handle.setLines('nav-ideal', [
      { coords: [pathGeometry(ds, ideal)], color: '#2f9e44', width: 4, dash: [2, 1.4], casing: true },
      ...(restFrom.length ? [{ coords: [pathGeometry(ds, restFrom)], color: '#e8590c', width: 5, dash: [1.2, 1], casing: true }] : []),
    ]);
    handle.setLines('nav-target', [{ coords: ds.streetLines(ds.streets[task.target]), color: '#e03131', width: 6, opacity: 0.8 }]);
    handle.clear('nav-opts');
    const all = [...pathGeometry(ds, state.path), ...pathGeometry(ds, ideal)];
    handle.fit(all, { padding: 40, maxZoom: 16, bearing: 0, sheet: true });
  }, [handle, state, task, dist, targets, busy, ds]);

  const summary = task && state ? navSummary(task, state) : null;
  const scoresOf = (): Record<string, number> => {
    if (!summary) return {};
    return { 'nav-ziel': summary.reached ? 1 : 0, 'nav-entscheidungen': summary.decisions ? summary.correct / summary.decisions : summary.reached ? 1 : 0, 'nav-effizienz': summary.reached ? Math.min(1, summary.optimal / Math.max(1, summary.len)) : 0 };
  };
  const record = () => {
    if (!task || !state || !summary || recorded) return;
    const street = ds.streets[task.target];
    persistAnswer({
      id: `route:nav:${street.id}`, kind: 'route', ref: street.id, label: `Navigation ${toLabel(task)}`, district: street.d[0]?.n, module: 'simulation',
      score: summary.score, ms: since(t0.current), slowMs: 600000, dedupeKey: answerKey('nav'), errorType: !summary.reached ? 'nicht-erreicht' : summary.wrong ? 'umweg' : undefined,
      streets: [street.id],
      detail: { nav: 1, reached: summary.reached, decisions: summary.decisions, correct: summary.correct, wrong: summary.wrong, undone: summary.undone, helps: summary.helps, undos: summary.undos, overrides: summary.overrides, len: summary.len, optimal: summary.optimal, level },
    });
    session.log(summary.score, since(t0.current));
    session.finish().catch((e) => logError('Trainingseinheit speichern', e, { silent: true }));
    setRecorded(true);
  };
  const finish = (next: boolean) => {
    record();
    const s = scoresOf();
    if (next && onNext) onNext(summary?.score ?? null, s);
    else onDone(summary?.score ?? null, s);
  };

  // ------------------------------------------------------------------ Darstellung
  if (task === undefined || (task && (!state || !dist))) return <div className="loading">Suche ein Ziel und berechne das Straßennetz …</div>;
  if (!task || !state) return <p className="muted">Im gewählten Gebiet ließ sich keine passende Navigationsaufgabe erzeugen. Wähle ein größeres Gebiet oder eine andere Entfernung.</p>;

  return (
    <div className={`trainer navsim ${embedded ? 'embedded' : ''}`} data-testid="navsim">
      <div className="task-bar">
        <div className="task-meta">
          <span className="pill">Navigation</span>
          <span className="muted small" data-testid="nav-stats">
            {formatDistance(state.len)} · {state.decisions.length} Entsch. ({state.decisions.filter((d) => d.ok).length} ✓) · Hilfen {state.helps} · ↶ {state.undos}
            {overrides > 0 && <span title="Kartenregeln übergangen"> · ⚠ {overrides}</span>}
          </span>
        </div>
        <div className="task-q">
          Ziel: <strong data-testid="nav-target">{task.targetName}</strong>
        </div>
        <div className="task-hint" data-testid="nav-where">
          {state.status !== 'fahrt'
            ? state.status === 'ziel'
              ? 'Ziel erreicht.'
              : 'Aufgegeben.'
            : busy
              ? 'Fahrt …'
              : deadEnd
                ? 'Sackgasse – hier geht es nicht weiter.'
                : names && curName
                  ? `Du fährst ${onStreet(curName)} Richtung ${compassName(heading)}.`
                  : `Du fährst Richtung ${compassName(heading)}.`}
        </div>
      </div>
      <MapView ds={ds} onReady={setHandle} allowRotate className="trainer-map" imagery={settings.imagery}>
        <OrientationBar
          headingLabel="Fahrtrichtung"
          onHeading={() => handle && here && handle.map.easeTo({ center: here, bearing: heading, duration: 400, padding: lookAhead(handle) })}
          imagery={settings.imagery}
          onImagery={(v) => update({ imagery: v })}
        />
      </MapView>
      {!ended && (
        <div className="choices nav-panel" data-testid="nav-panel">
          {(fb || hint) && (
            <div className={`nav-msg ${fb && !fb.ok ? 'bad' : 'ok'}`} data-testid="nav-fb" role="status">
              {fb?.text}
              {hint && <span className="nav-hint"> {hint}</span>}
            </div>
          )}
          <div className="nav-options">
            {options.map((o, i) => (
              <button
                key={`${o.step.edge}-${o.step.forward}`}
                type="button"
                className={`btn choice nav-opt ${showBest && i === bestIdx ? 'best' : ''} ${o.rule ? 'rule' : ''}`}
                disabled={busy}
                onClick={() => choose(i)}
                title={o.rule ? `${cap(ruleNote(o))} – trotzdem wählbar` : undefined}
                data-testid={`nav-opt-${i}`}
                data-rule={o.rule ?? ''}
              >
                <span className="nav-arrow" aria-hidden="true">
                  {turnArrow(o.turn)}
                </span>
                <span className="nav-opt-text">
                  <span>{labels[i]}</span>
                  {o.rule && <small className="nav-rule">⚠ {ruleNote(o)}</small>}
                </span>
              </button>
            ))}
            {deadEnd && turnAround && (
              <button
                type="button"
                className={`btn choice nav-opt ${turnAround.rule ? 'rule' : ''}`}
                disabled={busy}
                onClick={wenden}
                title={turnAround.rule ? `${cap(ruleNote(turnAround))} – trotzdem wählbar` : 'Hier wenden'}
                data-testid="nav-deadend-turn"
                data-rule={turnAround.rule ?? ''}
              >
                <span className="nav-arrow" aria-hidden="true">
                  ↶
                </span>
                <span className="nav-opt-text">
                  <span>Wenden</span>
                  {turnAround.rule && <small className="nav-rule">⚠ {ruleNote(turnAround)}</small>}
                </span>
              </button>
            )}
          </div>
          {(options.some((o) => o.rule) || turnAround?.rule) && (
            <p className="muted small nav-rule-hint" data-testid="nav-rule-hint">
              ⚠ = laut Kartendaten nicht erlaubt – du kannst trotzdem so fahren; es wird vermerkt, zählt aber nicht als Fehler.
            </p>
          )}
          <div className="row nav-tools">
            <button type="button" className="btn" disabled={busy || !state.history.length} onClick={() => undo(1)} data-testid="nav-undo">
              ↶ Rückgängig
            </button>
            {!deadEnd && turnAround && (
              <button
                type="button"
                className={`btn nav-turn ${turnAround.rule ? 'rule' : ''}`}
                disabled={busy}
                onClick={wenden}
                title={turnAround.rule ? `Wenden: ${ruleNote(turnAround)} – trotzdem wählbar` : 'Hier wenden'}
                aria-label={turnAround.rule ? `Wenden (${ruleNote(turnAround)})` : 'Wenden'}
                data-testid="nav-turn"
                data-rule={turnAround.rule ?? ''}
              >
                Wenden{turnAround.rule ? ' ⚠' : ''}
              </button>
            )}
            <button type="button" className={`btn ${menu ? 'primary' : ''}`} aria-expanded={menu} disabled={busy} onClick={() => {
                setMenu((m) => !m);
                setMenuErr(null);
              }}
              data-testid="nav-other"
            >
              Sonstiges {menu ? '▴' : '▾'}
            </button>
          </div>
          {menu && (
            <div className="nav-menu" data-testid="nav-menu">
              {menuErr && (
                <div className="nav-msg bad" role="alert" data-testid="nav-menu-err">
                  {menuErr}
                </div>
              )}
              <div className="nav-menu-row">
                <label className="small" htmlFor="nav-until">
                  Geradeaus bis Straße …
                </label>
                <div className="row">
                  <NameInput value={until} onChange={setUntil} names={streetNames} placeholder="Straßenname" testId="nav-until" />
                  <button type="button" className="btn primary" disabled={busy || !until.trim()} onClick={straightUntil} data-testid="nav-until-go">
                    Fahren
                  </button>
                </div>
              </div>
              <div className="nav-menu-row">
                <span className="small">Über mehrere Kreuzungen geradeaus</span>
                <div className="row">
                  <select value={crossN} onChange={(e) => setCrossN(Number(e.target.value))} aria-label="Anzahl Kreuzungen" data-testid="nav-cross-n">
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n} Kreuzung{n === 1 ? '' : 'en'}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn" disabled={busy} onClick={straightCrossings} data-testid="nav-cross-go">
                    Geradeaus
                  </button>
                </div>
              </div>
              <div className="nav-menu-grid">
                {back && back.count > 1 && (
                  <button type="button" className="btn" disabled={busy} onClick={() => undo(back.count)} data-testid="nav-back-street">
                    Zurück zur {back.name}
                  </button>
                )}
                <button type="button" className="btn" disabled={busy} onClick={tipDirection} data-testid="nav-tip-dir">
                  Tipp: Richtung zum Ziel
                </button>
                <button type="button" className="btn" disabled={busy || options.length < 2} onClick={tipBest} data-testid="nav-tip-best">
                  Tipp: beste Abzweigung
                </button>
                <button type="button" className="btn danger" disabled={busy} onClick={giveUp} data-testid="nav-giveup">
                  Aufgeben
                </button>
              </div>
              <p className="muted small">
                Tipps zählen als Hilfe. Rückgängig gemachte Entscheidungen zählen nicht als richtig oder falsch, werden aber vermerkt. Mit ⚠ markierte Möglichkeiten (Einbahnstraße, Abbiegeverbot, Wendeverbot laut Kartendaten) kannst du trotzdem wählen.
              </p>
            </div>
          )}
        </div>
      )}
      {ended && summary && (
        <div className={`sheet tone-${summary.reached ? (summary.score >= 0.75 ? 'ok' : 'warn') : 'bad'}`} data-testid="nav-result">
          <div className="sheet-head">
            <strong>{summary.reached ? `Ziel erreicht: ${task.targetName}` : `Nicht erreicht: ${task.targetName}`}</strong>
            <span>{pct(summary.score)}</span>
          </div>
          <table className="table small">
            <tbody>
              <tr>
                <td>Gefahrene Strecke</td>
                <td className="num" data-testid="nav-len">
                  {formatDistance(summary.len)} {summary.reached && <span className="muted">(kürzester Weg {formatDistance(summary.optimal)})</span>}
                </td>
              </tr>
              <tr>
                <td>Entscheidungen</td>
                <td className="num" data-testid="nav-decisions">
                  {summary.decisions} · {summary.correct} richtig · {summary.wrong} falsch
                </td>
              </tr>
              <tr>
                <td>Rückgängig</td>
                <td className="num" data-testid="nav-undos">
                  {summary.undos}× {summary.undone > 0 && <span className="muted">({summary.undone} Entscheidung{summary.undone === 1 ? '' : 'en'} zurückgenommen)</span>}
                </td>
              </tr>
              <tr>
                <td>Hilfen</td>
                <td className="num" data-testid="nav-helps">
                  {summary.helps}
                </td>
              </tr>
              {summary.overrides > 0 && (
                <tr>
                  <td>Kartenregeln übergangen</td>
                  <td className="num" data-testid="nav-overrides">
                    {summary.overrides}× <span className="muted">(kein Fehler)</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {state.decisions.some((d) => !d.ok) && (
            <ul className="feedback-list small">
              {state.decisions
                .filter((d) => !d.ok)
                .slice(0, 5)
                .map((d, i) => (
                  <li key={i} className="note">
                    {d.label}: Umweg {d.detour < 99999 ? `ca. ${formatDistance(d.detour)}` : '(Ziel so nicht erreichbar)'} – besser: {d.best}
                  </li>
                ))}
            </ul>
          )}
          {summary.overrides > 0 && (
            <ul className="feedback-list small" data-testid="nav-override-list">
              {state.decisions
                .filter((d) => d.rule)
                .slice(0, 5)
                .map((d, i) => (
                  <li key={i} className="note">
                    ⚠ {d.label}: {ruleText(d.rule!)} – übergangen
                  </li>
                ))}
            </ul>
          )}
          <p className="muted small">Grün gestrichelt: kürzester erlaubter Weg vom Start. {state.status === 'aufgegeben' ? 'Orange: Weg ab deiner Position.' : ''} Rot: Zielstraße.</p>
          <div className="row">
            {state.history.length > 0 && !recorded && (
              <button type="button" className="btn" onClick={() => undo(1)} data-testid="nav-result-undo">
                ↶ Rückgängig
              </button>
            )}
            {onNext && (
              <button type="button" className="btn primary" onClick={() => finish(true)} data-testid="nav-next">
                Nächstes Ziel
              </button>
            )}
            <button type="button" className={`btn ${onNext ? '' : 'primary'}`} onClick={() => finish(false)} data-testid="nav-finish">
              Abschließen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const since = (t: number) => performance.now() - t;
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const toLabel = (t: NavTask) => `${t.startStreet} → ${t.targetName}`;
