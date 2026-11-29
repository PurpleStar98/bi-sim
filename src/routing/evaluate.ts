/**
 * Bewertung einer selbst geplanten Route gegen das reale Straßennetz.
 * Mehrere plausible Vergleichsrouten werden berücksichtigt – die Musterroute ist nicht die einzige richtige.
 */
import type { Dataset } from '../data/dataset';
import { FLAG_CAR, FLAG_ONEWAY, FLAG_ONEWAY_REV } from '../data/dataset';
import { formatDistance, haversine, nearestOnLine, resample, type LngLat } from '../geo/geo';
import { canTraverse, edgeTime, overlapShare, pathFromSteps, pathGeometry, plausibleRoutes, shortestPath, turnViolations, type Path, type Step } from './graph';

export interface RouteFeedback {
  reliable: boolean;
  reachedStart: boolean;
  reachedTarget: boolean;
  connected: boolean;
  user: Path;
  references: (Path & { label: string })[];
  ratioLen: number; // Nutzerlänge / kürzeste Länge
  ratioTime: number;
  bestOverlap: number; // größte Übereinstimmung mit einer plausiblen Route
  corridorShare: number; // Anteil der Route höchstens 150 m neben einer plausiblen Route (Parallelstraßen zählen)
  onewayViolations: string[];
  nonCarStreets: string[];
  turnIssues: string[];
  detours: { streets: string[]; len: number; direct: number; directStreets: string[]; at: LngLat }[];
  score: number | null; // 0..1, null = keine verlässliche Bewertung
  verdict: string;
  notes: string[];
}

function streetsOf(ds: Dataset, steps: Step[]): string[] {
  const out: string[] = [];
  for (const s of steps) {
    const n = ds.edgeName(ds.edges[s.edge]) || 'unbenannter Weg';
    if (out[out.length - 1] !== n) out.push(n);
  }
  return out;
}

/** Schneidet die Route auf den Bereich zwischen erstem Auftreten des Starts und letztem des Ziels. */
export function trimToEndpoints(ds: Dataset, steps: Step[], start: number, target: number): Step[] {
  const p = pathFromSteps(ds, steps);
  let i0 = p.nodes.indexOf(start);
  let i1 = p.nodes.lastIndexOf(target);
  if (i0 < 0) i0 = 0;
  if (i1 < 0) i1 = p.nodes.length - 1;
  if (i1 <= i0) return steps;
  return steps.slice(i0, i1);
}

export function isConnected(ds: Dataset, steps: Step[]): boolean {
  for (let i = 1; i < steps.length; i++) {
    const a = ds.edges[steps[i - 1].edge];
    const b = ds.edges[steps[i].edge];
    const endA = steps[i - 1].forward ? a.to : a.from;
    const startB = steps[i].forward ? b.from : b.to;
    if (endA !== startB) return false;
  }
  return true;
}

