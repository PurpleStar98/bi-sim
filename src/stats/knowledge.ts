/**
 * Kenntnismodell je Straße und Kompetenz – vollständig aus den gespeicherten Antworten berechnet
 * (keine zusätzliche Speicherung, bestehende Daten bleiben unverändert).
 *
 * Bewertung (transparent):
 *  1. Jede Antwort, die eine Straße betrifft, ist ein Beleg mit Ergebnis 0..1.
 *  2. Schätzwert = gewichteter Mittelwert mit Vorsichts-Annahme ("Prior"):
 *       (Σ w·Ergebnis + 0,35·1,5) / (Σ w + 1,5)   mit w = 0,5^(Alter in Tagen / 60)
 *     Ein einzelner Treffer ergibt damit höchstens ≈ 0,64 ("mittel"), nie "gefestigt".
 *  3. Stufen: rot < 0,45 ≤ orange < 0,6 ≤ gelb < 0,8 ≤ grün.
 *  4. Grün nur, wenn zusätzlich: mind. 3 Belege, richtige Antworten an mind. 2 verschiedenen Tagen,
 *     letzte Antwort richtig, Ergebnisse stabil und letzte Übung < 90 Tage her. Sonst höchstens gelb.
 *  5. Gesamtkenntnis: gewichteter Mittelwert der Kompetenzen; grün nur mit Belegen aus mind. 2 Kompetenzen
 *     (ein gutes Straßenquiz allein ist keine umfassende Ortskenntnis).
 *  Ohne Belege: grau ("untrainiert") – fehlende Daten gelten nie als schlechte Kenntnis.
 *  6. Tipps: Antworten mit Tipp zählen mit ihrem (reduzierten) Ergebnis, aber nicht als „richtig an einem Tag“;
 *     war die letzte Antwort nur mit Tipp richtig, höchstens gelb („gefestigt“ heißt selbstständig gelöst).
 */
import type { Dataset } from '../data/dataset';
import { isDue, type LearnItem } from '../learning/srs';
import { shortestPath } from '../routing/graph';
import type { Attempt } from '../storage/db';
import { dayKey } from './stats';

export type Dimension = 'erkennung' | 'kreuzung' | 'raum' | 'route' | 'simulation';
export type Mode = 'gesamt' | Dimension;
export type Level = 'none' | 'rot' | 'orange' | 'gelb' | 'gruen';
export type Quality = 'keine' | 'gering' | 'ausreichend' | 'gut';

export const DIMENSIONS: Dimension[] = ['erkennung', 'kreuzung', 'raum', 'route', 'simulation'];
export const MODE_LABEL: Record<Mode, string> = {
  gesamt: 'Gesamtkenntnis',
  erkennung: 'Straßenerkennung',
  kreuzung: 'Kreuzungskenntnis',
  raum: 'Räumliche Orientierung',
  route: 'Routenkenntnis',
  simulation: 'Simulation',
};
export const LEVEL_LABEL: Record<Level, string> = { none: 'Untrainiert', rot: 'Schwach', orange: 'Unsicher', gelb: 'Mittel', gruen: 'Gefestigt' };
export const LEVEL_COLOR: Record<Level, string> = { none: '#9aa0a6', rot: '#e03131', orange: '#f76707', gelb: '#f2c200', gruen: '#2f9e44' };
const DIM_WEIGHT: Record<Dimension, number> = { erkennung: 1, kreuzung: 1, raum: 1, route: 0.7, simulation: 0.7 };

export const PRIOR = 0.35;
export const PRIOR_WEIGHT = 1.5;
const HALF_LIFE_DAYS = 60;
const DAY = 86400000;

export interface Evidence {
  n: number;
  wsum: number;
  wscore: number;
  days: Set<string>; // Tage mit richtiger Antwort (≥ 0,7)
  last: number;
  scores: number[]; // chronologisch
  modules: Set<string>;
  errors: Record<string, number>;
  /** Antworten, die nur mit Tipp gelöst wurden */
  tipped: number;
  lastTipped: boolean;
}

export interface Estimate {
  value: number | null;
  level: Level;
  quality: Quality;
  n: number;
  accuracy: number | null; // ungewichteter Mittelwert
  last: number | null;
  notes: string[];
}

