/**
 * Routing auf dem eigenen Straßengraphen (läuft vollständig im Browser, kein Server nötig).
 * Dijkstra mit Binär-Heap; Alternativrouten über das Strafkosten-Verfahren.
 */
import type { Dataset, Edge } from '../data/dataset';
import { FLAG_CAR, FLAG_ONEWAY, FLAG_ONEWAY_REV } from '../data/dataset';
import { bearing, type LngLat } from '../geo/geo';

export type Profile = 'car-time' | 'car-dist' | 'any' | 'match';
export interface Step {
  edge: number;
  forward: boolean;
}
export interface Path {
  steps: Step[];
  nodes: number[];
  len: number;
  time: number; // Sekunden (Pkw-Schätzung)
  cost: number;
}

export function canTraverse(e: Edge, forward: boolean, profile: Profile): boolean {
  if (profile === 'any' || profile === 'match') return true;
  if (!(e.flags & FLAG_CAR)) return false;
  if (forward && e.flags & FLAG_ONEWAY_REV) return false;
  if (!forward && e.flags & FLAG_ONEWAY) return false;
  return true;
}

export function edgeTime(e: Edge): number {
  // Pauschal etwas unter dem Tempolimit (Ampeln, Abbiegen); Sekunden
  const v = Math.max(5, e.speed * (e.speed >= 70 ? 0.85 : 0.7)) / 3.6;
  return e.len / v;
}

export function isWrongWay(e: Edge, forward: boolean) {
  return forward ? (e.flags & FLAG_ONEWAY_REV) !== 0 : (e.flags & FLAG_ONEWAY) !== 0;
}

export function edgeCost(e: Edge, profile: Profile, forward = true): number {
  if (profile === 'car-time') return edgeTime(e);
  // Map-Matching: Gegenrichtung von Einbahnstraßen nur, wenn die Zeichnung es klar verlangt
  if (profile === 'match' && isWrongWay(e, forward)) return e.len * 3 + 30;
  return e.len;
}

class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const k = this.k;
    const v = this.v;
    k.push(key);
    v.push(val);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const k = this.k;
    const v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length) {
      k[0] = lk;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}

export interface SearchResult {
  dist: Map<number, number>;
  prevEdge: Map<number, Step>;
}

/** Dijkstra von (ggf. mehreren) Startknoten aus, optional begrenzt durch maxCost oder Zielknoten. */
export function dijkstra(
  ds: Dataset,
  sources: { node: number; cost: number }[],
  profile: Profile,
  opts: { maxCost?: number; targets?: Set<number>; penalty?: Map<number, number> } = {},
): SearchResult {
  const dist = new Map<number, number>();
  const prevEdge = new Map<number, Step>();
  const done = new Set<number>();
  const heap = new Heap();
  for (const s of sources) {
    if ((dist.get(s.node) ?? Infinity) > s.cost) {
      dist.set(s.node, s.cost);
      heap.push(s.cost, s.node);
    }
  }
  let remaining = opts.targets ? new Set(opts.targets) : null;
  while (heap.size) {
    const [d, u] = heap.pop();
    if (done.has(u)) continue;
    done.add(u);
    if (remaining) {
      remaining.delete(u);
      if (!remaining.size) break;
    }
    if (opts.maxCost !== undefined && d > opts.maxCost) break;
    for (const eid of ds.adj[u]) {
      const e = ds.edges[eid];
      const forward = e.from === u;
      const v = forward ? e.to : e.from;
      if (!canTraverse(e, forward, profile)) continue;
      let c = edgeCost(e, profile, forward);
      const pen = opts.penalty?.get(eid);
      if (pen) c *= pen;
      const nd = d + c;
      if (nd < (dist.get(v) ?? Infinity)) {
        dist.set(v, nd);
        prevEdge.set(v, { edge: eid, forward });
        heap.push(nd, v);
      }
    }
  }
  remaining = null;
  return { dist, prevEdge };
}

export function buildPath(ds: Dataset, res: SearchResult, target: number): Path | null {
  if (!res.dist.has(target)) return null;
  const steps: Step[] = [];
  const nodes = [target];
  let cur = target;
  let guard = 0;
  while (res.prevEdge.has(cur) && guard++ < 100000) {
    const st = res.prevEdge.get(cur)!;
    steps.push(st);
    const e = ds.edges[st.edge];
    cur = st.forward ? e.from : e.to;
    nodes.push(cur);
    if (res.dist.get(cur) === 0 && !res.prevEdge.has(cur)) break;
  }
  steps.reverse();
  nodes.reverse();
  return pathFromSteps(ds, steps, nodes, res.dist.get(target)!);
}

export function pathFromSteps(ds: Dataset, steps: Step[], nodes?: number[], cost?: number): Path {
  let len = 0;
  let time = 0;
  for (const s of steps) {
    const e = ds.edges[s.edge];
    len += e.len;
    time += edgeTime(e);
  }
  if (!nodes) {
    nodes = [];
    if (steps.length) {
      const e0 = ds.edges[steps[0].edge];
      nodes.push(steps[0].forward ? e0.from : e0.to);
      for (const s of steps) {
        const e = ds.edges[s.edge];
        nodes.push(s.forward ? e.to : e.from);
      }
    }
  }
  return { steps, nodes, len, time, cost: cost ?? len };
}

