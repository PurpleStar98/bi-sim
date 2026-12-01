/**
 * Nachbarstraßen: eng beieinanderliegende, leicht verwechselbare Straßen erkennen.
 *
 * Nähe wird an der tatsächlichen Geometrie gemessen – kürzester Abstand zwischen den Straßenlinien
 * (Segment zu Segment), nicht zwischen Mittelpunkten (lange Straßen hätten sonst scheinbar große Abstände).
 *
 * Verwechslungsgefahr eines Paares (Score, höher = schwerer zu unterscheiden):
 *  - Nähe:            1 − Abstand / Radius                     (0 … 1)
 *  - Parallelverlauf: ähnliche Hauptachse (≤ 20°), gerade, ohne gemeinsame Kreuzung   + 0,6
 *  - ähnliche Größe:  Längenverhältnis ≥ 0,4                                          + 0,2
 *  - ähnliche Bedeutung (Straßenklasse ± 1)                                           + 0,2
 *  - direkte Kreuzung/Einmündung (Nachbarn im Netz)                                   + 0,1
 * Triviale Kombinationen werden vermieden: keine Straßen ohne Namen, unter 60 m, mit gleichem Namen im Bereich,
 * keine Hauptverkehrsstraßen als „Nachbarn“ kleiner Wohnstraßen (die kennt man ohnehin), nur aus dem
 * gewählten Trainingsgebiet, und ein Bereich muss kompakt sein (größte Ausdehnung je Nähe-Stufe begrenzt).
 */
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { trainableStreets } from '../data/scope';
import { LocalProjection, type LngLat } from '../geo/geo';

export type Closeness = 'eng' | 'mittel' | 'weit';
export const CLOSENESS: Record<Closeness, { radius: number; span: number; label: string; text: string }> = {
  eng: { radius: 120, span: 800, label: 'Direkt nebeneinander', text: 'höchstens ca. 120 m Abstand' },
  mittel: { radius: 250, span: 1300, label: 'Im selben Viertel', text: 'höchstens ca. 250 m Abstand' },
  weit: { radius: 500, span: 2300, label: 'Im Stadtteil', text: 'höchstens ca. 500 m Abstand' },
};

type Seg = [number, number, number, number];
interface Geo {
  segs: Seg[];
  box: [number, number, number, number];
}
const cache = new WeakMap<Dataset, { proj: LocalProjection; geo: Map<number, Geo>; eligible?: Set<number>; touch?: Map<number, Set<number>> }>();
function ctx(ds: Dataset) {
  let c = cache.get(ds);
  if (!c) {
    const [w, s, e, n] = ds.meta.bbox;
    c = { proj: new LocalProjection((s + n) / 2, (w + e) / 2), geo: new Map() };
    cache.set(ds, c);
  }
  return c;
}
function geoOf(ds: Dataset, st: Street): Geo {
  const c = ctx(ds);
  let g = c.geo.get(st.idx);
  if (!g) {
    const segs: Seg[] = [];
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ei of st.e) {
      const pts = ds.edges[ei].coords.map((p) => c.proj.toXY(p));
      for (let i = 1; i < pts.length; i++) {
        const [x1, y1] = pts[i - 1];
        const [x2, y2] = pts[i];
        segs.push([x1, y1, x2, y2]);
        box[0] = Math.min(box[0], x1, x2);
        box[1] = Math.min(box[1], y1, y2);
        box[2] = Math.max(box[2], x1, x2);
        box[3] = Math.max(box[3], y1, y2);
      }
    }
    g = { segs, box };
    c.geo.set(st.idx, g);
  }
  return g;
}
function ptSeg(px: number, py: number, s: Seg) {
  const dx = s[2] - s[0];
  const dy = s[3] - s[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - s[0]) * dx + (py - s[1]) * dy) / l2)) : 0;
  return Math.hypot(px - (s[0] + t * dx), py - (s[1] + t * dy));
}
function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}
function segSeg(a: Seg, b: Seg) {
  const d1 = cross(a[0], a[1], a[2], a[3], b[0], b[1]);
  const d2 = cross(a[0], a[1], a[2], a[3], b[2], b[3]);
  const d3 = cross(b[0], b[1], b[2], b[3], a[0], a[1]);
  const d4 = cross(b[0], b[1], b[2], b[3], a[2], a[3]);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(ptSeg(a[0], a[1], b), ptSeg(a[2], a[3], b), ptSeg(b[0], b[1], a), ptSeg(b[2], b[3], a));
}
const boxGap = (a: Geo['box'], b: Geo['box']) => Math.hypot(Math.max(0, b[0] - a[2], a[0] - b[2]), Math.max(0, b[1] - a[3], a[1] - b[3]));

