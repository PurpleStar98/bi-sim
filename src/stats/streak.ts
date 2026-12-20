/**
 * Trainingsserie („Flamme“): aufeinanderfolgende Kalendertage (lokale Zeit) mit echtem Training.
 *
 * Ein Tag zählt, wenn an ihm mindestens STREAK_MIN gewertete Antworten gegeben wurden. Längere Aufgaben
 * (Routenplanung, Orientierungssimulation) zählen dreifach. Bloßes Öffnen der App, Ansehen von Karten oder
 * Statistiken erzeugt keine Antworten und zählt deshalb nicht. Mehrere Trainings am selben Tag zählen als ein Tag.
 * Die laufende Serie endet erst, wenn ein ganzer Kalendertag ohne Training vergangen ist – heute darf noch offen sein.
 *
 * Grundlage sind ausschließlich die gespeicherten Antworten (auch aus älteren Versionen und Sicherungen):
 * kein zusätzlicher Zähler, der auseinanderlaufen könnte.
 */
import type { Attempt } from '../storage/db';
import { dayKey } from './stats';

export const STREAK_MIN = 5;

/** Gewicht einer Antwort für die Serie */
export function streakWeight(a: Pick<Attempt, 'module'>): number {
  return a.module === 'route' || a.module === 'simulation' ? 3 : 1;
}

export interface Streak {
  /** laufende Serie in Tagen (heute mitgezählt, wenn heute schon geschafft) */
  current: number;
  /** längste Serie bisher */
  best: number;
  /** heute schon genug trainiert */
  todayDone: boolean;
  /** heutige (gewichtete) Antworten */
  todayCount: number;
  /** noch nötige Antworten für heute */
  need: number;
}

function shiftDay(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  x.setHours(12, 0, 0, 0); // Mittag: unabhängig von Sommer-/Winterzeit
  return x;
}
function keyToDate(k: string) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function computeStreak(attempts: Pick<Attempt, 'ts' | 'module'>[], now = Date.now()): Streak {
  const per = new Map<string, number>();
  for (const a of attempts) {
    if (!Number.isFinite(a.ts) || a.ts > now + 3600_000) continue; // Uhrzeit in der Zukunft (falsche Geräteuhr) ignorieren
    const k = dayKey(a.ts);
    per.set(k, (per.get(k) ?? 0) + streakWeight(a));
  }
  const ok = (k: string) => (per.get(k) ?? 0) >= STREAK_MIN;
  const today = shiftDay(new Date(now), 0);
  const todayKey = dayKey(today.getTime());
  const todayCount = per.get(todayKey) ?? 0;
  const todayDone = todayCount >= STREAK_MIN;
  let d = todayDone ? today : shiftDay(today, -1);
  let current = 0;
  while (ok(dayKey(d.getTime()))) {
    current++;
    d = shiftDay(d, -1);
  }
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const k of [...per.keys()].filter(ok).sort()) {
    run = prev && dayKey(shiftDay(keyToDate(prev), 1).getTime()) === k ? run + 1 : 1;
    best = Math.max(best, run);
    prev = k;
  }
  return { current, best: Math.max(best, current), todayDone, todayCount, need: Math.max(0, STREAK_MIN - todayCount) };
}
