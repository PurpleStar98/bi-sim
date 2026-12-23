/**
 * Himmelsrichtungen und Blickrichtungen – eine einzige, getestete Grundlage für Aufgabe, Anzeige und Bewertung.
 *
 * Konventionen (überall gleich):
 *  - Winkel in Grad, im Uhrzeigersinn ab geografisch Nord: 0 = Norden, 90 = Osten, 180 = Süden, 270 = Westen.
 *  - Acht Sektoren zu je 45°, zentriert auf die Hauptrichtungen: Norden = [337,5°; 22,5°), Nordosten = [22,5°; 67,5°) …
 *    Ein Winkel genau auf einer Grenze gehört zum folgenden Sektor (22,5° → Nordosten).
 *  - Die Kartendrehung (MapLibre-„bearing“) ändert nur die Darstellung, nie die Himmelsrichtung eines Objekts.
 */

export const COMPASS8 = ['Norden', 'Nordosten', 'Osten', 'Südosten', 'Süden', 'Südwesten', 'Westen', 'Nordwesten'] as const;
export type CompassName = (typeof COMPASS8)[number];
/** Kürzel in derselben Reihenfolge (0 = Norden, im Uhrzeigersinn) */
export const COMPASS_ABBR = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'] as const;
/** Pfeile bei „Norden oben“ */
export const COMPASS_ARROW = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'] as const;
/**
 * Feste Plätze der acht Richtungen in einem 3×3-Raster (zeilenweise, Mitte = null): Norden oben, Osten rechts,
 * Süden unten, Westen links. Der Platz hängt ausschließlich von der Himmelsrichtung ab – nie von Zahl oder
 * Reihenfolge der abzweigenden Straßen.
 */
export const COMPASS_GRID: readonly (number | null)[] = [7, 0, 1, 6, null, 2, 5, 4, 3];

/** Winkel auf [0, 360) normieren (auch negative Werte und Werte ≥ 360). Nicht-endliche Werte ergeben NaN. */
export function normDeg(d: number): number {
  if (!Number.isFinite(d)) return NaN;
  const x = d % 360;
  const y = x < 0 ? x + 360 : x;
  return y === 360 || Object.is(y, -0) ? 0 : y;
}

/** Kleinste Winkeldifferenz 0..180° */
export function angleDelta(a: number, b: number): number {
  const d = Math.abs(normDeg(a) - normDeg(b));
  return d > 180 ? 360 - d : d;
}

/** Sektor 0..7 (0 = Norden) */
export function sectorOf(deg: number): number {
  return Math.floor((normDeg(deg) + 22.5) / 45) % 8;
}

/** Verteilt Einträge nach ihrer geografischen Richtung auf die acht Sektoren (Index 0 = Norden … 7 = Nordwesten) */
export function bySector<T>(items: T[], headingOf: (t: T) => number): T[][] {
  const out: T[][] = Array.from({ length: 8 }, () => []);
  for (const it of items) {
    const k = sectorOf(headingOf(it));
    if (Number.isInteger(k)) out[k].push(it);
  }
  return out;
}

export function compassName8(deg: number): CompassName {
  return COMPASS8[sectorOf(deg)];
}

/** Toleranz an Sektorgrenzen: Blickrichtungen aus Bilddaten sind nicht gradgenau. */
export const BORDER_TOLERANCE = 7.5;

export interface CompassResult {
  score: number; // 1 richtig, 0,5 benachbarte Richtung, 0 falsch
  truthSector: number;
  /** Bei Grenzfällen der zweite, ebenfalls volle Punkte gebende Sektor */
  alsoCorrect: number | null;
  answerSector: number;
}

/**
 * Bewertung einer Antwort aus den acht Himmelsrichtungen.
 * - Gleicher Sektor wie die wahre Richtung: 1
 * - Liegt die wahre Richtung höchstens 7,5° von einer Sektorgrenze entfernt, zählt auch der Nachbarsektor voll
 * - Benachbarter Sektor: 0,5 · sonst 0
 */
export function scoreCompass(answerSector: number, truthDeg: number): CompassResult {
  const t = normDeg(truthDeg);
  const truthSector = sectorOf(t);
  // Position innerhalb des Sektors: 0 = linke Grenze … 45 = rechte Grenze
  const within = normDeg(t + 22.5) - truthSector * 45;
  let alsoCorrect: number | null = null;
  if (within < BORDER_TOLERANCE) alsoCorrect = (truthSector + 7) % 8;
  else if (45 - within <= BORDER_TOLERANCE) alsoCorrect = (truthSector + 1) % 8;
  const a = ((answerSector % 8) + 8) % 8;
  const dist = Math.min((a - truthSector + 8) % 8, (truthSector - a + 8) % 8);
  const score = a === truthSector || a === alsoCorrect ? 1 : dist === 1 ? 0.5 : 0;
  return { score, truthSector, alsoCorrect, answerSector: a };
}

/** Wo liegt ein Ziel relativ zur eigenen Blickrichtung? (für Tipps; unabhängig von der Kartendrehung) */
export function relativeSide(heading: number, bearingToTarget: number): 'vor dir' | 'rechts vor dir' | 'rechts von dir' | 'rechts hinter dir' | 'hinter dir' | 'links hinter dir' | 'links von dir' | 'links vor dir' {
  const rel = normDeg(bearingToTarget - heading);
  const names = ['vor dir', 'rechts vor dir', 'rechts von dir', 'rechts hinter dir', 'hinter dir', 'links hinter dir', 'links von dir', 'links vor dir'] as const;
  return names[sectorOf(rel)];
}

/** Grobe Achse einer Straße als Text, z. B. "Nord–Süd" (0..180°) */
export function axisName(axisDeg: number): string {
  const a = normDeg(axisDeg) % 180;
  const s = Math.floor((a + 22.5) / 45) % 4;
  return ['Nord–Süd', 'Nordost–Südwest', 'Ost–West', 'Südost–Nordwest'][s];
}