export function dimensionOf(a: Pick<Attempt, 'kind' | 'module'>): Dimension {
  switch (a.kind) {
    case 'street':
      return 'erkennung';
    case 'intersection':
      return 'kreuzung';
    case 'relation':
      return 'raum';
    case 'route':
      return 'route';
    default:
      return 'simulation';
  }
}

/** Welche Straßen betrifft eine Antwort? (neue Antworten speichern das in detail.streets) */
export class StreetResolver {
  private byId = new Map<string, number>();
  private routeCache = new Map<string, number[]>();
  constructor(private ds: Dataset) {
    ds.streets.forEach((s) => this.byId.set(s.id, s.idx));
  }
  idx(id: string) {
    return this.byId.get(id);
  }
  forItem(itemId: string, detail?: Record<string, unknown>): number[] {
    const fromDetail = detail?.streets;
    if (Array.isArray(fromDetail)) return fromDetail.map((x) => this.byId.get(String(x))).filter((x): x is number => x !== undefined);
    const [kind, ...rest] = itemId.split(':');
    const ds = this.ds;
    if (kind === 'street' || kind === 'location') {
      const i = this.byId.get(rest.join(':'));
      return i === undefined ? [] : [i];
    }
    if (kind === 'intersection') {
      const it = ds.intersections.find((x) => x.id === rest[0]);
      return it ? it.s : [];
    }
    if (kind === 'relation') {
      const sid = rest.slice(1).join(':').replace(/:(nördlich|südlich|östlich|westlich)$/, '');
      const i = this.byId.get(sid);
      return i === undefined ? [] : [i];
    }
    if (kind === 'route') {
      const key = rest.join(':');
      if (this.routeCache.has(key)) return this.routeCache.get(key)!;
      const [a, b] = key.split('-').map(Number);
      let streets: number[] = [];
      if (ds.nodes[a] && ds.nodes[b]) {
        const p = shortestPath(ds, a, b, 'car-time');
        const len = new Map<number, number>();
        for (const st of p?.steps ?? []) {
          const e = ds.edges[st.edge];
          if (e.street >= 0) len.set(e.street, (len.get(e.street) ?? 0) + e.len);
        }
        streets = [...len.entries()].filter(([, l]) => l >= 150).map(([s]) => s);
      }
      this.routeCache.set(key, streets);
      return streets;
    }
    return [];
  }
}

function emptyEvidence(): Evidence {
  return { n: 0, wsum: 0, wscore: 0, days: new Set(), last: 0, scores: [], modules: new Set(), errors: {}, tipped: 0, lastTipped: false };
}

export function addEvidence(e: Evidence, a: Attempt, now: number) {
  const age = Math.max(0, (now - a.ts) / DAY);
  const w = Math.pow(0.5, age / HALF_LIFE_DAYS);
  e.n++;
  e.wsum += w;
  e.wscore += w * a.score;
  const tipped = typeof (a.detail as { tipCost?: number } | undefined)?.tipCost === 'number' && (a.detail as { tipCost: number }).tipCost > 0;
  // Nur selbstständig gelöste Antworten zählen als „richtig an diesem Tag“
  if (a.score >= 0.7 && !tipped) e.days.add(dayKey(a.ts));
  if (tipped) e.tipped++;
  if (a.ts >= e.last) {
    e.last = a.ts;
    e.lastTipped = tipped;
  }
  e.scores.push(a.score);
  e.modules.add(a.module);
  const d = a.detail as { error?: string; fast?: boolean; slow?: boolean } | undefined;
  if (d?.error && a.score < 0.5) e.errors[d.error] = (e.errors[d.error] ?? 0) + 1;
  if (d?.fast && a.score < 0.5) e.errors['schnell-falsch'] = (e.errors['schnell-falsch'] ?? 0) + 1;
  if (d?.slow) e.errors['zu-langsam'] = (e.errors['zu-langsam'] ?? 0) + 1;
}

export function levelOf(value: number): Exclude<Level, 'none'> {
  return value < 0.45 ? 'rot' : value < 0.6 ? 'orange' : value < 0.8 ? 'gelb' : 'gruen';
}
const ORDER: Level[] = ['none', 'rot', 'orange', 'gelb', 'gruen'];
const capLevel = (l: Level, cap: Level) => (ORDER.indexOf(l) > ORDER.indexOf(cap) ? cap : l);

