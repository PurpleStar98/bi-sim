/**
 * Zentrale Gebietslogik: Was gehört zum gewählten Trainingsgebiet?
 *
 * Eine einzige Definition für Aufgaben, Antwortoptionen, Statistik, Prognose und Straße des Tages:
 *  - Straße: gehört dazu, wenn mind. 25 % ihrer Länge im Gebiet liegen (bzw. sie ausdrücklich gewählt wurde)
 *    → Grenzstraßen, die nur angeschnitten werden, zählen nicht.
 *  - Knoten/Kreuzung: liegt im Gebiet (Punkt-in-Fläche) oder gehört zu einer ausdrücklich gewählten Straße.
 *  - Lernobjekt/Antwort: gehört dazu, wenn es eine Straße bzw. Kreuzung des Gebiets betrifft.
 * „Ganz Bielefeld“ (area = null) schließt alles ein.
 */
import type { AreaFilter } from './areas';
import { buildAreaFilter } from './areas';
import type { Dataset, Street } from './dataset';
import { FLAG_CAR } from './dataset';
import type { LearnItem } from '../learning/srs';
import type { Attempt } from '../storage/db';
import { StreetResolver } from '../stats/knowledge';

export const inArea = (area: AreaFilter | null | undefined, s: Street) => !area || area.hasStreet(s);
export const nodeInArea = (area: AreaFilter | null | undefined, n: number) => !area || area.hasNode(n);

/** Straßen, die im Gebiet tatsächlich trainiert werden können (gleiche Auswahl wie im Straßenquiz) */
export function trainableStreets(ds: Dataset, area: AreaFilter | null | undefined): Street[] {
  return ds.streets.filter((s) => inArea(area, s) && (s.e.some((i) => ds.edges[i].flags & FLAG_CAR) || s.len > 80));
}

/** Prüft Lernobjekte und Antworten auf Zugehörigkeit zum Gebiet (mit Zwischenspeicher) */
export class AreaScope {
  private res: StreetResolver;
  private cache = new Map<string, boolean>();
  private intNode = new Map<string, number>();
  constructor(
    readonly ds: Dataset,
    readonly area: AreaFilter | null,
  ) {
    this.res = new StreetResolver(ds);
    for (const it of ds.intersections) this.intNode.set(it.id, it.n);
  }
  /** Lernobjekt-ID (z. B. "street:…", "intersection:…", "route:a-b") */
  item(id: string, detail?: Record<string, unknown>): boolean {
    if (!this.area) return true;
    const key = detail?.streets ? `${id}|${String(detail.streets)}` : id;
    const c = this.cache.get(key);
    if (c !== undefined) return c;
    let v: boolean;
    if (id.startsWith('intersection:')) {
      const n = this.intNode.get(id.slice('intersection:'.length));
      v = n !== undefined && this.area.hasNode(n);
    } else if (id.startsWith('route:')) {
      // Route: Start und Ziel im Gebiet
      const [a, b] = id.slice(6).split('-').map(Number);
      v = this.ds.nodes[a] !== undefined && this.ds.nodes[b] !== undefined && this.area.hasNode(a) && this.area.hasNode(b);
    } else {
      const streets = this.res.forItem(id, detail);
      v = streets.some((i) => this.area!.hasStreet(this.ds.streets[i]));
    }
    this.cache.set(key, v);
    return v;
  }
  learnItem(it: LearnItem) {
    return this.item(it.id);
  }
  attempt(a: Attempt) {
    return this.item(a.itemId, a.detail);
  }
}

/** Lernstand und Antworten auf das Gebiet einschränken (für Statistik und Prognose) */
export function scopeData<T extends { items: LearnItem[]; attempts: Attempt[] }>(ds: Dataset, area: AreaFilter | null, d: T): T {
  if (!area) return d;
  const sc = new AreaScope(ds, area);
  return { ...d, items: d.items.filter((i) => sc.learnItem(i)), attempts: d.attempts.filter((a) => sc.attempt(a)) };
}

/** Schnittmenge zweier Gebiete (z. B. Bezirksschwerpunkt innerhalb eines eigenen Gebiets) */
export function intersectAreas(a: AreaFilter | null, b: AreaFilter | null): AreaFilter | null {
  if (!a) return b;
  if (!b) return a;
  const bbox: [number, number, number, number] = [Math.max(a.bbox[0], b.bbox[0]), Math.max(a.bbox[1], b.bbox[1]), Math.min(a.bbox[2], b.bbox[2]), Math.min(a.bbox[3], b.bbox[3])];
  return {
    key: `${a.key}&${b.key}`,
    name: `${b.name} in „${a.name}“`,
    bbox: bbox[0] < bbox[2] && bbox[1] < bbox[3] ? bbox : a.bbox,
    districts: a.districts.filter((d) => b.districts.includes(d)),
    polygons: [],
    streetIds: [],
    containsPoint: (p) => a.containsPoint(p) && b.containsPoint(p),
    hasEdge: (e) => a.hasEdge(e) && b.hasEdge(e),
    hasStreet: (s) => a.hasStreet(s) && b.hasStreet(s),
    hasNode: (n) => a.hasNode(n) && b.hasNode(n),
  };
}

/** Bezirk als Gebiet, auf das gewählte Gebiet beschränkt */
export function districtWithin(ds: Dataset, area: AreaFilter | null, district: string): AreaFilter {
  const d = buildAreaFilter(ds, { name: district, districts: [district], polygons: [] }, `d:${district}`);
  return intersectAreas(area, d)!;
}