export interface RouteOptions {
  penalty?: Map<number, number>;
  /** Bereits befahrene Kante (z. B. aktuelle Position in der Simulation): kein Wenden direkt am Start */
  startStep?: Step;
}

/**
 * Kürzester/schnellster Weg. Für Pkw-Profile wird abbiegegenau gesucht (Zustand = befahrene Kante):
 * OSM-Abbiegeverbote werden eingehalten, Wenden ist nur in Sackgassen möglich, Abbiegen kostet Zeit.
 */
export function shortestPath(ds: Dataset, from: number, to: number, profile: Profile = 'car-time', penaltyOrOpts?: Map<number, number> | RouteOptions): Path | null {
  const opts: RouteOptions = penaltyOrOpts instanceof Map ? { penalty: penaltyOrOpts } : (penaltyOrOpts ?? {});
  if (from === to && !opts.startStep) return { steps: [], nodes: [from], len: 0, time: 0, cost: 0 };
  if (profile === 'car-time' || profile === 'car-dist') return turnAwarePath(ds, from, to, profile, opts);
  const res = dijkstra(ds, [{ node: from, cost: 0 }], profile, { targets: new Set([to]), penalty: opts.penalty });
  return buildPath(ds, res, to);
}

const stateId = (s: Step) => s.edge * 2 + (s.forward ? 1 : 0);
const stateStep = (id: number): Step => ({ edge: id >> 1, forward: (id & 1) === 1 });
const endNode = (ds: Dataset, s: Step) => (s.forward ? ds.edges[s.edge].to : ds.edges[s.edge].from);

/** Fahrtrichtung beim Verlassen (atEnd) bzw. Betreten einer Kante */
function stepBearing(ds: Dataset, s: Step, atEnd: boolean): number {
  const c = ds.edges[s.edge].coords;
  const seq = s.forward ? c : c.slice().reverse();
  return atEnd ? bearing(seq[seq.length - 2], seq[seq.length - 1]) : bearing(seq[0], seq[1]);
}

/** Abbiegewinkel: negativ = links, positiv = rechts (Grad) */
export function turnAngle(ds: Dataset, a: Step, b: Step): number {
  return ((stepBearing(ds, b, false) - stepBearing(ds, a, true) + 540) % 360) - 180;
}

function turnCost(ds: Dataset, a: Step, b: Step, profile: Profile): number {
  if (profile !== 'car-time') return 0;
  const d = turnAngle(ds, a, b);
  const ad = Math.abs(d);
  if (ad < 30) return 0;
  if (ad > 150) return 25;
  return d < 0 ? 9 : 4; // Linksabbiegen dauert im Rechtsverkehr länger
}

function turnAwarePath(ds: Dataset, from: number, to: number, profile: Profile, opts: RouteOptions): Path | null {
  const dist = new Map<number, number>();
  const prev = new Map<number, number>();
  const done = new Set<number>();
  const heap = new Heap();
  const initial = new Set<number>();
  const cost = (e: Edge, fwd: boolean) => edgeCost(e, profile, fwd) * (opts.penalty?.get(e.id) ?? 1);
  if (opts.startStep) {
    const id = stateId(opts.startStep);
    dist.set(id, 0);
    initial.add(id);
    heap.push(0, id);
  } else {
    for (const eid of ds.adj[from]) {
      const e = ds.edges[eid];
      for (const fwd of e.from === e.to ? [true, false] : [e.from === from]) {
        if (!canTraverse(e, fwd, profile)) continue;
        const id = stateId({ edge: eid, forward: fwd });
        const c = cost(e, fwd);
        if (c < (dist.get(id) ?? Infinity)) {
          dist.set(id, c);
          initial.add(id);
          heap.push(c, id);
        }
      }
    }
  }
  let found = -1;
  while (heap.size) {
    const [d, u] = heap.pop();
    if (done.has(u)) continue;
    done.add(u);
    const st = stateStep(u);
    const v = endNode(ds, st);
    if (v === to && !(opts.startStep && initial.has(u) && from !== to)) {
      found = u;
      break;
    }
    const outs: Step[] = [];
    for (const eid of ds.adj[v]) {
      if (eid === st.edge) continue;
      const e = ds.edges[eid];
      for (const fwd of e.from === e.to ? [true, false] : [e.from === v]) if (canTraverse(e, fwd, profile)) outs.push({ edge: eid, forward: fwd });
    }
    // Wenden nur, wenn es nicht weitergeht (Sackgasse)
    if (!outs.length && canTraverse(ds.edges[st.edge], !st.forward, profile)) outs.push({ edge: st.edge, forward: !st.forward });
    for (const o of outs) {
      if (o.edge !== st.edge && !ds.turnAllowed(st.edge, v, o.edge)) continue;
      const id = stateId(o);
      const nd = d + cost(ds.edges[o.edge], o.forward) + turnCost(ds, st, o, profile);
      if (nd < (dist.get(id) ?? Infinity)) {
        dist.set(id, nd);
        prev.set(id, u);
        heap.push(nd, id);
      }
    }
  }
  if (found < 0) return null;
  const steps: Step[] = [];
  let cur: number | undefined = found;
  while (cur !== undefined) {
    if (opts.startStep && initial.has(cur)) break;
    steps.push(stateStep(cur));
    cur = prev.get(cur);
  }
  steps.reverse();
  const p = pathFromSteps(ds, steps);
  if (opts.startStep && !steps.length) p.nodes = [endNode(ds, opts.startStep)];
  return { ...p, cost: dist.get(found)! };
}

