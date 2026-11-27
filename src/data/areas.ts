/**
 * Trainingsgebiete: frei kombinierbare Stadtbezirke und/oder selbst gezeichnete Umrisse
 * (z. B. ein eigenes Alltagsgebiet, das nicht an Bezirksgrenzen endet).
 */
import { useCallback, useEffect, useState } from 'react';
import { bboxOf, pointInRing, type LngLat } from '../geo/geo';
import { kvGet, kvSet } from '../storage/db';
import type { Dataset, Edge, Street } from './dataset';

export interface TrainingArea {
  id: string;
  name: string;
  districts: string[];
  polygons: LngLat[][]; // geschlossene Ringe
  /** einzeln gewählte Straßen (IDs), z. B. aus der Heatmap oder entlang einer Route */
  streets?: string[];
  created: number;
}

export interface AreaDef {
  name: string;
  districts: string[];
  polygons: LngLat[][];
  streets?: string[];
}

export interface AreaFilter {
  key: string;
  name: string;
  bbox: [number, number, number, number];
  districts: string[];
  polygons: LngLat[][];
  streetIds: string[];
  containsPoint(p: LngLat): boolean;
  hasEdge(e: Edge): boolean;
  hasStreet(s: Street): boolean;
  hasNode(n: number): boolean;
}

/** Mindestanteil der Straßenlänge im Gebiet, damit eine Straße dazugehört */
export const AREA_MIN_SHARE = 0.25;

export function buildAreaFilter(ds: Dataset, def: AreaDef, key: string): AreaFilter {
  const dset = new Set(def.districts);
  const idToIdx = new Map(ds.streets.map((s) => [s.id, s.idx]));
  const chosen = new Set((def.streets ?? []).map((id) => idToIdx.get(id)).filter((x): x is number => x !== undefined));
  const polys = def.polygons.filter((r) => r.length >= 4).map((r) => ({ ring: r, bbox: bboxOf(r) }));
  const inPoly = (p: LngLat) => polys.some((x) => p[0] >= x.bbox[0] && p[0] <= x.bbox[2] && p[1] >= x.bbox[1] && p[1] <= x.bbox[3] && pointInRing(p, x.ring));
  const containsPoint = (p: LngLat) => inPoly(p) || (dset.size > 0 && dset.has(ds.districtOf(p) ?? ''));
  const edgeCache = new Map<number, boolean>();
  const nodeCache = new Map<number, boolean>();
  const streetCache = new Map<number, boolean>();
  const hasEdge = (e: Edge) => {
    let v = edgeCache.get(e.id);
    if (v === undefined) {
      v = chosen.has(e.street) || containsPoint(e.coords[Math.floor(e.coords.length / 2)]);
      edgeCache.set(e.id, v);
    }
    return v;
  };
  const hasStreet = (s: Street) => {
    let v = streetCache.get(s.idx);
    if (v === undefined && chosen.has(s.idx)) v = true;
    if (v === undefined && !dset.size && !polys.length) v = false;
    if (v === undefined) {
      let share: number;
      if (!polys.length) share = s.d.filter((d) => dset.has(d.n)).reduce((a, d) => a + d.s, 0);
      else {
        let inside = 0;
        for (const i of s.e) if (hasEdge(ds.edges[i])) inside += ds.edges[i].len;
        share = inside / Math.max(1, s.e.reduce((a, i) => a + ds.edges[i].len, 0));
      }
      v = share >= AREA_MIN_SHARE;
      streetCache.set(s.idx, v);
    }
    return v;
  };
  const hasNode = (n: number) => {
    let v = nodeCache.get(n);
    if (v === undefined) {
      v = ds.adj[n].some((e) => chosen.has(ds.edges[e].street)) || containsPoint(ds.nodes[n]);
      nodeCache.set(n, v);
    }
    return v;
  };
  const boxes = [...ds.districts.filter((d) => dset.has(d.name)).map((d) => d.bbox), ...polys.map((p) => p.bbox), ...[...chosen].map((i) => ds.streets[i].bbox)];
  const bbox: [number, number, number, number] = boxes.length
    ? [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))]
    : ds.meta.bbox;
  return { key, name: def.name, bbox, districts: def.districts, polygons: def.polygons, streetIds: def.streets ?? [], containsPoint, hasEdge, hasStreet, hasNode };
}

const filterCache = new Map<string, AreaFilter>();

/** Schlüssel: "" = ganz Bielefeld, "d:<Bezirk>" = ein Stadtbezirk, "a:<id>" = eigenes Gebiet */
export function resolveArea(ds: Dataset, key: string, areas: TrainingArea[]): AreaFilter | null {
  if (!key) return null;
  const area = key.startsWith('a:') ? areas.find((a) => a.id === key.slice(2)) : null;
  const cacheKey = area ? `${key}|${JSON.stringify([area.districts, area.polygons, area.streets ?? []])}` : key;
  const cached = filterCache.get(cacheKey);
  if (cached) return cached;
  let f: AreaFilter | null = null;
  if (key.startsWith('d:') && ds.meta.districts.includes(key.slice(2))) f = buildAreaFilter(ds, { name: key.slice(2), districts: [key.slice(2)], polygons: [] }, key);
  else if (area) f = buildAreaFilter(ds, area, key);
  if (f) filterCache.set(cacheKey, f);
  return f;
}

export function areaLabel(key: string, areas: TrainingArea[]): string {
  if (!key) return 'Ganz Bielefeld';
  if (key.startsWith('d:')) return `Bezirk ${key.slice(2)}`;
  return areas.find((a) => a.id === key.slice(2))?.name ?? 'Unbekanntes Gebiet';
}

/** Gespeicherte Gebiete (lokal, IndexedDB) */
export function useAreas() {
  const [areas, setAreas] = useState<TrainingArea[] | null>(null);
  const reload = useCallback(() => {
    kvGet<TrainingArea[]>('areas', []).then(setAreas);
  }, []);
  useEffect(reload, [reload]);
  const save = useCallback(async (a: TrainingArea) => {
    const list = await kvGet<TrainingArea[]>('areas', []);
    const next = [...list.filter((x) => x.id !== a.id), a].sort((x, y) => x.created - y.created);
    await kvSet('areas', next);
    setAreas(next);
  }, []);
  const remove = useCallback(async (id: string) => {
    const next = (await kvGet<TrainingArea[]>('areas', [])).filter((x) => x.id !== id);
    await kvSet('areas', next);
    setAreas(next);
  }, []);
  return { areas, save, remove, reload };
}