export function evaluateRoute(
  ds: Dataset,
  rawSteps: Step[],
  start: number,
  target: number,
  ctx: { offRoadShare?: number; gaps?: number; tolerance?: number; startStep?: Step } = {},
): RouteFeedback {
  const tol = ctx.tolerance ?? 80;
  const notes: string[] = [];
  const steps = trimToEndpoints(ds, rawSteps, start, target);
  const user = pathFromSteps(ds, steps);
  const firstNode = user.nodes[0];
  const lastNode = user.nodes[user.nodes.length - 1];
  const reachedStart = firstNode !== undefined && (firstNode === start || ds.nodeDistance(firstNode, start) <= tol);
  const reachedTarget = lastNode !== undefined && (lastNode === target || ds.nodeDistance(lastNode, target) <= tol);
  const connected = steps.length > 0 && isConnected(ds, steps);
  const references = plausibleRoutes(ds, start, target, 3, ctx.startStep);
  const shortest = shortestPath(ds, start, target, 'car-dist', { startStep: ctx.startStep });
  const fastest = references[0];

  const onewayViolations: string[] = [];
  const nonCar: string[] = [];
  for (const s of steps) {
    const e = ds.edges[s.edge];
    if (!(e.flags & FLAG_CAR)) {
      const n = ds.edgeName(e) || 'Fuß-/Nebenweg';
      if (!nonCar.includes(n)) nonCar.push(n);
    } else if (!canTraverse(e, s.forward, 'car-time') && e.flags & (FLAG_ONEWAY | FLAG_ONEWAY_REV)) {
      const n = ds.edgeName(e) || 'Einbahnstraße';
      if (!onewayViolations.includes(n)) onewayViolations.push(n);
    }
  }

  // Abbiegeverbote, Wenden mitten auf der Straße, Wenden direkt am Start (Simulation)
  const turnIssues: string[] = [];
  const startTurn = ctx.startStep && steps.length ? [ctx.startStep, steps[0]] : [];
  for (const v of turnViolations(ds, [...startTurn, ...steps])) {
    const txt = v.kind === 'wenden' ? `Wenden auf ${v.from}` : `Abbiegeverbot: von ${v.from} in ${v.to}`;
    if (!turnIssues.includes(txt)) turnIssues.push(txt);
  }

  const ratioLen = shortest && shortest.len > 0 ? user.len / shortest.len : NaN;
  const ratioTime = fastest && fastest.time > 0 ? user.time / fastest.time : NaN;
  const bestOverlap = references.length ? Math.max(...references.map((r) => overlapShare(ds, steps, r.steps))) : 0;
  const corridorShare = corridor(ds, steps, references);

  // Umwege: zusammenhängende Teilstücke, die in keiner plausiblen Route vorkommen
  const refEdges = new Set(references.flatMap((r) => r.steps.map((s) => s.edge)));
  const detours: RouteFeedback['detours'] = [];
  let i = 0;
  while (i < steps.length) {
    if (refEdges.has(steps[i].edge)) {
      i++;
      continue;
    }
    let j = i;
    while (j < steps.length && !refEdges.has(steps[j].edge)) j++;
    const part = steps.slice(i, j);
    const pp = pathFromSteps(ds, part);
    const a = pp.nodes[0];
    const b = pp.nodes[pp.nodes.length - 1];
    const direct = shortestPath(ds, a, b, 'car-dist');
    if (direct && pp.len > direct.len * 1.3 + 150) {
      detours.push({ streets: streetsOf(ds, part), len: pp.len, direct: direct.len, directStreets: streetsOf(ds, direct.steps), at: ds.nodes[a] });
    }
    i = j;
  }

  const off = ctx.offRoadShare ?? 0;
  let reliable = true;
  if (!references.length) {
    reliable = false;
    notes.push('Zwischen Start und Ziel wurde im Datensatz keine befahrbare Verbindung gefunden. Keine Bewertung möglich.');
  }
  if (off > 0.25) {
    reliable = false;
    notes.push(`${Math.round(off * 100)} % der Zeichnung liegen nicht auf einer Straße. Zeichne näher an den Straßen oder zoome weiter hinein.`);
  }
  if (!steps.length) {
    reliable = false;
    notes.push('Die Route konnte keinem Straßenverlauf zugeordnet werden.');
  }
  if (ctx.gaps) notes.push(`Die Zeichnung hat ${ctx.gaps} Unterbrechung(en), die nicht über Straßen verbunden werden konnten.`);
  if (!connected && steps.length) notes.push('Die gewählten Abschnitte bilden keine durchgehende Strecke.');
  if (!reachedStart) notes.push('Die Route beginnt nicht am Startpunkt.');
  if (!reachedTarget) notes.push('Die Route erreicht das Ziel nicht.');

  let score: number | null = null;
  let verdict = 'Keine verlässliche Bewertung möglich';
  if (reliable) {
    if (!reachedStart || !reachedTarget || !connected) {
      score = 0;
      verdict = 'Ziel nicht erreicht';
    } else {
      // Bewertungsgrundlage: Umwegfaktor gegenüber der kürzesten Route (oder Zeitfaktor, wenn günstiger)
      const ratio = Math.min(ratioLen, ratioTime || Infinity);
      let s = ratio <= 1.08 ? 1 : Math.max(0, 1 - (ratio - 1.08) / 0.7);
      if (bestOverlap >= 0.85) s = Math.max(s, 0.95);
      // geografisch sinnvolle Alternative (z. B. Parallelstraße) nicht künstlich abwerten
      if (corridorShare >= 0.8 && ratio <= 1.25) s = Math.max(s, 0.85);
      s -= Math.min(0.5, onewayViolations.length * 0.15 + nonCar.length * 0.15 + turnIssues.length * 0.15);
      score = Math.max(0, Math.min(1, s));
      verdict = score >= 0.9 ? 'Sehr gute Route' : score >= 0.7 ? 'Gute Route' : score >= 0.45 ? 'Brauchbar, aber mit Umweg' : 'Deutlicher Umweg';
    }
  }
  if (onewayViolations.length) notes.push(`Gegen die Einbahnrichtung befahren: ${onewayViolations.join(', ')}.`);
  if (nonCar.length) notes.push(`Für Kfz nicht freigegeben (laut OSM): ${nonCar.join(', ')}.`);
  if (turnIssues.length) notes.push(`Nicht fahrbar: ${turnIssues.join('; ')}.`);
  for (const d of detours.slice(0, 3)) {
    // „Direkter“ nur nennen, wenn es tatsächlich eine benannte, kürzere Verbindung gibt (sonst z. B. Hin- und Rückfahrt)
    const direct = d.directStreets.length && d.direct > 0 ? ` Direkter: ${d.directStreets.slice(0, 3).join(' → ')} (${formatDistance(d.direct)}).` : ' Hier wäre es ohne diesen Abschnitt direkt weitergegangen.';
    notes.push(`Umweg über ${d.streets.slice(0, 3).join(' → ')} (${formatDistance(d.len)}).${direct}`);
  }
  return {
    reliable,
    reachedStart,
    reachedTarget,
    connected,
    user,
    references,
    ratioLen,
    ratioTime,
    bestOverlap,
    corridorShare,
    onewayViolations,
    nonCarStreets: nonCar,
    turnIssues,
    detours,
    score,
    verdict,
    notes,
  };
}

