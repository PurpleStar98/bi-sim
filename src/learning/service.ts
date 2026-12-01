/** Verbindet Lernlogik und Speicherung: Antwort verbuchen, Lernstand laden. */
import { addAttempt, allItems, attemptsForItem, getItem, putItem, type Attempt } from '../storage/db';
import { newItem, review, type ItemKind, type LearnItem } from './srs';

export async function recordAnswer(args: {
  id: string;
  kind: ItemKind;
  ref: string;
  label: string;
  district?: string;
  module: Attempt['module'];
  score: number;
  ms: number;
  slowMs?: number;
  errorType?: string;
  detail?: Record<string, unknown>;
  /** IDs der betroffenen Straßen (für Heatmap und Fehleranalyse) */
  streets?: string[];
  /**
   * Eindeutiger Schlüssel der Antwort innerhalb einer fortsetzbaren Sitzung (z. B. Tagestraining).
   * Ist eine Antwort mit diesem Schlüssel schon gespeichert, wird sie nicht erneut verbucht – so entstehen
   * nach einer Unterbrechung und Wiederaufnahme keine doppelten Lernereignisse.
   */
  dedupeKey?: string;
}): Promise<LearnItem> {
  const now = Date.now();
  const existing = await getItem(args.id);
  if (args.dedupeKey && (await attemptsForItem(args.id)).some((a) => (a.detail as { dedupeKey?: string } | undefined)?.dedupeKey === args.dedupeKey)) {
    return existing ?? newItem(args.id, args.kind, args.ref, args.label, args.district, now);
  }
  const cur = existing ?? newItem(args.id, args.kind, args.ref, args.label, args.district, now);
  const next = review({ ...cur, label: args.label, district: args.district ?? cur.district }, { score: args.score, ms: args.ms, slowMs: args.slowMs, errorType: args.errorType, now });
  await putItem(next);
  // Zusatzinfos (optional, abwärtskompatibel): Fehlerart, Tempo-Hinweise, betroffene Straßen
  const detail: Record<string, unknown> = { ...args.detail };
  if (args.score < 0.5) detail.error = args.errorType ?? 'falsch';
  if (args.score < 0.5 && args.ms < 2500) detail.fast = true; // schnell, aber falsch (geraten?)
  if (args.score >= 0.75 && args.slowMs && args.ms > args.slowMs) detail.slow = true; // richtig, aber langsam
  if (args.streets?.length) detail.streets = args.streets;
  if (args.slowMs) detail.slowMs = args.slowMs; // für eine spätere Neuberechnung des Lernstands
  if (args.dedupeKey) detail.dedupeKey = args.dedupeKey;
  await addAttempt({ ts: now, kind: args.kind, itemId: args.id, module: args.module, score: args.score, ms: args.ms, detail, district: args.district });
  return next;
}

/** Standard-Zeitgrenze je Modul für ältere Antworten ohne gespeicherte Grenze */
export function defaultSlowMs(module: Attempt['module']): number {
  return module === 'route' ? 240000 : module === 'simulation' ? 120000 : 20000;
}

/**
 * Lernstand eines Lernobjekts vollständig aus seinen (gültigen) Antworten neu berechnen.
 * Wird nach Korrekturen verwendet, damit eine falsche Zuordnung keinen dauerhaften Einfluss behält.
 */
export function replayItem(id: string, attempts: Attempt[], meta: { kind: ItemKind; ref: string; label: string; district?: string }): LearnItem | null {
  const list = attempts.filter((a) => a.itemId === id && !(a.detail as { void?: boolean } | undefined)?.void).sort((a, b) => a.ts - b.ts);
  if (!list.length) return null;
  let it = newItem(id, meta.kind, meta.ref, meta.label, meta.district, list[0].ts);
  for (const a of list) {
    const d = (a.detail ?? {}) as { slowMs?: number; error?: string };
    it = review(it, { score: a.score, ms: a.ms, slowMs: d.slowMs ?? defaultSlowMs(a.module), errorType: a.score < 0.5 ? d.error : undefined, now: a.ts });
  }
  return { ...it, label: meta.label, district: meta.district };
}

export async function itemMap(kind?: ItemKind): Promise<Map<string, LearnItem>> {
  const list = await allItems(kind);
  return new Map(list.map((i) => [i.id, i]));
}

export const streetItemId = (streetId: string) => `street:${streetId}`;
export const intersectionItemId = (id: string) => `intersection:${id}`;
