/** Geometrische Grundfunktionen. Koordinaten immer als [lon, lat] in Grad. */
export type LngLat = [number, number];

const R = 6371008.8;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Kompasskurs von a nach b (0 = Nord, 90 = Ost). */
export function bearing(a: LngLat, b: LngLat): number {
  const φ1 = toRad(a[1]);
  const φ2 = toRad(b[1]);
  const Δλ = toRad(b[0] - a[0]);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function angleDiff(a: number, b: number): number {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}

/** Lokale ebene Projektion in Metern (für kleine Gebiete wie eine Stadt völlig ausreichend genau). */
export class LocalProjection {
  readonly kx: number;
  readonly ky = 111132.954;
  constructor(readonly lat0: number, readonly lon0: number) {
    this.kx = 111319.49 * Math.cos(toRad(lat0));
  }
  toXY(p: LngLat): [number, number] {
    return [(p[0] - this.lon0) * this.kx, (p[1] - this.lat0) * this.ky];
  }
  toLngLat(x: number, y: number): LngLat {
    return [x / this.kx + this.lon0, y / this.ky + this.lat0];
  }
}
/** Projektion für Bielefeld */
export const BI_PROJ = new LocalProjection(52.02, 8.53);

export interface NearestResult {
  dist: number; // Meter
  point: LngLat;
  segIndex: number; // Index des Segments in der Linie
  t: number; // 0..1 Position im Segment
  along: number; // Meter vom Linienanfang
}

/** Nächster Punkt auf einer Linie. */
export function nearestOnLine(p: LngLat, line: LngLat[], proj = BI_PROJ): NearestResult {
  const [px, py] = proj.toXY(p);
  let best: NearestResult = { dist: Infinity, point: line[0], segIndex: 0, t: 0, along: 0 };
  let acc = 0;
  let [ax, ay] = proj.toXY(line[0]);
  if (line.length === 1) return { ...best, dist: Math.hypot(px - ax, py - ay) };
  for (let i = 1; i < line.length; i++) {
    const [bx, by] = proj.toXY(line[i]);
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    const d = Math.hypot(px - qx, py - qy);
    const segLen = Math.sqrt(l2);
    if (d < best.dist) best = { dist: d, point: proj.toLngLat(qx, qy), segIndex: i - 1, t, along: acc + t * segLen };
    acc += segLen;
    ax = bx;
    ay = by;
  }
  return best;
}

export function lineLength(line: LngLat[]): number {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += haversine(line[i - 1], line[i]);
  return s;
}

/** Teilstück einer Linie zwischen zwei Längenpositionen (Meter). from > to liefert umgekehrte Richtung. */
export function sliceLine(line: LngLat[], from: number, to: number): LngLat[] {
  if (from > to) return sliceLine(line, to, from).reverse();
  const out: LngLat[] = [];
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const l = haversine(a, b);
    const s0 = acc;
    const s1 = acc + l;
    if (s1 >= from && s0 <= to) {
      const ta = l > 0 ? Math.max(0, (from - s0) / l) : 0;
      const tb = l > 0 ? Math.min(1, (to - s0) / l) : 1;
      const pa: LngLat = [a[0] + (b[0] - a[0]) * ta, a[1] + (b[1] - a[1]) * ta];
      const pb: LngLat = [a[0] + (b[0] - a[0]) * tb, a[1] + (b[1] - a[1]) * tb];
      if (!out.length) out.push(pa);
      out.push(pb);
    }
    acc = s1;
  }
  return out.length ? out : [line[0]];
}

/** Punkt in bestimmter Entfernung entlang einer Linie. */
export function pointAlong(line: LngLat[], dist: number): LngLat {
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const l = haversine(line[i - 1], line[i]);
    if (acc + l >= dist) {
      const t = l > 0 ? (dist - acc) / l : 0;
      return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
    }
    acc += l;
  }
  return line[line.length - 1];
}

/** Linie in gleichmäßigen Abständen neu abtasten. */
export function resample(line: LngLat[], step: number): LngLat[] {
  if (line.length < 2) return line.slice();
  const total = lineLength(line);
  const n = Math.max(1, Math.round(total / step));
  const out: LngLat[] = [];
  for (let i = 0; i <= n; i++) out.push(pointAlong(line, (total * i) / n));
  return out;
}

export function bboxOf(points: LngLat[]): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

export function pointInRing(pt: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInMultiPolygon(pt: LngLat, mp: LngLat[][][]): boolean {
  return mp.some((poly) => pointInRing(pt, poly[0]) && !poly.slice(1).some((h) => pointInRing(pt, h)));
}

export function formatDistance(m: number): string {
  if (!Number.isFinite(m)) return '–';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',')} km`;
}

export function compassName(b: number): string {
  const names = ['Norden', 'Nordosten', 'Osten', 'Südosten', 'Süden', 'Südwesten', 'Westen', 'Nordwesten'];
  return names[Math.round((((b % 360) + 360) % 360) / 45) % 8];
}
