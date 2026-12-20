/**
 * Simulierte Fahrstrecke über mehrere Kreuzungen (Streckenverfolgung, Orientierung ohne Karte).
 * Die Strecke ist mit dem Auto fahrbar: Einbahnstraßen, Abbiegeverbote, kein Wenden.
 */
import type { Dataset, Edge } from '../data/dataset';
import { FLAG_CAR, FLAG_MAIN } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { bearing, compassName, pointAlong, type LngLat } from '../geo/geo';
import { canTraverse, turnAngle, type Step } from '../routing/graph';
import { pickSimStart, type SimStart } from './routeTasks';
import { inStreet, onStreet } from '../data/grammar';
import { analyseManeuvers, describeJunctions, fmtDist, junctionInstruction, type ManeuverJunctions, type TrackJunctions } from './junctions';

export { fmtDist };

export type Turn = 'geradeaus' | 'halb rechts' | 'rechts' | 'halb links' | 'links';
export interface Maneuver {
  node: number;
  turn: Turn;
  distBefore: number; // Meter seit dem letzten Manöver
  fromStreet: string;
  toStreet: string;
  headingAfter: number;
  /** Index des Schritts nach dem Manöver (ältere gespeicherte Strecken: fehlt) */
  step?: number;
}
export interface Track {
  start: SimStart;
  startLabel: string;
  steps: Step[];
  maneuvers: Maneuver[];
  endPoint: LngLat;
  endStreet: string;
  endHeading: number;
  finalDist: number;
  streetsVisited: number[];
}

export function turnOf(angle: number): Turn {
  const a = Math.abs(angle);
  if (a < 25) return 'geradeaus';
  if (a < 60) return angle > 0 ? 'halb rechts' : 'halb links';
  return angle > 0 ? 'rechts' : 'links';
}

