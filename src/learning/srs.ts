/**
 * Wiederholungssystem (Spaced Repetition), angelehnt an SM-2 (SuperMemo/Anki), angepasst an Kartenaufgaben.
 *
 * 1. Jede Antwort ergibt eine Genauigkeit 0..1 (z. B. aus der Entfernung zur Straße).
 * 2. Daraus wird eine Note 0..5 gebildet. Eine sehr langsame, aber richtige Antwort wird um 1 abgewertet.
 * 3. Note < 3 ("nicht gewusst"): Wiederholung schon nach 10 Minuten, Lernstufe zurück auf 0, "Fehler" +1.
 *    Note >= 3: Abstand wächst: 1 Tag → 3 Tage → bisheriger Abstand × Leichtigkeitsfaktor.
 * 4. Der Leichtigkeitsfaktor (1,3 – 2,8) sinkt bei knappen Antworten und steigt bei sicheren.
 *    Schwierige Objekte werden dadurch häufiger, sichere seltener wiederholt.
 */
export type ItemKind = 'street' | 'intersection' | 'relation' | 'route' | 'location';

export interface LearnItem {
  id: string; // z. B. "street:herforder-strasse@52.039,8.568"
  kind: ItemKind;
  ref: string;
  label: string;
  district?: string;
  attempts: number;
  correct: number;
  wrong: number;
  firstSeen: number;
  lastSeen: number;
  avgMs: number;
  avgScore: number; // gleitender Mittelwert der Genauigkeit
  lastScores: number[]; // letzte 8 Ergebnisse
  ease: number;
  interval: number; // Tage
  reps: number; // Folge richtiger Antworten
  lapses: number;
  due: number; // Zeitstempel ms
  errors: Record<string, number>; // Fehlermuster
}

export interface ReviewInput {
  score: number; // 0..1
  ms: number;
  slowMs?: number; // ab hier gilt eine Antwort als langsam
  errorType?: string;
  now?: number;
}

const DAY = 86400000;
export const RELEARN_MS = 10 * 60 * 1000;

export function scoreToGrade(score: number, ms: number, slowMs = 25000): number {
  let g = score >= 0.9 ? 5 : score >= 0.75 ? 4 : score >= 0.5 ? 3 : score >= 0.25 ? 2 : score > 0.05 ? 1 : 0;
  if (g >= 4 && ms > slowMs) g -= 1;
  return g;
}

export function newItem(id: string, kind: ItemKind, ref: string, label: string, district?: string, now = Date.now()): LearnItem {
  return { id, kind, ref, label, district, attempts: 0, correct: 0, wrong: 0, firstSeen: now, lastSeen: 0, avgMs: 0, avgScore: 0, lastScores: [], ease: 2.5, interval: 0, reps: 0, lapses: 0, due: now, errors: {} };
}

export function review(item: LearnItem, input: ReviewInput): LearnItem {
  const now = input.now ?? Date.now();
  const grade = scoreToGrade(input.score, input.ms, input.slowMs);
  const it: LearnItem = { ...item, errors: { ...item.errors }, lastScores: [...item.lastScores, input.score].slice(-8) };
  it.attempts += 1;
  it.lastSeen = now;
  it.avgMs = it.attempts === 1 ? input.ms : it.avgMs * 0.7 + input.ms * 0.3;
  it.avgScore = it.attempts === 1 ? input.score : it.avgScore * 0.6 + input.score * 0.4;
  if (grade >= 3) {
    it.correct += 1;
    it.reps += 1;
    it.interval = it.reps === 1 ? 1 : it.reps === 2 ? 3 : Math.round(it.interval * it.ease * 10) / 10;
    it.due = now + it.interval * DAY;
  } else {
    it.wrong += 1;
    if (it.reps > 0) it.lapses += 1;
    it.reps = 0;
    it.interval = 0;
    it.due = now + RELEARN_MS;
    if (input.errorType) it.errors[input.errorType] = (it.errors[input.errorType] ?? 0) + 1;
  }
  it.ease = Math.max(1.3, Math.min(2.8, it.ease + (0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02))));
  return it;
}

export type Status = 'neu' | 'lernend' | 'gefestigt' | 'sicher';

export function statusOf(it: LearnItem | undefined): Status {
  if (!it || it.attempts === 0) return 'neu';
  if (it.interval >= 21 && it.avgScore >= 0.7) return 'sicher';
  if (it.interval >= 3) return 'gefestigt';
  return 'lernend';
}

export const STATUS_LABEL: Record<Status, string> = { neu: 'Neu', lernend: 'Lernend', gefestigt: 'Gefestigt', sicher: 'Sicher' };

/** Schwäche 0..1 (1 = sehr schwach); berücksichtigt Genauigkeit, Fehler und Zeit. */
export function weakness(it: LearnItem): number {
  if (!it.attempts) return 0.5;
  const errRate = it.wrong / it.attempts;
  const slow = Math.min(1, it.avgMs / 40000);
  return Math.min(1, 0.55 * (1 - it.avgScore) + 0.3 * errRate + 0.15 * slow);
}

export function isDue(it: LearnItem, now = Date.now()) {
  return it.attempts > 0 && it.due <= now;
}
