/** Erzeugung von Routenaufgaben (Start/Ziel) und Simulations-Startpunkten aus dem Straßennetz. */
import type { Dataset, Edge, Street } from '../data/dataset';
import { FLAG_CAR, FLAG_MAIN, FLAG_ONEWAY, FLAG_ONEWAY_REV } from '../data/dataset';
import { bearing, haversine, pointAlong, type LngLat } from '../geo/geo';
import { shuffle } from '../learning/quiz';
import { shortestPath, type Step } from '../routing/graph';
import type { AreaFilter } from '../data/areas';

export interface Place {
  node: number;
  label: string;
  kind: 'kreuzung' | 'strasse';
  point: LngLat;
  intersectionId?: string;
  street?: number; // bei kind 'strasse'
}
export interface RouteTask {
  id: string;
  start: Place;
  target: Place;
  straight: number;
  district?: string | null;
  /** aktuelle Position/Fahrtrichtung (Simulation): Route muss in diese Richtung beginnen */
  startStep?: Step;
}

export const ROUTE_DISTANCES: Record<1 | 2 | 3, [number, number]> = { 1: [700, 1800], 2: [1800, 3800], 3: [3800, 8000] };

const isDrivable = (e: Edge) => (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service';
/** Knoten, der sinnvoll mit dem Auto erreichbar ist (mindestens zwei befahrbare Straßen, keine reine Zufahrt) */
function carNode(ds: Dataset, n: number) {
  return ds.adj[n].filter((eid) => isDrivable(ds.edges[eid])).length >= 2;
}

export function placeForNode(ds: Dataset, node: number): Place {
  const it = ds.intersections.find((i) => i.n === node);
  if (it) return { node, label: `Kreuzung ${ds.intersectionLabel(it)}`, kind: 'kreuzung', point: ds.nodes[node], intersectionId: it.id };
  const e = ds.adj[node].map((i) => ds.edges[i]).find((x) => ds.edgeName(x));
  return { node, label: e ? `${ds.edgeName(e)}` : 'Punkt im Straßennetz', kind: 'strasse', point: ds.nodes[node], street: e && e.street >= 0 ? e.street : undefined };
}

export function generateRouteTask(
  ds: Dataset,
  opts: { difficulty: 1 | 2 | 3; area?: AreaFilter | null; rng?: () => number; from?: { node: number; startStep?: Step }; intersectionsOnly?: boolean; range?: [number, number]; districts?: [string, string] },
): RouteTask | null {
  const rng = opts.rng ?? Math.random;
  const [dMin, dMax] = opts.range ?? ROUTE_DISTANCES[opts.difficulty];
  const area = opts.area ?? null;
  const ints = ds.intersections.filter((it) => carNode(ds, it.n) && (!area || area.hasNode(it.n)));
  if (opts.districts) {
    // Verbindung zwischen zwei Stadtbezirken: Start in A, Ziel in B (Entfernung ergibt sich aus der Lage)
    const [A, B] = opts.districts;
    const inA = ds.intersections.filter((it) => carNode(ds, it.n) && it.d === A);
    const inB = ds.intersections.filter((it) => carNode(ds, it.n) && it.d === B);
    for (let k = 0; k < 40 && inA.length && inB.length; k++) {
      const a = inA[Math.floor(rng() * inA.length)];
      const b = inB[Math.floor(rng() * inB.length)];
      const straight = haversine(ds.nodes[a.n], ds.nodes[b.n]);
      if (straight < 800 || straight > 12000) continue;
      if (!shortestPath(ds, a.n, b.n, 'car-time')) continue;
      return { id: `${a.n}-${b.n}`, start: placeForNode(ds, a.n), target: placeForNode(ds, b.n), straight, district: `${A} → ${B}` };
    }
    return null;
  }
  const streetNodes = (s: Street) => s.e.flatMap((i) => (isDrivable(ds.edges[i]) ? [ds.edges[i].from, ds.edges[i].to] : [])).filter((n) => carNode(ds, n));
  for (let attempt = 0; attempt < 60; attempt++) {
    const startNode = opts.from?.node ?? ints[Math.floor(rng() * ints.length)]?.n;
    if (startNode === undefined) return null;
    const pa = ds.nodes[startNode];
    // Ziel: Kreuzung (70 %) oder Punkt an einer Straße (30 %)
    let targetNode: number | null = null;
    if (opts.intersectionsOnly || rng() < 0.7) {
      const cands = ints.filter((b) => {
        const d = haversine(ds.nodes[b.n], pa);
        return d >= dMin && d <= dMax;
      });
      targetNode = cands.length ? cands[Math.floor(rng() * cands.length)].n : null;
    } else {
      const streets = shuffle(ds.streets.filter((s) => (!area || area.hasStreet(s)) && haversine(s.c, pa) >= dMin && haversine(s.c, pa) <= dMax), rng);
      for (const s of streets.slice(0, 10)) {
        const ns = streetNodes(s);
        if (ns.length) {
          targetNode = ns[Math.floor(ns.length / 2)];
          break;
        }
      }
    }
    if (targetNode === null || targetNode === startNode) continue;
    const straight = haversine(pa, ds.nodes[targetNode]);
    if (straight < dMin || straight > dMax) continue;
    // Nur Aufgaben, die mit dem Auto tatsächlich fahrbar sind (Einbahnstraßen, Abbiegeverbote, kein Wenden am Start)
    if (!shortestPath(ds, startNode, targetNode, 'car-time', { startStep: opts.from?.startStep })) continue;
    const start = placeForNode(ds, startNode);
    const target = placeForNode(ds, targetNode);
    return { id: `${startNode}-${targetNode}`, start, target, straight, district: area?.name ?? null, startStep: opts.from?.startStep };
  }
  return null;
}

/** Startsituation für die Orientierungssimulation */
export interface SimStart {
  edge: Edge;
  point: LngLat;
  heading: number; // Fahrtrichtung in Grad
  forward: boolean; // Bewegung von edge.from nach edge.to
  street: Street;
  aheadNode: number;
  /** 'bild': Blickrichtung des Fotos (berechnet), 'strasse': simulierte Fahrtrichtung entlang der Straße */
  headingSource: 'strasse' | 'bild';
  /** Abweichung der Kamera von der Straßenachse in Grad (nur bei Fotos) */
  imageDeviation?: number;
}

export function headingOnEdge(e: Edge, along: number, forward: boolean): number {
  const a = pointAlong(e.coords, Math.max(0, along - 10));
  const b = pointAlong(e.coords, Math.min(e.len, along + 10));
  const h = bearing(a, b);
  return forward ? h : (h + 180) % 360;
}

export function pickSimStart(ds: Dataset, opts: { area?: AreaFilter | null; avoid?: LngLat[]; rng?: () => number; minAvoidDist?: number }): SimStart | null {
  const rng = opts.rng ?? Math.random;
  const avoid = opts.avoid ?? [];
  const minD = opts.minAvoidDist ?? 400;
  const edges = ds.edges.filter((e) => e.street >= 0 && e.flags & FLAG_CAR && e.flags & FLAG_MAIN && e.len >= 60 && e.cls !== 'service' && (!opts.area || opts.area.hasEdge(e)));
  for (let i = 0; i < 80; i++) {
    const e = edges[Math.floor(rng() * edges.length)];
    if (!e) return null;
    const along = e.len * (0.3 + rng() * 0.4);
    const point = pointAlong(e.coords, along);
    if (avoid.some((p) => haversine(p, point) < minD) && i < 70) continue;
    let forward = rng() < 0.5;
    // nicht in eine Sackgasse hineinstarten, wenn die Gegenrichtung möglich ist
    if (ds.adj[forward ? e.to : e.from].length <= 1) forward = !forward;
    if (e.flags & FLAG_ONEWAY) forward = true;
    if (e.flags & FLAG_ONEWAY_REV) forward = false;
    return { edge: e, point, heading: headingOnEdge(e, along, forward), forward, street: ds.streets[e.street], aheadNode: forward ? e.to : e.from, headingSource: 'strasse' };
  }
  return null;
}

/**
 * Welche andere benannte Straße erreicht man als Nächstes, wenn man der Straße in Fahrtrichtung folgt?
 * Liefert null, wenn das nicht eindeutig bestimmbar ist.
 */
export function nextCrossing(ds: Dataset, start: SimStart): { streets: number[]; node: number; dist: number } | null {
  let node = start.aheadNode;
  let prevEdge = start.edge;
  let dist = 0;
  const cur = start.street.idx;
  for (let k = 0; k < 30 && dist < 2500; k++) {
    const incident = ds.adj[node].map((i) => ds.edges[i]);
    const others = [...new Set(incident.filter((e) => e.street >= 0 && e.street !== cur && ds.streets[e.street].name !== start.street.name).map((e) => e.street))];
    if (others.length) return { streets: others, node, dist };
    // geradeaus auf derselben Straße weiter
    const inB = bearing(prevEdge.from === node ? prevEdge.coords[1] : prevEdge.coords[prevEdge.coords.length - 2], ds.nodes[node]);
    const cont = incident
      .filter((e) => e.id !== prevEdge.id && e.street === cur)
      .map((e) => {
        const fwd = e.from === node;
        const nextPt = fwd ? e.coords[1] : e.coords[e.coords.length - 2];
        const diff = Math.abs(((bearing(ds.nodes[node], nextPt) - inB + 540) % 360) - 180);
        return { e, fwd, diff };
      })
      .sort((a, b) => a.diff - b.diff)[0];
    if (!cont || cont.diff > 60) return null;
    dist += cont.e.len;
    prevEdge = cont.e;
    node = cont.fwd ? cont.e.to : cont.e.from;
  }
  return null;
}
