/**
 * Frei eingegebene Straßennamen einer Straße im Datenbestand zuordnen – nur, wenn das eindeutig ist –
 * und die Lage zweier Straßen zueinander an der echten Geometrie bestimmen (kein Mittelpunkt-Abstand).
 */
import type { Dataset, Street } from '../data/dataset';
import { bearing, nearestOnLine, type LngLat } from '../geo/geo';
import { compassName8 } from '../geo/heading';
import { levenshtein, normalizeName } from './names';

export type NameResolution =
  | { status: 'unique'; name: string; streets: Street[] } // alle gleichnamigen Straßen (verschiedene Orte)
  | { status: 'ambiguous'; candidates: string[] }
  | { status: 'none' };

/** Eingabe → Straßenname: exakt (normalisiert) oder genau ein Name mit kleinem Tippfehler; sonst keine Zuordnung */
export function resolveStreetName(ds: Dataset, input: string): NameResolution {
  const q = normalizeName(input);
  if (q.length < 3) return { status: 'none' };
  const names = [...ds.byStreetName.keys()];
  const exact = names.filter((n) => normalizeName(n) === q);
  if (exact.length === 1) return { status: 'unique', name: exact[0], streets: ds.byStreetName.get(exact[0])! };
  if (exact.length > 1) return { status: 'ambiguous', candidates: exact };
  // Tippfehler: höchstens 1 Fehler je 10 Zeichen; mehrere passende Namen = mehrdeutig
  const fuzzy = names.filter((n) => {
    const b = normalizeName(n);
    return Math.abs(b.length - q.length) <= 2 && levenshtein(q, b) <= Math.max(1, Math.floor(b.length / 10));
  });
  if (fuzzy.length === 1) return { status: 'unique', name: fuzzy[0], streets: ds.byStreetName.get(fuzzy[0])! };
  if (fuzzy.length > 1) return { status: 'ambiguous', candidates: fuzzy.slice(0, 5) };
  return { status: 'none' };
}

/** Kürzester Abstand zwischen zwei Straßengeometrien (0, wenn sie sich an einer Kreuzung treffen) */
export function streetGap(ds: Dataset, a: Street, b: Street): { dist: number; pa: LngLat; pb: LngLat; meet: boolean } {
  const meet = (ds.intersectionsByStreet.get(a.idx) ?? []).find((it) => it.s.includes(b.idx));
  if (meet) return { dist: 0, pa: ds.nodes[meet.n], pb: ds.nodes[meet.n], meet: true };
  let best = { dist: Infinity, pa: a.c as LngLat, pb: b.c as LngLat };
  const scan = (from: Street, to: Street, swap: boolean) => {
    for (const ei of from.e)
      for (const p of ds.edges[ei].coords)
        for (const ej of to.e) {
          const n = nearestOnLine(p, ds.edges[ej].coords);
          if (n.dist < best.dist) best = swap ? { dist: n.dist, pa: n.point, pb: p } : { dist: n.dist, pa: p, pb: n.point };
        }
  };
  scan(a, b, false);
  scan(b, a, true);
  return { ...best, meet: false };
}

export interface NameComparison {
  input: string;
  correct: Street;
  resolution: NameResolution;
  /** angezeigte Instanz der eingegebenen Straße (bei gleichnamigen Straßen die nächstgelegene) */
  shown?: Street;
  others?: Street[];
  gap?: { dist: number; pa: LngLat; pb: LngLat; meet: boolean };
  /** Lage der eingegebenen Straße von der gesuchten aus (Mitte zu Mitte) */
  direction?: string;
  sameStreet: boolean;
}

/** Vergleich einer (falschen) Eingabe mit der gesuchten Straße */
export function compareNames(ds: Dataset, input: string, correct: Street): NameComparison {
  const resolution = resolveStreetName(ds, input);
  if (resolution.status !== 'unique') return { input, correct, resolution, sameStreet: false };
  if (resolution.name === correct.name) return { input, correct, resolution, sameStreet: true };
  const withGap = resolution.streets.map((s) => ({ s, g: streetGap(ds, correct, s) })).sort((x, y) => x.g.dist - y.g.dist);
  const { s: shown, g: gap } = withGap[0];
  return {
    input, correct, resolution, shown, gap,
    others: withGap.slice(1).map((x) => x.s),
    direction: compassName8(bearing(correct.c, shown.c)),
    sameStreet: false,
  };
}

const ADJ: Record<string, string> = { Norden: 'nördlich', Nordosten: 'nordöstlich', Osten: 'östlich', Südosten: 'südöstlich', Süden: 'südlich', Südwesten: 'südwestlich', Westen: 'westlich', Nordwesten: 'nordwestlich' };

/** Kurze, ehrliche Textrückmeldung */
export function comparisonText(ds: Dataset, c: NameComparison, fmt: (m: number) => string): string {
  if (c.resolution.status === 'none') return `„${c.input}“ konnte keiner Bielefelder Straße eindeutig zugeordnet werden – daher keine Kartenanzeige.`;
  if (c.resolution.status === 'ambiguous') return `„${c.input}“ passt zu mehreren Straßennamen (${c.resolution.candidates.join(', ')}) – keine eindeutige Zuordnung, daher keine Kartenanzeige.`;
  if (c.sameStreet) return `„${c.input}“ ist der richtige Name – gemeint ist aber die ${ds.streetLabel(c.correct)}.`;
  const g = c.gap!;
  const where = g.meet ? `trifft die gesuchte ${c.correct.name} direkt an einer Kreuzung` : `liegt ${ADJ[c.direction!]} davon, kürzester Abstand zwischen den Straßen ca. ${fmt(g.dist)}`;
  const dup = c.others?.length ? ` „${c.shown!.name}“ gibt es ${c.others.length + 1}× in Bielefeld; gezeigt ist die nächstgelegene (${c.shown!.d[0]?.n ?? '?'}).` : '';
  return `Deine Eingabe ${ds.streetLabel(c.shown!)} ${where}.${dup}`;
}

/** Eingabe relativ zu einem Ort (z. B. einer Kreuzung): wo liegt die genannte Straße von dort aus? */
export function locateInput(ds: Dataset, input: string, point: LngLat): { resolution: NameResolution; shown?: Street; dist?: number } {
  const resolution = resolveStreetName(ds, input);
  if (resolution.status !== 'unique') return { resolution };
  const best = resolution.streets.map((s) => ({ s, d: ds.distanceToStreet(point, s).dist })).sort((a, b) => a.d - b.d)[0];
  return { resolution, shown: best.s, dist: best.d };
}