/** Kürzester Abstand zweier Straßen (Meter, Geometrie zu Geometrie); über `limit` hinaus nur „> limit“ */
export function streetDistance(ds: Dataset, a: Street, b: Street, limit = Infinity): number {
  const ga = geoOf(ds, a);
  const gb = geoOf(ds, b);
  if (boxGap(ga.box, gb.box) > limit) return Infinity;
  let best = Infinity;
  for (const sa of ga.segs) {
    const bx: Geo['box'] = [Math.min(sa[0], sa[2]), Math.min(sa[1], sa[3]), Math.max(sa[0], sa[2]), Math.max(sa[1], sa[3])];
    if (boxGap(bx, gb.box) >= best) continue;
    for (const sb of gb.segs) {
      const d = segSeg(sa, sb);
      if (d < best) {
        best = d;
        if (best === 0) return 0;
      }
    }
  }
  return best;
}

/** Größte Ausdehnung einer Straßengruppe (Diagonale der Hülle, Meter) */
export function groupSpan(ds: Dataset, streets: Street[]): number {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of streets) {
    const g = geoOf(ds, s).box;
    box[0] = Math.min(box[0], g[0]);
    box[1] = Math.min(box[1], g[1]);
    box[2] = Math.max(box[2], g[2]);
    box[3] = Math.max(box[3], g[3]);
  }
  return Math.hypot(box[2] - box[0], box[3] - box[1]);
}

/** Für Nachbarschaftsaufgaben geeignete Straßen: benannt, ≥ 60 m, trainierbar (befahrbar oder länger) */
function eligibleSet(ds: Dataset): Set<number> {
  const c = ctx(ds);
  c.eligible ??= new Set(trainableStreets(ds, null).filter((s) => s.name.trim().length > 1 && s.len >= 60 && s.e.length > 0).map((s) => s.idx));
  return c.eligible;
}
function touches(ds: Dataset, a: number, b: number) {
  const c = ctx(ds);
  if (!c.touch) {
    c.touch = new Map();
    for (const it of ds.intersections)
      for (const x of it.s) {
        if (!c.touch.has(x)) c.touch.set(x, new Set());
        for (const y of it.s) if (y !== x) c.touch.get(x)!.add(y);
      }
  }
  return c.touch.get(a)?.has(b) ?? false;
}

export interface Neighbor {
  street: Street;
  dist: number;
  score: number;
  parallel: boolean;
  touching: boolean;
}

/** Verwechslungsgefahr zweier Straßen (siehe Kopfkommentar) */
export function confusion(ds: Dataset, a: Street, b: Street, dist: number, radius: number): Omit<Neighbor, 'street' | 'dist'> {
  const angle = Math.min(Math.abs(a.ax - b.ax), 180 - Math.abs(a.ax - b.ax));
  const touching = dist === 0 || touches(ds, a.idx, b.idx);
  const parallel = !touching && angle <= 20 && a.str >= 0.75 && b.str >= 0.75 && Math.min(a.len, b.len) >= 80;
  let score = Math.max(0, 1 - dist / radius);
  if (parallel) score += 0.6;
  if (Math.min(a.len, b.len) / Math.max(a.len, b.len) >= 0.4) score += 0.2;
  if (Math.abs(a.rank - b.rank) <= 1) score += 0.2;
  if (touching) score += 0.1;
  return { score, parallel, touching };
}