/** Zusammenstellung der Straßennamen einer Route ("Wegbeschreibung"). */
export function describeRoute(ds: Dataset, steps: Step[]): { name: string; len: number }[] {
  const out: { name: string; len: number }[] = [];
  for (const s of steps) {
    const e = ds.edges[s.edge];
    const n = ds.edgeName(e) || 'unbenannter Abschnitt';
    const last = out[out.length - 1];
    if (last && last.name === n) last.len += e.len;
    else out.push({ name: n, len: e.len });
  }
  return out;
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec)) return '–';
  const m = Math.round(sec / 60);
  return m < 1 ? '< 1 min' : `${m} min`;
}

export { edgeTime, haversine };

/** Anteil der Route (nach Länge), der höchstens `maxDist` Meter neben einer der Vergleichsrouten verläuft */
export function corridor(ds: Dataset, steps: Step[], refs: Path[], maxDist = 150): number {
  if (!steps.length || !refs.length) return 0;
  const geom = pathGeometry(ds, steps);
  const samples = resample(geom, 40);
  const refGeoms = refs.map((r) => pathGeometry(ds, r.steps)).filter((g) => g.length >= 2);
  if (!refGeoms.length || samples.length < 2) return 0;
  let near = 0;
  for (const p of samples) if (refGeoms.some((g) => nearestOnLine(p, g).dist <= maxDist)) near++;
  return near / samples.length;
}
