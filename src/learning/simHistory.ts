/**
 * Verlauf der Orientierungssimulation (lokal gespeichert, Schlüssel „simHistory“).
 *
 * Der Verlauf verhindert Wiederholungen: Neue Startorte halten Abstand zu den letzten. Bisher wurde er im
 * Hintergrund geschrieben, während die nächste Aufgabe ihn schon las – der gerade beendete Ort fehlte dann, und
 * dieselbe Stelle konnte direkt noch einmal kommen. Deshalb: Schreiben nacheinander (keine verlorenen Einträge) und
 * eine Kopie der frischen Einträge im Speicher, die beim Lesen immer mitzählt.
 */
import type { LngLat } from '../geo/geo';
import { kvGet, kvSet } from '../storage/db';

export interface SimHistoryEntry {
  ts: number;
  point: LngLat;
  street: string;
  scores: Record<string, number>;
  image?: string;
  /** ab v0.4: Angaben zum Foto für die nachträgliche Prüfung/Korrektur */
  provider?: 'mapillary' | 'panoramax';
  imagePoint?: LngLat;
  heading?: number | null;
  streetId?: string;
  url?: string;
  link?: string;
  stage?: number;
  /** ab v0.9: abgefragte Kreuzungen der Vorausschau (kommen nicht gleich noch einmal) */
  crossings?: LngLat[];
}

const KEY = 'simHistory';
const LIMIT = 300;
let recent: SimHistoryEntry[] = [];
let chain: Promise<void> = Promise.resolve();

/** Gespeicherter und frischer Verlauf ohne Doppelte, älteste zuerst */
export function mergeHistory(stored: SimHistoryEntry[], fresh: SimHistoryEntry[]): SimHistoryEntry[] {
  const known = new Set(stored.map((e) => e.ts));
  return [...stored, ...fresh.filter((e) => !known.has(e.ts))].sort((a, b) => a.ts - b.ts).slice(-LIMIT);
}

export async function loadSimHistory(): Promise<SimHistoryEntry[]> {
  return mergeHistory(await kvGet<SimHistoryEntry[]>(KEY, []), recent);
}

export function appendSimHistory(e: SimHistoryEntry): Promise<void> {
  recent = [...recent, e].slice(-60);
  const run = chain.then(async () => {
    await kvSet(KEY, mergeHistory(await kvGet<SimHistoryEntry[]>(KEY, []), [e]));
    recent = recent.filter((x) => x !== e);
  });
  chain = run.catch(() => {}); // ein Fehler hält spätere Einträge nicht auf (der Eintrag bleibt im Speicher)
  return run;
}
