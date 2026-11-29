/** Straßenquiz: Fragenauswahl und geografische Bewertung. */
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { FLAG_CAR } from '../data/dataset';
import type { LngLat } from '../geo/geo';
import { isDue, weakness, type LearnItem } from './srs';
import { streetItemId } from './service';

export type SelectionMode = 'smart' | 'due' | 'weak' | 'new' | 'random';
export type Difficulty = 1 | 2 | 3;

export interface SelectionOptions {
  area?: AreaFilter | null;
  difficulty: Difficulty;
  count: number;
  mode: SelectionMode;
  exclude?: Set<number>;
  now?: number;
  rng?: () => number;
}

export function shuffle<T>(a: T[], rng: () => number = Math.random): T[] {
  const arr = a.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function candidateStreets(ds: Dataset, area: AreaFilter | null | undefined, difficulty: Difficulty): Street[] {
  return ds.streets.filter((s) => {
    if (area && !area.hasStreet(s)) return false;
    if (ds.streetDifficulty(s) > difficulty) return false;
    // nur Straßen, die zumindest teilweise für Kfz befahrbar oder Fußgängerzonen mit Namen sind
    return s.e.some((i) => ds.edges[i].flags & FLAG_CAR) || s.len > 80;
  });
}

/**
 * Auswahl der Fragen. "smart": erst fällige Wiederholungen, dann Schwächen, dann neue Straßen
 * (wichtige/lange Straßen zuerst), Rest zufällig.
 */
export function selectStreets(ds: Dataset, items: Map<string, LearnItem>, o: SelectionOptions): Street[] {
  const rng = o.rng ?? Math.random;
  const now = o.now ?? Date.now();
  const pool = candidateStreets(ds, o.area, o.difficulty).filter((s) => !o.exclude?.has(s.idx));
  const it = (s: Street) => items.get(streetItemId(s.id));
  const due = pool.filter((s) => { const i = it(s); return i && isDue(i, now); }).sort((a, b) => it(a)!.due - it(b)!.due);
  const weak = pool.filter((s) => { const i = it(s); return i && !isDue(i, now) && weakness(i) > 0.4; }).sort((a, b) => weakness(it(b)!) - weakness(it(a)!));
  const fresh = pool.filter((s) => !it(s)).sort((a, b) => a.rank - b.rank || b.len - a.len);
  let ordered: Street[];
  switch (o.mode) {
    case 'due': ordered = due; break;
    case 'weak': ordered = [...weak, ...due.filter((s) => weakness(it(s)!) > 0.3)]; break;
    case 'new': ordered = shuffle(fresh.slice(0, Math.max(o.count * 4, 40)), rng); break;
    case 'random': ordered = shuffle(pool, rng); break;
    default: {
      const nNew = Math.max(1, Math.round(o.count * 0.4));
      const freshPick = shuffle(fresh.slice(0, Math.max(nNew * 5, 30)), rng).slice(0, nNew);
      ordered = [...due, ...weak.slice(0, Math.ceil(o.count * 0.3)), ...freshPick, ...shuffle(pool, rng)];
    }
  }
  const seen = new Set<number>();
  const out: Street[] = [];
  for (const s of ordered) {
    if (seen.has(s.idx)) continue;
    seen.add(s.idx);
    out.push(s);
    if (out.length >= o.count) break;
  }
  return o.mode === 'smart' ? shuffle(out, rng) : out;
}

export interface StreetAnswer {
  dist: number;
  nearest: LngLat;
  score: number;
  grade: 'treffer' | 'sehr-nah' | 'nah' | 'gegend' | 'daneben';
  gradeLabel: string;
  sameName?: Street; // gleichnamige Straße an anderem Ort getroffen
  tappedStreet?: string; // welche Straße wurde tatsächlich angetippt
  tappedDistrict?: string | null;
  targetDistrict?: string | null;
  errorType?: string;
}

/** Toleranz für "Treffer" hängt vom Zoom ab (Fingerbreite ~ 12 px). */
export function hitTolerance(metersPerPixel: number) {
  return Math.max(25, Math.min(80, metersPerPixel * 12));
}

export function scoreFromDistance(d: number, tol = 40): number {
  if (d <= tol) return 1;
  // weicher Abfall: 300 m ≈ 0,5; 800 m ≈ 0,15; 1,5 km ≈ 0,03
  return Math.max(0, Math.exp(-(d - tol) / 380));
}

export function gradeOf(d: number, tol = 40): StreetAnswer['grade'] {
  if (d <= tol) return 'treffer';
  if (d <= 150) return 'sehr-nah';
  if (d <= 400) return 'nah';
  if (d <= 1000) return 'gegend';
  return 'daneben';
}

export const GRADE_LABEL: Record<StreetAnswer['grade'], string> = {
  treffer: 'Treffer!',
  'sehr-nah': 'Sehr nah dran',
  nah: 'Nah dran',
  gegend: 'Richtige Gegend',
  daneben: 'Daneben',
};

export function scoreStreetAnswer(ds: Dataset, target: Street, tap: LngLat, tol = 40): StreetAnswer {
  // Bewertung an der tatsächlichen Geometrie aller Abschnitte, nicht an einem Mittelpunkt
  const { dist, point } = ds.distanceToStreet(tap, target);
  let score = scoreFromDistance(dist, tol);
  let grade = gradeOf(dist, tol);
  const nearby = ds.edgesNear(tap, Math.max(tol, 30));
  const tappedEdge = nearby.find((n) => n.edge.street >= 0) ?? nearby[0];
  const tappedStreet = tappedEdge ? ds.edgeName(tappedEdge.edge) || undefined : undefined;
  const tappedDistrict = ds.districtOf(tap);
  const targetDistrict = ds.primaryDistrict(target);
  let sameName: Street | undefined;
  let errorType: string | undefined;
  if (grade !== 'treffer') {
    const same = (ds.byStreetName.get(target.name) ?? []).filter((s) => s.idx !== target.idx);
    for (const s of same) if (ds.distanceToStreet(tap, s).dist <= tol) sameName = s;
    if (sameName) {
      score = Math.max(score, 0.5);
      errorType = 'namensvetter';
    } else if (tappedDistrict && targetDistrict && tappedDistrict !== targetDistrict && !target.d.some((d) => d.n === tappedDistrict)) {
      errorType = 'falscher-bezirk';
    } else if (grade === 'sehr-nah' || grade === 'nah') {
      errorType = 'nachbarstrasse';
    } else {
      errorType = 'falsche-gegend';
    }
  }
  return { dist, nearest: point, score, grade, gradeLabel: GRADE_LABEL[grade], sameName, tappedStreet, tappedDistrict, targetDistrict, errorType };
}

export const ERROR_LABEL: Record<string, string> = {
  namensvetter: 'Mit gleichnamiger Straße verwechselt',
  'falscher-bezirk': 'Im falschen Stadtbezirk gesucht',
  nachbarstrasse: 'Knapp daneben (Nachbarstraße)',
  'falsche-gegend': 'Falsche Gegend',
  'falsche-wahl': 'Falsche Auswahl',
  umweg: 'Route nicht sinnvoll geplant (Umweg)',
  'nicht-erreicht': 'Ziel nicht erreicht',
  falsch: 'Falsche Antwort',
  zeit: 'Zeit abgelaufen',
  ausgelassen: 'Übersprungen / nicht beantwortet',
  unbekannt: 'Straße unbekannt („nie gehört“)',
  abruf: 'Name nicht abrufbar („komme nicht drauf“)',
  'nicht-erkannt': 'Straße nicht erkannt',
  'falsch-eingeordnet': 'Straße erkannt, aber falsch eingeordnet',
  'kreuzung-nicht-erkannt': 'Kreuzung nicht erkannt',
  'richtung-falsch': 'Fahrtrichtung/Himmelsrichtung falsch',
  zusammenhang: 'Räumlicher Zusammenhang nicht verstanden',
  'position-falsch': 'Position falsch eingeordnet',
  'route-unfahrbar': 'Route nicht fahrbar (Einbahn/Abbiegeverbot/Wenden)',
  'zu-langsam': 'Richtig, aber langsam',
  'schnell-falsch': 'Schnell, aber falsch (geraten?)',
};