export function qualityOf(n: number, days: number): Quality {
  if (n === 0) return 'keine';
  if (n < 3) return 'gering';
  if (n >= 6 && days >= 2) return 'gut';
  return 'ausreichend';
}

export function estimate(e: Evidence | undefined, now = Date.now()): Estimate {
  if (!e || e.n === 0) return { value: null, level: 'none', quality: 'keine', n: 0, accuracy: null, last: null, notes: [] };
  const value = (e.wscore + PRIOR * PRIOR_WEIGHT) / (e.wsum + PRIOR_WEIGHT);
  let level: Level = levelOf(value);
  const notes: string[] = [];
  const lastScore = e.scores[e.scores.length - 1];
  const recent = e.scores.slice(-3);
  const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
  const sd = Math.sqrt(recent.reduce((a, b) => a + (b - mean) ** 2, 0) / recent.length);
  if (e.n < 3) {
    level = capLevel(level, 'gelb');
    notes.push('wenige Daten – vorsichtige Einstufung');
  }
  if (e.days.size < 2 && level === 'gruen') {
    level = 'gelb';
    notes.push('noch nicht an einem zweiten Tag bestätigt');
  }
  if (recent.length >= 3 && sd > 0.35) {
    level = capLevel(level, 'gelb');
    notes.push('schwankende Ergebnisse');
  }
  if (lastScore < 0.5) {
    level = capLevel(level, 'orange');
    notes.push('letzte Antwort falsch');
  }
  if (e.lastTipped) {
    level = capLevel(level, 'gelb');
    notes.push('zuletzt nur mit Tipp gelöst');
  }
  if (now - e.last > 90 * DAY) {
    level = capLevel(level, 'gelb');
    notes.push('länger als 90 Tage nicht geübt');
  }
  return { value, level, quality: qualityOf(e.n, e.days.size), n: e.n, accuracy: e.scores.reduce((a, b) => a + b, 0) / e.n, last: e.last, notes };
}

export interface StreetKnowledge {
  street: number;
  dims: Partial<Record<Dimension, Evidence>>;
  due: number; // fällige Lernobjekte, die diese Straße betreffen
}

export interface KnowledgeModel {
  streets: Map<number, StreetKnowledge>;
  computedAt: number;
}

export function buildKnowledge(ds: Dataset, attempts: Attempt[], items: LearnItem[], now = Date.now()): KnowledgeModel {
  const res = new StreetResolver(ds);
  const streets = new Map<number, StreetKnowledge>();
  const get = (s: number) => {
    let k = streets.get(s);
    if (!k) {
      k = { street: s, dims: {}, due: 0 };
      streets.set(s, k);
    }
    return k;
  };
  const sorted = attempts.slice().sort((a, b) => a.ts - b.ts);
  for (const a of sorted) {
    const dim = dimensionOf(a);
    for (const s of res.forItem(a.itemId, a.detail)) {
      const k = get(s);
      addEvidence((k.dims[dim] ??= emptyEvidence()), a, now);
    }
  }
  for (const it of items) if (isDue(it, now)) for (const s of res.forItem(it.id)) get(s).due++;
  return { streets, computedAt: now };
}

export function streetEstimate(k: StreetKnowledge | undefined, mode: Mode, now = Date.now()): Estimate {
  if (!k) return estimate(undefined);
  if (mode !== 'gesamt') return estimate(k.dims[mode], now);
  const parts = DIMENSIONS.map((d) => ({ d, e: k.dims[d] })).filter((x) => x.e && x.e.n > 0);
  if (!parts.length) return estimate(undefined);
  const ests = parts.map((p) => ({ ...p, est: estimate(p.e, now) }));
  let num = 0;
  let den = 0;
  for (const p of ests) {
    const w = DIM_WEIGHT[p.d] * Math.min(1, p.e!.n / 3);
    num += w * p.est.value!;
    den += w;
  }
  const value = num / den;
  let level: Level = levelOf(value);
  const notes: string[] = [];
  // Obergrenze: schwächste Teilkompetenz begrenzt die Gesamtstufe (höchstens eine Stufe darüber)
  const worst = Math.min(...ests.map((p) => ORDER.indexOf(p.est.level)));
  level = capLevel(level, ORDER[Math.min(4, worst + 1)]);
  if (ests.length < 2) {
    level = capLevel(level, 'gelb');
    notes.push('nur eine Kompetenz trainiert – für „gefestigt“ sind mind. zwei nötig');
  }
  if (ests.every((p) => p.est.level !== 'gruen') && level === 'gruen') level = 'gelb';
  const n = ests.reduce((a, p) => a + p.e!.n, 0);
  const days = new Set(ests.flatMap((p) => [...p.e!.days])).size;
  const acc = ests.reduce((a, p) => a + p.e!.scores.reduce((x, y) => x + y, 0), 0) / n;
  for (const p of ests) for (const nt of p.est.notes) if (!notes.includes(nt)) notes.push(nt);
  return { value, level, quality: qualityOf(n, days), n, accuracy: acc, last: Math.max(...ests.map((p) => p.e!.last)), notes };
}

