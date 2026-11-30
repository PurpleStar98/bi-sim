/**
 * „Straße des Tages“: jeden Tag eine Straße aus dem Datenbestand – für den ganzen Tag gleich, ohne baldige Wiederholung.
 *
 * Auswahl: aus sinnvollen Straßen (mind. 250 m, befahrbar, Rang ≤ 4); Straßen mit belegter Namensherkunft
 * werden bevorzugt (etwa jeden dritten Tag, solange vorhanden). Bereits gezeigte Straßen (letzte 365 Tage)
 * werden übersprungen, bis alle einmal dran waren. Die Wahl wird gespeichert und bleibt so stabil.
 *
 * Inhalte: nur Fakten aus den Daten – Lage, Länge, Verlauf, Querstraßen (OSM) und, falls vorhanden,
 * die Namensherkunft laut OSM-Tag name:etymology(:wikidata) mit Beschreibung aus Wikidata. Nichts wird erfunden.
 */
import { dataUrl, FLAG_CAR, type Dataset, type Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { axisName } from '../geo/heading';
import { kvGet, kvSet } from '../storage/db';
import { cityRelation } from './tips';

export interface StreetInfoFile {
  v: number;
  builtAt?: string;
  source?: string;
  entities: Record<string, { l: string; d?: string; h?: 1; b?: number; x?: number }>;
  streets: Record<string, { q?: string; et?: string; old?: string[] }>;
}

let infoCache: Promise<StreetInfoFile | null> | null = null;
export function loadStreetInfo(): Promise<StreetInfoFile | null> {
  if (!infoCache)
    infoCache = fetch(dataUrl('street-info.json'))
      .then((r) => (r.ok ? (r.json() as Promise<StreetInfoFile>) : null))
      .catch(() => null);
  return infoCache;
}

/** Lokales Datum als Schlüssel (der Tag wechselt um Mitternacht Ortszeit) */
export function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function hasNameInfo(info: StreetInfoFile | null, s: Street): boolean {
  const x = info?.streets[s.id];
  return !!x && (!!(x.q && info!.entities[x.q]) || !!x.et);
}

export interface DayPick {
  day: string;
  id: string;
  /** Trainingsgebiet, für das die Straße gewählt wurde ('' = ganz Bielefeld) */
  area?: string;
}

/** Kandidaten: sinnvolle, befahrbare Straßen im Trainingsgebiet; feste Reihenfolge (unabhängig von Ladereihenfolge) */
export function candidatePool(ds: Dataset, area?: AreaFilter | null): Street[] {
  return ds.streets.filter((s) => s.len >= 250 && s.rank <= 4 && s.e.some((i) => ds.edges[i].flags & FLAG_CAR) && (!area || area.hasStreet(s))).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Straße für einen Tag und ein Gebiet (rein, deterministisch; ohne Speicherzugriff) */
export function pickStreetOfDay(ds: Dataset, info: StreetInfoFile | null, day: string, history: DayPick[], area?: AreaFilter | null): Street | null {
  const areaKey = area?.key ?? '';
  const prev = history.find((h) => h.day === day && (h.area ?? '') === areaKey);
  if (prev) {
    const s = ds.streets.find((x) => x.id === prev.id);
    if (s && (!area || area.hasStreet(s))) return s;
  }
  let all = candidatePool(ds, area);
  // sehr kleine Gebiete: auch kürzere Straßen zulassen (immer innerhalb des Gebiets)
  if (all.length < 10 && area) all = ds.streets.filter((s) => area.hasStreet(s) && s.e.some((i) => ds.edges[i].flags & FLAG_CAR)).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (!all.length) return null;
  const recent = new Set(history.filter((h) => h.day !== day).slice(-365).map((h) => h.id));
  const fresh = all.filter((s) => !recent.has(s.id));
  const pool = fresh.length ? fresh : all;
  const withInfo = pool.filter((s) => hasNameInfo(info, s));
  const h = hash(`${day}|${areaKey}`);
  const src = withInfo.length && h % 3 === 0 ? withInfo : pool;
  return src[hash(`${day}#${areaKey}`) % src.length];
}

/** Gespeicherte Wahl laden bzw. für heute (und dieses Gebiet) festlegen */
export async function streetOfToday(ds: Dataset, info: StreetInfoFile | null, area?: AreaFilter | null, now = new Date()): Promise<Street | null> {
  const day = localDay(now);
  const hist = await kvGet<DayPick[]>('streetOfDay', []);
  const s = pickStreetOfDay(ds, info, day, hist, area);
  const areaKey = area?.key ?? '';
  if (s && !hist.some((h) => h.day === day && (h.area ?? '') === areaKey && h.id === s.id)) await kvSet('streetOfDay', [...hist.filter((h) => !(h.day === day && (h.area ?? '') === areaKey)), { day, id: s.id, area: areaKey }].slice(-400));
  return s;
}

export interface StreetFacts {
  district: string;
  length: string;
  course: string | null;
  city: string | null;
  crossings: string[];
  kind: string | null;
  dup: string | null;
  namedAfter: { label: string; desc?: string; years?: string } | null;
  etymologyText: string | null;
  oldNames: string[];
}

const KIND: Record<number, string> = { 1: 'Hauptverkehrsstraße', 2: 'wichtige Verbindungsstraße', 3: 'Verbindungsstraße' };

/** Fakten zu einer Straße – ausschließlich aus Geodaten und belegten Namensangaben */
export function streetFacts(ds: Dataset, s: Street, info: StreetInfoFile | null): StreetFacts {
  const d = s.d.length ? (s.d.length === 1 || s.d[0].s >= 0.8 ? `im Stadtbezirk ${s.d[0].n}` : `in den Stadtbezirken ${s.d.slice(0, 3).map((x) => x.n).join(', ')}`) : 'in Bielefeld';
  const km = s.len >= 1000 ? `${(s.len / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(s.len / 10) * 10} m`;
  const cross = new Map<number, Street>();
  for (const it of ds.intersectionsByStreet.get(s.idx) ?? []) for (const o of it.s) if (o !== s.idx && ds.streets[o].name !== s.name) cross.set(o, ds.streets[o]);
  const crossings = [...cross.values()].sort((a, b) => a.rank - b.rank || b.len - a.len).slice(0, 3).map((x) => x.name);
  const x = info?.streets[s.id];
  const ent = x?.q ? info?.entities[x.q] : undefined;
  const years = ent?.h && (ent.b || ent.x) ? `${ent.b ?? '?'}–${ent.x ?? ''}`.replace(/–$/, '') : undefined;
  return {
    district: d,
    length: km,
    course: s.str >= 0.6 ? `verläuft etwa ${axisName(s.ax)}` : s.str < 0.35 ? 'verläuft stark gewunden' : null,
    city: cityRelation(s.c),
    crossings,
    kind: KIND[s.rank] ?? null,
    dup: s.dup ? `Den Namen gibt es ${s.dup}× in Bielefeld.` : null,
    namedAfter: ent ? { label: ent.l, desc: ent.d, years } : null,
    etymologyText: x?.et ?? null,
    oldNames: x?.old ?? [],
  };
}
