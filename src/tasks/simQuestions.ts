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
import { nextCrossing, type SimStart } from './routeTasks';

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