/** Abbiegeverbote und Wendemanöver in einer Route finden. */
export function turnViolations(ds: Dataset, steps: Step[]): { at: number; from: string; to: string; kind: 'verbot' | 'wenden' }[] {
  const out: { at: number; from: string; to: string; kind: 'verbot' | 'wenden' }[] = [];
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1];
    const b = steps[i];
    const v = endNode(ds, a);
    const name = (s: Step) => ds.edgeName(ds.edges[s.edge]) || 'unbenannter Weg';
    if (a.edge === b.edge) {
      const deadEnd = ds.adj[v].length <= 1;
      if (!deadEnd) out.push({ at: v, from: name(a), to: name(b), kind: 'wenden' });
    } else if (!ds.turnAllowed(a.edge, v, b.edge)) out.push({ at: v, from: name(a), to: name(b), kind: 'verbot' });
  }
  return out;
}

/** Route über Zwischenpunkte (Knoten). */
export function routeVia(ds: Dataset, nodes: number[], profile: Profile = 'car-time'): Path | null {
  const steps: Step[] = [];
  for (let i = 1; i < nodes.length; i++) {
    const p = shortestPath(ds, nodes[i - 1], nodes[i], profile);
    if (!p) return null;
    steps.push(...p.steps);
  }
  return pathFromSteps(ds, steps);
}

export function pathGeometry(ds: Dataset, steps: Step[]): LngLat[] {
  const out: LngLat[] = [];
  for (const s of steps) {
    const c = ds.edges[s.edge].coords;
    const seq = s.forward ? c : c.slice().reverse();
    if (out.length) out.push(...seq.slice(1));
    else out.push(...seq);
  }
  return out;
}

/** Anteil (nach Länge) der Kanten von a, die auch in b vorkommen. */
export function overlapShare(ds: Dataset, a: Step[], b: Step[]): number {
  const set = new Set(b.map((s) => s.edge));
  let shared = 0;
  let total = 0;
  for (const s of a) {
    const l = ds.edges[s.edge].len;
    total += l;
    if (set.has(s.edge)) shared += l;
  }
  return total > 0 ? shared / total : 0;
}

/**
 * Mehrere plausible Routen: schnellste, kürzeste und bis zu zwei Alternativen
 * (Strafkosten auf bereits genutzten Kanten). Nur Routen bis 40 % länger als die kürzeste.
 */
export function plausibleRoutes(ds: Dataset, from: number, to: number, max = 3, startStep?: Step): (Path & { label: string })[] {
  const out: (Path & { label: string })[] = [];
  const fastest = shortestPath(ds, from, to, 'car-time', { startStep });
  if (!fastest) return out;
  out.push({ ...fastest, label: 'Schnellste Route' });
  const shortest = shortestPath(ds, from, to, 'car-dist', { startStep });
  if (shortest && overlapShare(ds, shortest.steps, fastest.steps) < 0.9) out.push({ ...shortest, label: 'Kürzeste Route' });
  const minLen = Math.min(...out.map((p) => p.len));
  const penalty = new Map<number, number>();
  for (let k = 0; k < 4 && out.length < max; k++) {
    for (const p of out) for (const s of p.steps) penalty.set(s.edge, (penalty.get(s.edge) ?? 1) * 1.6);
    const alt = shortestPath(ds, from, to, 'car-time', { penalty, startStep });
    if (!alt) break;
    const real = pathFromSteps(ds, alt.steps);
    if (real.len > minLen * 1.4) continue;
    if (out.some((p) => overlapShare(ds, real.steps, p.steps) > 0.75)) continue;
    out.push({ ...real, label: 'Alternative' });
  }
  return out;
}

/** Nächster Graphknoten (optional nur im Hauptnetz / für Pkw). */
export function nearestNode(ds: Dataset, p: LngLat, radius = 400, carOnly = true): number | null {
  const near = ds.edgesNear(p, radius, (e) => (!carOnly || (e.flags & FLAG_CAR) !== 0) && (e.flags & 16) !== 0);
  if (!near.length) return null;
  const e = near[0].edge;
  return near[0].along < e.len / 2 ? e.from : e.to;
}