const drivable = (e: Edge, area: AreaFilter | null) => (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service' && (!area || area.hasEdge(e));

/** Koordinaten eines Schritts in Fahrtrichtung */
function stepCoords(ds: Dataset, s: Step): LngLat[] {
  const c = ds.edges[s.edge].coords;
  return s.forward ? c : c.slice().reverse();
}

/**
 * Fahrtrichtung zu Beginn eines Schritts: Kurs vom Anfangsknoten zum Punkt nach `dist` Metern
 * (robust gegen sehr kurze erste Teilstücke und Kurven direkt an der Kreuzung).
 */
export function headingAtStart(ds: Dataset, s: Step, dist = 40): number {
  const c = stepCoords(ds, s);
  const len = ds.edges[s.edge].len;
  return bearing(c[0], pointAlong(c, Math.min(dist, Math.max(1, len))));
}

/** Fahrtrichtung am Ende eines Schritts (über die letzten `dist` Meter) */
export function headingAtEnd(ds: Dataset, s: Step, dist = 40): number {
  const c = stepCoords(ds, s);
  const len = ds.edges[s.edge].len;
  return bearing(pointAlong(c, Math.max(0, len - dist)), c[c.length - 1]);
}

export function generateTrack(ds: Dataset, opts: { area?: AreaFilter | null; maneuvers: number; rng?: () => number; avoid?: LngLat[]; fixedStart?: () => SimStart | null }): Track | null {
  const rng = opts.rng ?? Math.random;
  const area = opts.area ?? null;
  for (let attempt = 0; attempt < 30; attempt++) {
    const start = opts.fixedStart ? opts.fixedStart() : pickSimStart(ds, { area, avoid: opts.avoid, rng });
    if (!start) return null;
    let cur: Step = { edge: start.edge.id, forward: start.forward };
    const steps: Step[] = [];
    const used = new Set<number>([cur.edge]);
    const maneuvers: Maneuver[] = [];
    const name = (s: Step) => ds.edgeName(ds.edges[s.edge]) || 'unbenannte Straße';
    let dist = start.edge.len; // Start am Anfangsknoten der Kante
    let ok = true;
    let guard = 0;
    while (maneuvers.length < opts.maneuvers && guard++ < 400) {
      const v = cur.forward ? ds.edges[cur.edge].to : ds.edges[cur.edge].from;
      const outs: Step[] = [];
      for (const eid of ds.adj[v]) {
        if (eid === cur.edge || used.has(eid)) continue;
        const e = ds.edges[eid];
        const fwd = e.from === v;
        if (!drivable(e, area) || !canTraverse(e, fwd, 'car-time') || !ds.turnAllowed(cur.edge, v, eid)) continue;
        outs.push({ edge: eid, forward: fwd });
      }
      if (!outs.length) {
        ok = false;
        break;
      }
      const withAngle = outs.map((o) => ({ o, ang: turnAngle(ds, cur, o), same: name(o) === name(cur) })).filter((x) => Math.abs(x.ang) < 150);
      if (!withAngle.length) {
        ok = false;
        break;
      }
      const isDecision = withAngle.length > 1 || !withAngle[0].same;
      let next = withAngle[0];
      if (isDecision) {
        const straight = withAngle.filter((x) => x.same).sort((a, b) => Math.abs(a.ang) - Math.abs(b.ang))[0];
        const turns = withAngle.filter((x) => !x.same && ds.edges[x.o.edge].street >= 0);
        // weiter geradeaus (gleiche Straße) oder abbiegen in eine benannte Straße
        next = straight && (rng() < 0.4 || !turns.length) ? straight : turns.length ? turns[Math.floor(rng() * turns.length)] : withAngle[Math.floor(rng() * withAngle.length)];
        if (!next.same || Math.abs(next.ang) >= 25) {
          // Himmelsrichtung direkt nach dem Abbiegen (dort wird danach gefragt)
          maneuvers.push({ node: v, turn: turnOf(next.ang), distBefore: dist, fromStreet: name(cur), toStreet: name(next.o), headingAfter: headingAtStart(ds, next.o), step: steps.length });
          dist = 0;
        }
      }
      steps.push(next.o);
      used.add(next.o.edge);
      dist += ds.edges[next.o.edge].len;
      cur = next.o;
    }
    if (!ok || maneuvers.length < opts.maneuvers) continue;
    // Abstände plausibel? (keine winzigen Teilstücke, Gesamtstrecke nicht zu kurz)
    if (maneuvers.some((m) => m.distBefore < 70) || maneuvers.reduce((a, m) => a + m.distBefore, 0) < 600) continue;
    const lastEdge = ds.edges[cur.edge];
    const endPoint = cur.forward ? lastEdge.coords[lastEdge.coords.length - 1] : lastEdge.coords[0];
    const startNode = start.forward ? start.edge.from : start.edge.to;
    const startIt = ds.intersections.find((i) => i.n === startNode);
    // Die Strecke beginnt am Anfangsknoten der Kante: Richtung dort (nicht in der Kantenmitte)
    start.point = ds.nodes[startNode];
    start.heading = headingAtStart(ds, { edge: start.edge.id, forward: start.forward });
    const streetsVisited = [...new Set([start.edge.street, ...steps.map((s) => ds.edges[s.edge].street)].filter((x) => x >= 0))];
    return {
      start,
      startLabel: startIt ? `Kreuzung ${ds.intersectionLabel(startIt)}` : onStreet(start.street.name),
      steps,
      maneuvers,
      endPoint,
      endStreet: name(cur),
      endHeading: headingAtEnd(ds, cur),
      finalDist: dist,
      streetsVisited,
    };
  }
  return null;
}

/** Kreuzungen/Einmündungen je Manöver (für Anweisungen ohne Meterangaben) */
export function trackJunctions(ds: Dataset, t: Track): TrackJunctions | null {
  try {
    return analyseManeuvers(ds, { edge: t.start.edge.id, forward: t.start.forward }, t.steps, t.maneuvers.map((m) => m.node), t.maneuvers.map((m) => m.step));
  } catch {
    return null; // Anweisung fällt dann auf Meterangaben zurück
  }
}

/**
 * Fahranweisung für ein Manöver, wahlweise mit oder ohne Straßennamen. Mit Kreuzungsanalyse:
 * „Nimm die zweite Straße rechts“, ohne: „Nach ca. 300 m biegst du rechts ab“.
 */
export function maneuverText(m: Maneuver, withNames: boolean, j?: ManeuverJunctions | null): string {
  if (j) return junctionInstruction(m.turn, j, withNames ? m.toStreet : undefined);
  const how = m.turn === 'geradeaus' ? 'fährst du geradeaus weiter' : `biegst du ${m.turn} ab`;
  const into = withNames ? (m.turn === 'geradeaus' ? ` (die Straße heißt jetzt ${m.toStreet})` : ` ${inStreet(m.toStreet)}`) : '';
  return `Nach ca. ${fmtDist(m.distBefore)} ${how}${into}.`;
}

/** Letzter Abschnitt bis zum Halt */
export function endText(t: Track, j?: TrackJunctions | null): string {
  const d = fmtDist(Math.max(60, t.finalDist));
  if (j?.tail.length) return `Du passierst noch ${describeJunctions(j.tail)} und hältst nach ca. ${d} an.`;
  if (j) return `Ohne eine weitere Kreuzung zu passieren, hältst du nach ca. ${d} an.`;
  return `Nach ca. ${d} hältst du an.`;
}

export function startText(t: Track, withNames: boolean): string {
  const dir = compassName(t.start.heading);
  return withNames ? `Start: ${t.startLabel}. Du fährst ${onStreet(t.start.street.name)} Richtung ${dir}.` : `Start: ${t.startLabel}. Du fährst Richtung ${dir}.`;
}
