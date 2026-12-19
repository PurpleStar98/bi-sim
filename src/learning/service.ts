/** Verbindet Lernlogik und Speicherung: Antwort verbuchen, Lernstand laden. */
import { allAttemptsRaw, allItems, putItems, recordAtomic, type Attempt } from '../storage/db';
import { newItem, review, type ItemKind, type LearnItem } from './srs';

export interface AnswerArgs {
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
   * Eindeutiger Schlüssel der Antwort (Sitzung + Schritt + Aufgabe). Ist eine Antwort mit diesem Schlüssel schon
   * gespeichert, wird sie nicht erneut verbucht – so entstehen nach Unterbrechung, Wiederaufnahme oder einem
   * erneuten Speicherversuch keine doppelten Lernereignisse.
   */
  dedupeKey?: string;
  /** Zeitpunkt der Antwort (Standard: jetzt) – bleibt bei späteren Speicherversuchen gleich */
  ts?: number;
}

/** Antwort verbuchen: Lernobjekt fortschreiben und Lernereignis speichern – atomar in einer Transaktion. */
export async function recordAnswer(args: AnswerArgs): Promise<LearnItem> {
  const now = args.ts ?? Date.now();
  // Zusatzinfos (optional, abwärtskompatibel): Fehlerart, Tempo-Hinweise, betroffene Straßen
  const detail: Record<string, unknown> = { ...args.detail };
  if (args.score < 0.5) detail.error = args.errorType ?? 'falsch';
  if (args.score < 0.5 && args.ms < 2500) detail.fast = true; // schnell, aber falsch (geraten?)
  if (args.score >= 0.75 && args.slowMs && args.ms > args.slowMs) detail.slow = true; // richtig, aber langsam
  if (args.streets?.length) detail.streets = args.streets;
  if (args.slowMs) detail.slowMs = args.slowMs; // für eine spätere Neuberechnung des Lernstands
  if (args.dedupeKey) detail.dedupeKey = args.dedupeKey;
  const { item } = await recordAtomic(
    args.id,
    (existing) => {
      const cur = existing ?? newItem(args.id, args.kind, args.ref, args.label, args.district, now);
      return review({ ...cur, label: args.label, district: args.district ?? cur.district }, { score: args.score, ms: args.ms, slowMs: args.slowMs, errorType: args.errorType, now });
    },
    { ts: now, kind: args.kind, itemId: args.id, module: args.module, score: args.score, ms: args.ms, detail, district: args.district },
    args.dedupeKey,
  );
  return item;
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

/**
 * Lernobjekte nach dem Zusammenführen zweier Stände aus ALLEN Antworten neu berechnen (Wiederholungsplan,
 * Trefferzahl …). Sonst bliebe je Lernobjekt nur einer der beiden Stände übrig, obwohl beide Antworten zählen.
 */
export async function reconcileItems(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const want = new Set(ids);
  const [attempts, items] = await Promise.all([allAttemptsRaw(), allItems()]);
  const byItem = new Map<string, Attempt[]>();
  for (const a of attempts) {
    if (!want.has(a.itemId)) continue;
    const l = byItem.get(a.itemId) ?? [];
    l.push(a);
    byItem.set(a.itemId, l);
  }
  const meta = new Map(items.map((i) => [i.id, i]));
  const out: LearnItem[] = [];
  for (const [id, list] of byItem) {
    const m = meta.get(id);
    if (!m) continue;
    const next = replayItem(id, list, { kind: m.kind, ref: m.ref, label: m.label, district: m.district });
    if (next) out.push(next);
  }
  await putItems(out);
  return out.length;
}

export async function itemMap(kind?: ItemKind): Promise<Map<string, LearnItem>> {
  const list = await allItems(kind);
  return new Map(list.map((i) => [i.id, i]));
}

export const streetItemId = (streetId: string) => `street:${streetId}`;
export const intersectionItemId = (id: string) => `intersection:${id}`;
