/**
 * Lädt und dekodiert die vom Importer erzeugten Datendateien (public/data/*).
 * Alle Daten stammen aus OpenStreetMap (© OpenStreetMap-Mitwirkende, ODbL).
 */
import { bboxOf, haversine, nearestOnLine, pointInMultiPolygon, type LngLat } from '../geo/geo';

export const FLAG_CAR = 1;
export const FLAG_ONEWAY = 2; // nur in Richtung from -> to
export const FLAG_ONEWAY_REV = 4; // nur in Richtung to -> from
export const FLAG_ROUNDABOUT = 8;
export const FLAG_MAIN = 16; // gehört zum größten zusammenhängenden Netzteil

export interface Edge {
  id: number;
  from: number;
  to: number;
  street: number; // Index in streets, -1 = kein Lernobjekt
  cls: string;
  flags: number;
  len: number; // Meter
  speed: number; // km/h
  coords: LngLat[];
  extName?: string; // Bezeichnung für Kanten ohne Lernobjekt
}

export interface DistrictShare {
  n: string;
  s: number;
}

export interface Street {
  idx: number;
  id: string;
  name: string;
  d: DistrictShare[];
  len: number;
  rank: number; // 1 = Hauptverkehrsstraße … 5 = Nebenweg
  bbox: [number, number, number, number];
  c: LngLat;
  e: number[];
  dup?: number; // Anzahl gleichnamiger Straßen an anderen Orten (inkl. dieser)
  ax: number; // Hauptachse 0..180°
  str: number; // Geradheit 0..1
  cul?: number; // Sackgasse laut Daten
}

export interface Intersection {
  id: string;
  n: number;
  s: number[];
  d?: string;
}

export interface Meta {
  version: number;
  city: string;
  builtAt: string;
  source: string;
  osmDataTimestamp: string;
  attribution: string;
  bbox: [number, number, number, number];
  classes: string[];
  districts: string[];
  report: Record<string, unknown> & { warnings: string[] };
}

export interface DistrictFeature {
  name: string;
  level: number;
  polys: LngLat[][][];
  bbox: [number, number, number, number];
}

export class Dataset {
  readonly nodes: LngLat[];
  readonly edges: Edge[];
  readonly adj: number[][];
  readonly streets: Street[];
  readonly intersections: Intersection[];
  readonly districts: DistrictFeature[];
  readonly cityPolys: LngLat[][][] | null;
  readonly byStreetName = new Map<string, Street[]>();
  readonly intersectionsByStreet = new Map<number, Intersection[]>();
  /** Abbiegeverbote/-gebote: Schlüssel "vonKante|Knoten" */
  readonly turnRules = new Map<string, { no: Set<number>; only: Set<number> }>();
  private grid = new Map<string, number[]>();
  private readonly cell = 0.003; // ~ 200–330 m

  constructor(
    readonly meta: Meta,
    network: { nodes: number[]; edges: [number, number, number, number, number, number, number, number[]][]; names?: Record<string, string>; turns?: [number, number, number, number][] },
    streets: Omit<Street, 'idx'>[],
    intersections: Intersection[],
    districtsGeo: { features: { properties: { name: string; level: number }; geometry: { coordinates: LngLat[][][] } }[] },
  ) {
    this.nodes = [];
    for (let i = 0; i < network.nodes.length; i += 2) this.nodes.push([network.nodes[i] / 1e6, network.nodes[i + 1] / 1e6]);
    this.adj = this.nodes.map(() => []);
    this.edges = network.edges.map((a, id) => {
      const [from, to, street, cls, flags, len, speed, inner] = a;
      const coords: LngLat[] = [this.nodes[from]];
      let x = Math.round(this.nodes[from][0] * 1e6);
      let y = Math.round(this.nodes[from][1] * 1e6);
      for (let j = 0; j < inner.length; j += 2) {
        x += inner[j];
        y += inner[j + 1];
        coords.push([x / 1e6, y / 1e6]);
      }
      coords.push(this.nodes[to]);
      this.adj[from].push(id);
      if (to !== from) this.adj[to].push(id);
      const e: Edge = { id, from, to, street, cls: meta.classes[cls] ?? 'road', flags, len, speed, coords };
      const ext = network.names?.[String(id)];
      if (ext) e.extName = ext;
      return e;
    });
    for (const [from, via, to, only] of network.turns ?? []) {
      const k = `${from}|${via}`;
      const r = this.turnRules.get(k) ?? { no: new Set<number>(), only: new Set<number>() };
      (only ? r.only : r.no).add(to);
      this.turnRules.set(k, r);
    }
    this.streets = streets.map((s, idx) => ({ ...s, idx }));
    for (const s of this.streets) {
      const list = this.byStreetName.get(s.name) ?? [];
      list.push(s);
      this.byStreetName.set(s.name, list);
    }
    this.intersections = intersections;
    for (const it of intersections)
      for (const s of it.s) {
        const l = this.intersectionsByStreet.get(s) ?? [];
        l.push(it);
        this.intersectionsByStreet.set(s, l);
      }
    this.districts = districtsGeo.features
      .filter((f) => f.properties.level !== 6)
      .map((f) => ({ name: f.properties.name, level: f.properties.level, polys: f.geometry.coordinates, bbox: bboxOf(f.geometry.coordinates.flatMap((p) => p[0])) }));
    const city = districtsGeo.features.find((f) => f.properties.level === 6);
    this.cityPolys = city ? city.geometry.coordinates : null;
    // Raster-Index über Kanten
    this.edges.forEach((e) => {
      const b = bboxOf(e.coords);
      for (let gx = Math.floor(b[0] / this.cell); gx <= Math.floor(b[2] / this.cell); gx++)
        for (let gy = Math.floor(b[1] / this.cell); gy <= Math.floor(b[3] / this.cell); gy++) {
          const k = `${gx},${gy}`;
          const l = this.grid.get(k);
          if (l) l.push(e.id);
          else this.grid.set(k, [e.id]);
        }
    });
  }

