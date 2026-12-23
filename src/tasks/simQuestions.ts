/**
 * Fragen und Antwortoptionen der Orientierungssimulation – auf das gewählte Trainingsgebiet beschränkt.
 * Eine Frage, deren richtige Antwort außerhalb des Gebiets läge (z. B. Querstraße jenseits der Gebietsgrenze),
 * wird nicht gestellt; Ablenkoptionen stammen ausschließlich aus dem Gebiet.
 */
import type { AreaFilter } from '../data/areas';
import type { Dataset, Street } from '../data/dataset';
import { inArea } from '../data/scope';
import { haversine, type LngLat } from '../geo/geo';
import { shuffle } from '../learning/quiz';
import { canTraverse } from '../routing/graph';
import { branchesAt } from './junctions';
import { crossingsAhead, nextCrossing, type AheadCrossing, type SimStart } from './routeTasks';

/** Namen von Straßen in der Nähe (im Gebiet, eindeutige Namen); reicht der Umkreis nicht, wird er schrittweise erweitert */
export function nearbyNames(ds: Dataset, center: LngLat, exclude: string[], area: AreaFilter | null | undefined, n = 3, rng: () => number = Math.random): string[] {
  const ex = new Set(exclude);
  for (const r of [1500, 3000, 6000, Infinity]) {
    const names = [...new Set(ds.streets.filter((x) => !ex.has(x.name) && !x.dup && inArea(area, x) && x.len > 60 && (r === Infinity || haversine(x.c, center) < r)).map((x) => x.name))];
    if (names.length >= n || r === Infinity) return shuffle(names, rng).slice(0, n);
  }
  return [];
}

/** Nächste Querstraße in Fahrtrichtung – nur, wenn alle beteiligten Straßen im Gebiet liegen */
export function crossingInArea(ds: Dataset, start: SimStart, area: AreaFilter | null | undefined) {
  const nc = nextCrossing(ds, start);
  if (!nc) return null;
  if (!nc.streets.every((i) => inArea(area, ds.streets[i]))) return null;
  return nc;
}

export interface LookaheadItem {
  key: 'naechste' | 'abbiegen' | 'danach';
  crossing: AheadCrossing;
  /** richtige Namen (bei „naechste“/„danach“ alle dort neu erreichten Straßen) */
  names: string[];
  /** Straße für Tipps, Namensvergleich und Auflösung */
  street: number;
  side?: 'links' | 'rechts';
}

/**
 * Aufgaben der Kreuzungsvorausschau: höchstens zwei – und zwar zu ZWEI VERSCHIEDENEN Kreuzungen mit verschiedenen Straßen.
 *
 * Früher bezogen sich beide Fragen („Welche Straße kreuzt als Nächstes?“ und „Du biegst an dieser Kreuzung ab …“)
 * auf dieselbe Kreuzung. Die Antwort der zweiten war damit immer schon die der ersten – dieselbe Aufgabe erschien
 * doppelt. Jetzt gehört zu jeder Kreuzung genau eine Frage, und jede gesuchte Straße kommt nur einmal vor.
 */
export function lookaheadItems(ds: Dataset, start: SimStart, area: AreaFilter | null | undefined): LookaheadItem[] {
  const out: LookaheadItem[] = [];
  const nameOf = (i: number) => ds.streets[i].name;
  for (const c of crossingsAhead(ds, start, 2)) {
    // endet am Gebietsrand: dahinter wird nicht gefragt (die Reihenfolge wäre sonst lückenhaft)
    if (!c.streets.every((i) => inArea(area, ds.streets[i]))) break;
    const names = [...new Set(c.streets.map(nameOf))];
    if (!out.length) {
      out.push({ key: 'naechste', crossing: c, names, street: c.streets[0] });
      continue;
    }
    // zweite Kreuzung: Abbiegen, wenn die Richtung eindeutig und erlaubt ist – sonst „Welche Straße kommt danach?“
    const branches = branchesAt(ds, c.node, c.via, null).filter((b) => {
      const e = ds.edges[b.edge];
      return e.street >= 0 && Math.abs(b.angle) > 35 && Math.abs(b.angle) < 145 && canTraverse(e, e.from === c.node, 'car-dist') && ds.turnAllowed(c.via.edge, c.node, b.edge);
    });
    const turn = (['rechts', 'links'] as const).map((side) => ({ side, b: branches.filter((b) => b.side === side) })).find((x) => new Set(x.b.map((b) => b.name)).size === 1 && names.includes(x.b[0].name));
    if (turn) out.push({ key: 'abbiegen', crossing: c, names: [turn.b[0].name], street: ds.edges[turn.b[0].edge].street, side: turn.side });
    else out.push({ key: 'danach', crossing: c, names, street: c.streets[0] });
  }
  return out;
}

/** Aufgabenlisten ohne Wiederholung: je Schlüssel und je gesuchter Lösung nur die erste Aufgabe */
export function uniqueQuestions<T extends { key: string; correct?: string[]; kind: string }>(qs: T[]): T[] {
  const seen = new Set<string>();
  return qs.filter((q) => {
    const ids = [`k:${q.key}`, ...(q.kind === 'street' ? (q.correct ?? []).map((c) => `a:${c}`) : [])];
    if (ids.some((i) => seen.has(i))) return false;
    ids.forEach((i) => seen.add(i));
    return true;
  });
}

/**
 * Frage „nächste Hauptstraße“: nur, wenn eindeutig (deutlich näher als die zweitnächste) und wenn diese
 * tatsächlich nächste Hauptstraße im Gebiet liegt. Ablenkoptionen: Hauptstraßen des Gebiets.
 */
export function mainRoadQuestion(ds: Dataset, start: SimStart, area: AreaFilter | null | undefined, rng: () => number = Math.random): { truth: Street; options: string[] } | null {
  const s = start.street;
  const major = ds.streets.filter((x) => x.rank <= 2 && x.name !== s.name && !x.dup);
  const byDist = major.map((x) => ({ x, d: ds.distanceToStreet(start.point, x).dist })).sort((a, b) => a.d - b.d);
  if (byDist.length < 4 || byDist[1].d - byDist[0].d <= 300) return null;
  const truth = byDist[0].x;
  if (!inArea(area, truth)) return null;
  const opts = [truth.name];
  for (const y of shuffle(byDist.slice(3).filter((y) => inArea(area, y.x)), rng)) if (!opts.includes(y.x.name) && opts.length < 4) opts.push(y.x.name);
  return opts.length >= 4 ? { truth, options: shuffle(opts, rng) } : null;
}
