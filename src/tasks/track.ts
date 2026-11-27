/**
 * Simulierte Fahrstrecke über mehrere Kreuzungen (Streckenverfolgung, Orientierung ohne Karte).
 * Die Strecke ist mit dem Auto fahrbar: Einbahnstraßen, Abbiegeverbote, kein Wenden.
 */
import type { Dataset, Edge } from '../data/dataset';
import { FLAG_CAR, FLAG_MAIN } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { compassName, type LngLat } from '../geo/geo';
import { canTraverse, turnAngle, type Step } from '../routing/graph';
import { pickSimStart, type SimStart } from './routeTasks';

export type Turn = 'geradeaus' | 'halb rechts' | 'rechts' | 'halb links' | 'links';
export interface Maneuver {
  node: number;
  turn: Turn;
  distBefore: number; // Meter seit dem letzten Manöver
  fromStreet: string;
  toStreet: string;
  headingAfter: number;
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

function stepHeading(ds: Dataset, s: Step) {
  const c = ds.edges[s.edge].coords;
  const seq = s.forward ? c : c.slice().reverse();
  const a = seq[Math.max(0, seq.length - 2)];
  const b = seq[seq.length - 1];
  return ((Math.atan2((b[0] - a[0]) * Math.cos((b[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI + 360) % 360;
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
          maneuvers.push({ node: v, turn: turnOf(next.ang), distBefore: dist, fromStreet: name(cur), toStreet: name(next.o), headingAfter: 0 });
          dist = 0;
        }
      }
      steps.push(next.o);
      used.add(next.o.edge);
      dist += ds.edges[next.o.edge].len;
      cur = next.o;
      if (maneuvers.length) maneuvers[maneuvers.length - 1].headingAfter = stepHeading(ds, cur);
    }
    if (!ok || maneuvers.length < opts.maneuvers) continue;
    // Abstände plausibel? (keine winzigen Teilstücke, Gesamtstrecke nicht zu kurz)
    if (maneuvers.some((m) => m.distBefore < 70) || maneuvers.reduce((a, m) => a + m.distBefore, 0) < 600) continue;
    const lastEdge = ds.edges[cur.edge];
    const endPoint = cur.forward ? lastEdge.coords[lastEdge.coords.length - 1] : lastEdge.coords[0];
    const startNode = start.forward ? start.edge.from : start.edge.to;
    const startIt = ds.intersections.find((i) => i.n === startNode);
    start.point = ds.nodes[startNode];
    const streetsVisited = [...new Set([start.edge.street, ...steps.map((s) => ds.edges[s.edge].street)].filter((x) => x >= 0))];
    return {
      start,
      startLabel: startIt ? `Kreuzung ${ds.intersectionLabel(startIt)}` : `auf der ${start.street.name}`,
      steps,
      maneuvers,
      endPoint,
      endStreet: name(cur),
      endHeading: stepHeading(ds, cur),
      finalDist: dist,
      streetsVisited,
    };
  }
  return null;
}

export function fmtDist(m: number) {
  if (m < 100) return `${Math.round(m / 10) * 10} m`;
  if (m < 1000) return `${Math.round(m / 50) * 50} m`;
  return `${(Math.round(m / 100) / 10).toString().replace('.', ',')} km`;
}

/** Fahranweisung für ein Manöver, wahlweise mit oder ohne Straßennamen */
export function maneuverText(m: Maneuver, withNames: boolean): string {
  const how = m.turn === 'geradeaus' ? 'fährst du geradeaus weiter' : `biegst du ${m.turn} ab`;
  const into = withNames ? (m.turn === 'geradeaus' ? ` (die Straße heißt jetzt ${m.toStreet})` : ` in die ${m.toStreet}`) : '';
  return `Nach ca. ${fmtDist(m.distBefore)} ${how}${into}.`;
}

export function startText(t: Track, withNames: boolean): string {
  const dir = compassName(t.start.heading);
  return withNames ? `Start: ${t.startLabel}. Du fährst auf der ${t.start.street.name} Richtung ${dir}.` : `Start: ${t.startLabel}. Du fährst Richtung ${dir}.`;
}