  /** Kanten in der Nähe eines Punktes, sortiert nach Entfernung. */
  edgesNear(p: LngLat, radius: number, filter?: (e: Edge) => boolean) {
    const dLon = radius / (111320 * Math.cos((p[1] * Math.PI) / 180));
    const dLat = radius / 110540;
    const seen = new Set<number>();
    const out: { edge: Edge; dist: number; point: LngLat; along: number }[] = [];
    for (let gx = Math.floor((p[0] - dLon) / this.cell); gx <= Math.floor((p[0] + dLon) / this.cell); gx++)
      for (let gy = Math.floor((p[1] - dLat) / this.cell); gy <= Math.floor((p[1] + dLat) / this.cell); gy++) {
        for (const id of this.grid.get(`${gx},${gy}`) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const e = this.edges[id];
          if (filter && !filter(e)) continue;
          const n = nearestOnLine(p, e.coords);
          if (n.dist <= radius) out.push({ edge: e, dist: n.dist, point: n.point, along: n.along });
        }
      }
    return out.sort((a, b) => a.dist - b.dist);
  }

  /** Geometrie einer Straße als Liste von Linien. */
  streetLines(s: Street): LngLat[][] {
    return s.e.map((i) => this.edges[i].coords);
  }

  /** Kürzeste Entfernung eines Punktes zur Straßengeometrie. */
  distanceToStreet(p: LngLat, s: Street) {
    let best = { dist: Infinity, point: s.c as LngLat };
    for (const i of s.e) {
      const n = nearestOnLine(p, this.edges[i].coords);
      if (n.dist < best.dist) best = { dist: n.dist, point: n.point };
    }
    return best;
  }

  districtOf(p: LngLat): string | null {
    for (const d of this.districts) {
      if (p[0] < d.bbox[0] || p[0] > d.bbox[2] || p[1] < d.bbox[1] || p[1] > d.bbox[3]) continue;
      if (pointInMultiPolygon(p, d.polys)) return d.name;
    }
    return null;
  }

  primaryDistrict(s: Street): string | null {
    return s.d[0]?.n ?? null;
  }

  streetInDistrict(s: Street, district: string | null | undefined, minShare = 0.2) {
    if (!district) return true;
    return s.d.some((x) => x.n === district && x.s >= minShare);
  }

  /** Anzeigename, ggf. mit Bezirk, wenn der Name mehrfach vorkommt. */
  streetLabel(s: Street): string {
    if (!s.dup) return s.name;
    const d = this.primaryDistrict(s);
    return d ? `${s.name} (${d})` : s.name;
  }

  intersectionLabel(it: Intersection): string {
    return it.s.map((i) => this.streets[i].name).join(' / ');
  }

  edgeName(e: Edge): string {
    if (e.street >= 0) return this.streets[e.street].name;
    return e.extName ?? '';
  }

  /** Sinnvolle Schwierigkeit 1 (leicht) – 3 (schwer) für eine Straße. */
  streetDifficulty(s: Street): 1 | 2 | 3 {
    if (s.rank <= 3 || s.len >= 2500) return 1;
    if (s.len >= 700) return 2;
    return 3;
  }

  /** Darf man von Kante "from" über Knoten "via" in Kante "to" abbiegen (laut OSM-Abbiegeregeln)? */
  turnAllowed(from: number, via: number, to: number): boolean {
    const r = this.turnRules.get(`${from}|${via}`);
    if (!r) return true;
    if (r.only.size && !r.only.has(to)) return false;
    return !r.no.has(to);
  }

  nodeDistance(a: number, b: number) {
    return haversine(this.nodes[a], this.nodes[b]);
  }
}

let cached: Promise<Dataset> | null = null;

export function dataUrl(file: string) {
  const base = (import.meta.env?.BASE_URL as string | undefined) ?? '/';
  return `${base}data/${file}`;
}

export function loadDataset(): Promise<Dataset> {
  if (!cached) {
    const get = async (f: string) => {
      const r = await fetch(dataUrl(f));
      if (!r.ok) throw new Error(`Datei ${f} konnte nicht geladen werden (${r.status})`);
      return r.json();
    };
    cached = Promise.all([get('meta.json'), get('network.json'), get('streets.json'), get('intersections.json'), get('districts.geojson')])
      .then(([m, n, s, i, d]) => new Dataset(m, n, s, i, d))
      .catch((e) => {
        cached = null;
        throw e;
      });
  }
  return cached;
}
