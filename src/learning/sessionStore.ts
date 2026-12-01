/**
 * Laufendes Tagestraining dauerhaft speichern, damit eine versehentliche Navigation, ein Neuladen oder ein
 * geschlossener Tab keinen Fortschritt kostet.
 *
 * Gespeichert wird ein Zwischenstand (kv 'dailySession', gerätebezogen – kein Teil der Datensicherung):
 *  - der Plan (Schritte mit ihren Aufgaben – bei Wiederaufnahme dieselben Aufgaben, keine neue Zufallsauswahl)
 *  - Status (geplant / laufend / abgeschlossen), aktueller Schritt, Ergebnisse der fertigen Schritte
 *  - der Zustand des aktuellen Schritts (Antworten, Eingaben, Tipps, erzeugter Startort …), siehe StepMemory
 * Verweise auf Straßen und Kanten des Datensatzes werden als Index gespeichert und beim Laden wieder aufgelöst.
 * Lernereignisse selbst liegen wie immer sofort in der Datenbank; doppelte Verbuchung verhindert der
 * eindeutige Antwortschlüssel (recordAnswer → dedupeKey).
 */
import { useEffect, useState } from 'react';
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { kvGet, kvSet } from '../storage/db';
import type { Plan, PlanStep } from './planner';

export type SessionStatus = 'geplant' | 'laufend' | 'abgeschlossen';
export interface StepResult {
  title: string;
  score: number | null;
}
export interface SessionSnapshot {
  v: 1;
  id: string;
  /** Datenstand (ds.meta.builtAt) – Indizes gelten nur für denselben Datensatz */
  data: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  status: SessionStatus;
  areaKey: string;
  areaName: string;
  goal: string;
  steps: unknown[];
  i: number;
  results: StepResult[];
  stepState: Record<string, unknown>;
}

const KEY = 'dailySession';
/** Länger unterbrochene Sitzungen werden nicht mehr automatisch fortgesetzt */
export const RESUME_MAX_MS = 18 * 3600 * 1000;

// ------------------------------------------------------------ Verweise auf den Datensatz

/** Straßen/Kanten des Datensatzes durch Indizes ersetzen (speicherbar, klein) */
export function dehydrate(v: unknown, ds: Dataset, depth = 0): unknown {
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? undefined : v;
  if (depth > 40) return undefined;
  if (Array.isArray(v)) return v.map((x) => dehydrate(x, ds, depth + 1));
  const o = v as Record<string, unknown>;
  if (typeof o.idx === 'number' && ds.streets[o.idx] === v) return { $s: o.idx };
  if (typeof o.id === 'number' && ds.edges[o.id] === v) return { $e: o.id };
  if (v instanceof Set) return { $set: [...v].map((x) => dehydrate(x, ds, depth + 1)) };
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o)) {
    const d = dehydrate(x, ds, depth + 1);
    if (d !== undefined) out[k] = d;
  }
  return out;
}
/** Gegenstück zu dehydrate */
export function rehydrate<T = unknown>(v: unknown, ds: Dataset): T {
  if (v === null || typeof v !== 'object') return v as T;
  if (Array.isArray(v)) return v.map((x) => rehydrate(x, ds)) as T;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1 && typeof o.$s === 'number') return ds.streets[o.$s] as T;
  if (keys.length === 1 && typeof o.$e === 'number') return ds.edges[o.$e] as T;
  if (keys.length === 1 && Array.isArray(o.$set)) return new Set(o.$set.map((x) => rehydrate(x, ds))) as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o)) out[k] = rehydrate(x, ds);
  return out as T;
}

/** Plan speicherbar machen (Gebiet der Schritte als Verweis auf das Gebiet der Sitzung) */
export function serializeSteps(plan: Plan, ds: Dataset): unknown[] {
  return plan.steps.map((s) => {
    const { area, ...rest } = s;
    return { ...(dehydrate(rest, ds) as object), areaRef: area ? 'session' : null };
  });
}
export function restoreSteps(steps: unknown[], ds: Dataset, area: AreaFilter | null): PlanStep[] {
  return steps.map((x) => {
    const { areaRef, ...rest } = rehydrate<PlanStep & { areaRef?: string | null }>(x, ds);
    return { ...rest, area: areaRef === 'session' ? area : undefined };
  });
}

// ------------------------------------------------------------ Speichern (entprellt, beim Verlassen sofort)

let current: SessionSnapshot | null | undefined; // undefined = noch nicht geladen
let pending = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(s: SessionSnapshot | null) => void>();
let loading: Promise<SessionSnapshot | null> | null = null;

export function loadSession(): Promise<SessionSnapshot | null> {
  if (current !== undefined) return Promise.resolve(current);
  loading ??= kvGet<SessionSnapshot | null>(KEY, null).then((s) => {
    if (current === undefined) current = s && s.v === 1 ? s : null;
    emit();
    return current;
  });
  return loading;
}
function emit() {
  for (const l of listeners) l(current ?? null);
}
export async function flushSession() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!pending) return;
  pending = false;
  await kvSet(KEY, current ?? null);
}
/** Zwischenstand übernehmen; geschrieben wird kurz danach (oder sofort) */
export function saveSession(s: SessionSnapshot | null, immediate = false) {
  current = s ? { ...s, updatedAt: Date.now() } : null;
  pending = true;
  emit();
  if (immediate) {
    flushSession();
    return;
  }
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    flushSession();
  }, 300);
}
export function newSessionId() {
  return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSession();
  });
  window.addEventListener('pagehide', () => {
    flushSession();
  });
}
/** nur für Tests */
export function resetSessionCache() {
  current = undefined;
  loading = null;
  pending = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Laufendes Tagestraining (für Startseite, Trainingsübersicht und Navigation) */
export function useDailyStatus(): { step: number; total: number; status: SessionStatus } | null {
  const [s, setS] = useState<SessionSnapshot | null>(current ?? null);
  useEffect(() => {
    listeners.add(setS);
    loadSession().then(setS);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  if (!s || s.status !== 'laufend' || Date.now() - s.updatedAt > RESUME_MAX_MS) return null;
  return { step: Math.max(0, s.i) + 1, total: s.steps.length, status: s.status };
}