/** Geeignete, gleichrangig verwechselbare Nachbarn einer Straße innerhalb des Radius (nach Verwechslungsgefahr) */
export function confusableNeighbors(ds: Dataset, s: Street, radius: number, inScope: (x: Street) => boolean = () => true): Neighbor[] {
  const ok = eligibleSet(ds);
  const cand = new Set<number>();
  const pts = s.e.flatMap((i) => ds.edges[i].coords);
  const step = Math.max(1, Math.floor(pts.length / 40));
  for (let i = 0; i < pts.length; i += step) for (const n of ds.edgesNear(pts[i], radius)) if (n.edge.street >= 0 && n.edge.street !== s.idx) cand.add(n.edge.street);
  const last = pts[pts.length - 1];
  if (last) for (const n of ds.edgesNear(last, radius)) if (n.edge.street >= 0 && n.edge.street !== s.idx) cand.add(n.edge.street);
  const out: Neighbor[] = [];
  for (const i of cand) {
    const x = ds.streets[i];
    if (!ok.has(i) || x.name === s.name || !inScope(x)) continue;
    // Hauptverkehrsstraßen sind als Nachbarn kleiner Straßen keine echte Verwechslungsgefahr
    if (x.rank <= 1 && s.rank >= 3) continue;
    const dist = streetDistance(ds, s, x, radius);
    if (dist > radius) continue;
    out.push({ street: x, dist, ...confusion(ds, s, x, dist, radius) });
  }
  return out.sort((a, b) => b.score - a.score);
}

export interface Cluster {
  seed: Street;
  streets: Street[];
  closeness: Closeness;
  /** größter Abstand eines Mitglieds zu seinem nächsten Nachbarn in der Gruppe (Meter) */
  maxGap: number;
  span: number;
  parallelPairs: number;
  /** mittlere Verwechslungsgefahr benachbarter Paare */
  confusion: number;
  bbox: [number, number, number, number];
}

/** Zusammenhängende Gruppe verwechselbarer Straßen um eine Ausgangsstraße */
export function buildCluster(ds: Dataset, seed: Street, closeness: Closeness, area: AreaFilter | null, size = 6): Cluster | null {
  const { radius, span } = CLOSENESS[closeness];
  const inScope = (x: Street) => !area || area.hasStreet(x);
  if (!eligibleSet(ds).has(seed.idx) || !inScope(seed)) return null;
  const members: Street[] = [seed];
  const names = new Set([seed.name]);
  const pool = new Map<number, Map<number, Neighbor>>(); // Kandidat → (Mitglied → Beziehung)
  const addNeighbors = (m: Street) => {
    for (const n of confusableNeighbors(ds, m, radius, inScope)) {
      if (!pool.has(n.street.idx)) pool.set(n.street.idx, new Map());
      pool.get(n.street.idx)!.set(m.idx, n);
    }
  };
  addNeighbors(seed);
  while (members.length < size) {
    let best: { s: Street; score: number } | null = null;
    for (const [idx, rel] of pool) {
      const s = ds.streets[idx];
      if (names.has(s.name)) continue;
      if (groupSpan(ds, [...members, s]) > span) continue;
      // Summe der Verwechslungsgefahr mit allen Mitgliedern in Reichweite, leicht bevorzugt nah an der Ausgangsstraße
      let score = 0;
      for (const n of rel.values()) score += n.score;
      score += rel.has(seed.idx) ? 0.3 : 0;
      if (!best || score > best.score) best = { s, score };
    }
    if (!best) break;
    members.push(best.s);
    names.add(best.s.name);
    pool.delete(best.s.idx);
    addNeighbors(best.s);
  }
  if (members.length < 4) return null;
  // Kennzahlen
  let maxGap = 0;
  let parallelPairs = 0;
  let confSum = 0;
  let confN = 0;
  for (const a of members) {
    let near = Infinity;
    for (const b of members) {
      if (a === b) continue;
      const d = streetDistance(ds, a, b, radius * 3);
      near = Math.min(near, d);
      if (a.idx < b.idx && d <= radius) {
        const c = confusion(ds, a, b, d, radius);
        confSum += c.score;
        confN++;
        if (c.parallel) parallelPairs++;
      }
    }
    maxGap = Math.max(maxGap, near);
  }
  const lines = members.flatMap((s) => ds.streetLines(s).flat());
  const bbox: [number, number, number, number] = [Math.min(...lines.map((p) => p[0])), Math.min(...lines.map((p) => p[1])), Math.max(...lines.map((p) => p[0])), Math.max(...lines.map((p) => p[1]))];
  return { seed, streets: members, closeness, maxGap: Math.round(maxGap), span: Math.round(groupSpan(ds, members)), parallelPairs, confusion: confN ? confSum / confN : 0, bbox };
}

