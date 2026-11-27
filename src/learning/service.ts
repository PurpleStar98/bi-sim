/** Verbindet Lernlogik und Speicherung: Antwort verbuchen, Lernstand laden. */
import { addAttempt, allItems, getItem, putItem, type Attempt } from '../storage/db';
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
}): Promise<LearnItem> {
  const now = Date.now();
  const cur = (await getItem(args.id)) ?? newItem(args.id, args.kind, args.ref, args.label, args.district, now);
  const next = review({ ...cur, label: args.label, district: args.district ?? cur.district }, { score: args.score, ms: args.ms, slowMs: args.slowMs, errorType: args.errorType, now });
  await putItem(next);
  // Zusatzinfos (optional, abwärtskompatibel): Fehlerart, Tempo-Hinweise, betroffene Straßen
  const detail: Record<string, unknown> = { ...args.detail };
  if (args.score < 0.5) detail.error = args.errorType ?? 'falsch';
  if (args.score < 0.5 && args.ms < 2500) detail.fast = true; // schnell, aber falsch (geraten?)
  if (args.score >= 0.75 && args.slowMs && args.ms > args.slowMs) detail.slow = true; // richtig, aber langsam
  if (args.streets?.length) detail.streets = args.streets;
  await addAttempt({ ts: now, kind: args.kind, itemId: args.id, module: args.module, score: args.score, ms: args.ms, detail, district: args.district });
  return next;
}

export async function itemMap(kind?: ItemKind): Promise<Map<string, LearnItem>> {
  const list = await allItems(kind);
  return new Map(list.map((i) => [i.id, i]));
}

export const streetItemId = (streetId: string) => `street:${streetId}`;
export const intersectionItemId = (id: string) => `intersection:${id}`;