/** Häufigste Fehlerart je Straße (über alle Kompetenzen) */
export function topErrors(k: StreetKnowledge | undefined): [string, number][] {
  if (!k) return [];
  const t: Record<string, number> = {};
  for (const e of Object.values(k.dims)) for (const [x, v] of Object.entries(e!.errors)) t[x] = (t[x] ?? 0) + v;
  return Object.entries(t).sort((a, b) => b[1] - a[1]);
}

export interface Competence {
  key: Dimension | 'erinnerung';
  label: string;
  value: number | null; // null = zu wenig Daten
  streets: number; // Straßen mit Daten
  attempts: number;
  gefestigt: number; // Straßen auf Stufe grün
  sufficient: boolean;
  explain: string;
}

const COMP_LABEL: Record<Dimension | 'erinnerung', string> = {
  erkennung: 'Straßenerkennung',
  kreuzung: 'Kreuzungserkennung',
  raum: 'Räumliche Einordnung',
  route: 'Routenkenntnis',
  simulation: 'Orientierung in Simulationen',
  erinnerung: 'Langfristige Erinnerung',
};
const COMP_EXPLAIN: Record<Dimension | 'erinnerung', string> = {
  erkennung: 'Straßen auf der unbeschrifteten Karte finden (Straßenquiz).',
  kreuzung: 'Kreuzungen benennen, finden und ihre Straßen kennen.',
  raum: 'Nähe, Abfolge, Lage zueinander, Verbindungen, Bezirke.',
  route: 'Sinnvolle, fahrbare Routen planen – gezeichnet, im Kopf, Bezirk zu Bezirk.',
  simulation: 'Position, Richtung und Strecke ohne Navigation einordnen.',
  erinnerung: 'Anteil richtiger Antworten, wenn die letzte Übung desselben Lernobjekts mind. 7 Tage zurücklag.',
};

/** Kompetenzprofil: je Kompetenz eigener Wert, nur bei ausreichender Datenbasis */
export function competenceProfile(model: KnowledgeModel, attempts: Attempt[], now = Date.now()): Competence[] {
  const out: Competence[] = DIMENSIONS.map((d) => {
    let num = 0;
    let den = 0;
    let streets = 0;
    let n = 0;
    let green = 0;
    for (const k of model.streets.values()) {
      const e = k.dims[d];
      if (!e || !e.n) continue;
      const est = estimate(e, now);
      const w = Math.min(1, e.n / 3);
      num += w * (est.value ?? 0);
      den += w;
      streets++;
      n += e.n;
      if (est.level === 'gruen') green++;
    }
    const sufficient = n >= 10 && streets >= 5;
    return { key: d, label: COMP_LABEL[d], value: sufficient && den ? num / den : null, streets, attempts: n, gefestigt: green, sufficient, explain: COMP_EXPLAIN[d] };
  });
  // Langfristige Erinnerung: Wiederholungen nach ≥ 7 Tagen Pause
  const lastByItem = new Map<string, number>();
  let rev = 0;
  let ok = 0;
  for (const a of attempts.slice().sort((x, y) => x.ts - y.ts)) {
    const last = lastByItem.get(a.itemId);
    if (last !== undefined && a.ts - last >= 7 * DAY) {
      rev++;
      if (a.score >= 0.7) ok++;
    }
    lastByItem.set(a.itemId, a.ts);
  }
  out.push({ key: 'erinnerung', label: COMP_LABEL.erinnerung, value: rev >= 5 ? ok / rev : null, streets: 0, attempts: rev, gefestigt: 0, sufficient: rev >= 5, explain: COMP_EXPLAIN.erinnerung });
  return out;
}