/**
 * Bereich automatisch wählen: mehrere Ausgangsstraßen (bevorzugt solche mit Lernbedarf) prüfen und eine Gruppe
 * mit hoher Verwechslungsgefahr wählen. Mit `near` die Straße am angetippten Punkt als Ausgang.
 */
export function suggestCluster(
  ds: Dataset,
  area: AreaFilter | null,
  closeness: Closeness,
  opts: { rng?: () => number; near?: LngLat; need?: (s: Street) => number; avoid?: Set<number>; tries?: number; size?: number } = {},
): Cluster | null {
  const rng = opts.rng ?? Math.random;
  const ok = eligibleSet(ds);
  const pool = trainableStreets(ds, area).filter((s) => ok.has(s.idx) && s.rank >= 2);
  if (!pool.length) return null;
  if (opts.near) {
    const sorted = pool.map((s) => ({ s, d: ds.distanceToStreet(opts.near!, s).dist })).sort((a, b) => a.d - b.d);
    for (const { s } of sorted.slice(0, 6)) {
      const c = buildCluster(ds, s, closeness, area, opts.size);
      if (c) return c;
    }
    return null;
  }
  const need = opts.need ?? (() => 1);
  const weighted = pool.filter((s) => !opts.avoid?.has(s.idx)).map((s) => ({ s, w: Math.max(0.05, need(s)) }));
  const total = weighted.reduce((a, b) => a + b.w, 0);
  const pick = () => {
    let r = rng() * total;
    for (const x of weighted) if ((r -= x.w) <= 0) return x.s;
    return weighted[weighted.length - 1]?.s;
  };
  const found: { c: Cluster; v: number }[] = [];
  const tried = new Set<number>();
  for (let k = 0; k < (opts.tries ?? 24) && found.length < 8; k++) {
    const s = pick();
    if (!s || tried.has(s.idx)) continue;
    tried.add(s.idx);
    const c = buildCluster(ds, s, closeness, area, opts.size);
    if (!c) continue;
    const needAvg = c.streets.reduce((a, x) => a + need(x), 0) / c.streets.length;
    found.push({ c, v: c.confusion * (1 + 0.15 * c.parallelPairs) * (0.6 + needAvg) * Math.min(1, c.streets.length / 6) });
  }
  if (!found.length) return null;
  found.sort((a, b) => b.v - a.v);
  // etwas Abwechslung: einer der besten drei
  return found[Math.floor(rng() * Math.min(3, found.length))].c;
}

/** Kurzbegründung, warum zwei Straßen verwechselbar sind (für Erklärungen) */
export function relationText(n: Pick<Neighbor, 'dist' | 'parallel' | 'touching'>): string {
  if (n.parallel) return `verläuft parallel, ca. ${Math.max(10, Math.round(n.dist / 10) * 10)} m entfernt`;
  if (n.touching) return 'trifft auf sie';
  return `ca. ${Math.max(10, Math.round(n.dist / 10) * 10)} m entfernt`;
}
