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
import { buildAreaFilter, type AreaFilter } from '../data/areas';
import { kvGet, kvSet, onDataWrite } from '../storage/db';
import { logError } from '../storage/errorLog';
import type { Plan, PlanStep } from './planner';

export type SessionStatus = 'geplant' | 'laufend' | 'abgeschlossen';
export interface StepResult {
  title: string;
  score: number | null;
}
/** Fortsetzbare Trainings: je Menüpunkt höchstens ein laufender Durchgang */
export type RunKey = 'daily' | 'fokus' | 'nachbar' | 'quiz' | 'kreuzung' | 'sim' | 'route';
export const RUN_INFO: Record<RunKey, { title: string; path: string }> = {
  daily: { title: 'Tagestraining', path: '/training' },
  fokus: { title: 'Fokus-Training', path: '/fokus' },
  nachbar: { title: 'Nachbarstraßen', path: '/nachbarstrassen' },
  quiz: { title: 'Straßenquiz', path: '/quiz' },
  kreuzung: { title: 'Kreuzungen & Netz', path: '/kreuzung' },
  sim: { title: 'Orientierungssimulation', path: '/simulation' },
  route: { title: 'Routenplanung', path: '/route' },
};

export interface SessionSnapshot {
  v: 1;
  id: string;
  /** Menüpunkt (fehlt bei Zwischenständen aus v0.6 = Tagestraining) */
  key?: RunKey;
  /** Inhalt eines Einzel-Durchgangs (Straßen, Aufgaben, Stufe …), Verweise als Index gespeichert */
  payload?: unknown;
  /** Anzahl Aufgaben des Durchgangs (für die Fortschrittsanzeige) */
  total?: number;
  /** Anzeigename, z. B. „Kreuzungen & Netz“ */
  title?: string;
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

const LEGACY_DAILY_KEY = 'dailySession';
const storageKey = (k: RunKey) => `run:${k}`;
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

type AreaDef = { key: string; name: string; districts: string[]; polygons: AreaFilter['polygons']; streets: string[] };

/** Plan speicherbar machen; das Gebiet eines Schritts wird als Definition gespeichert (exakt wiederherstellbar) */
export function serializeSteps(plan: Plan, ds: Dataset): unknown[] {
  return plan.steps.map((s) => {
    const { area, ...rest } = s;
    const areaDef: AreaDef | null = area ? { key: area.key, name: area.name, districts: area.districts, polygons: area.polygons, streets: area.streetIds } : null;
    return { ...(dehydrate(rest, ds) as object), areaRef: area ? 'session' : null, areaDef };
  });
}
/** Gegenstück: Gebiet der Sitzung wiederverwenden, sonst aus der gespeicherten Definition aufbauen */
export function restoreSteps(steps: unknown[], ds: Dataset, area: AreaFilter | null): PlanStep[] {
  return steps.map((x) => {
    const { areaRef, areaDef, ...rest } = rehydrate<PlanStep & { areaRef?: string | null; areaDef?: AreaDef | null }>(x, ds);
    let a: AreaFilter | null | undefined;
    if (areaDef) a = area && area.key === areaDef.key ? area : buildAreaFilter(ds, { name: areaDef.name, districts: areaDef.districts, polygons: areaDef.polygons, streets: areaDef.streets }, areaDef.key);
    else a = areaRef === 'session' ? area : undefined;
    return { ...rest, area: a };
  });
}

// ------------------------------------------------------------ Speichern (entprellt, beim Verlassen sofort)

// Je Menüpunkt: zuletzt bekannter Zwischenstand (undefined = noch nicht geladen)
const current = new Map<RunKey, SessionSnapshot | null>();
const pendingKeys = new Set<RunKey>();
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const loading = new Map<RunKey, Promise<SessionSnapshot | null>>();

function emit() {
  for (const l of listeners) l();
}

/*
 * Spiegel im localStorage: wird bei jeder Änderung SYNCHRON geschrieben. Ein Schreiben in IndexedDB ist asynchron
 * und kann beim Neuladen/Schließen genau in diesem Moment abgebrochen werden – der Spiegel nicht. Beim Laden gilt
 * der neuere der beiden Stände. (Nur Zwischenstände laufender Trainings; der Lernstand selbst liegt in IndexedDB.)
 */
const mirrorKey = (k: RunKey) => `bisim-run:${k}`;
type Mirror = SessionSnapshot | { ended: true; updatedAt: number };
/** s = null: Durchgang beendet – als Markierung gespeichert, damit ein älterer Stand in IndexedDB nicht zurückkommt */
function mirrorWrite(k: RunKey, s: SessionSnapshot | null, remove = false) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (remove) localStorage.removeItem(mirrorKey(k));
    else localStorage.setItem(mirrorKey(k), JSON.stringify(s ?? { ended: true, updatedAt: Date.now() }));
  } catch {
    /* Speicher voll/gesperrt – IndexedDB bleibt maßgeblich */
  }
}
function mirrorRead(k: RunKey): Mirror | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(mirrorKey(k));
    return raw ? (JSON.parse(raw) as Mirror) : undefined;
  } catch {
    return undefined;
  }
}

/** Zwischenstand eines Menüpunkts laden (zwischengespeichert) */
export function loadRun(key: RunKey): Promise<SessionSnapshot | null> {
  if (current.has(key)) return Promise.resolve(current.get(key) ?? null);
  let p = loading.get(key);
  if (!p) {
    p = (async () => {
      let s = await kvGet<SessionSnapshot | null>(storageKey(key), null);
      // Übernahme aus v0.6: Tagestraining lag unter 'dailySession'
      if (!s && key === 'daily') s = await kvGet<SessionSnapshot | null>(LEGACY_DAILY_KEY, null);
      // beschädigte/unvollständige Zwischenstände (z. B. abgebrochenes Schreiben, fremde Version) nicht verwenden
      let bad = false;
      if (s && !wellFormed(s)) {
        bad = true;
        s = null;
      }
      // neuerer Stand aus dem synchronen Spiegel (z. B. Neuladen direkt nach einer Antwort)
      const m = mirrorRead(key);
      if (m && typeof m === 'object' && 'ended' in m) {
        if (!s || m.updatedAt >= s.updatedAt) s = null;
      } else if (m) {
        if (!wellFormed(m)) bad = true;
        else if (!s || m.updatedAt > s.updatedAt) s = m;
      }
      if (bad) {
        // den gültigen (neuesten) Stand behalten, den beschädigten ersetzen
        logError(`Zwischenstand „${RUN_INFO[key].title}“`, new Error(s ? 'eine beschädigte Kopie wurde ersetzt' : 'beschädigt oder unvollständig – verworfen'), { silent: true });
        kvSet(storageKey(key), s ?? null).catch(() => {});
        if (s) mirrorWrite(key, s);
        else mirrorWrite(key, null, true);
      }
      if (!current.has(key)) current.set(key, s ? { ...s, key } : null);
      emit();
      return current.get(key) ?? null;
    })().catch(() => {
      if (!current.has(key)) current.set(key, null);
      return null;
    });
    loading.set(key, p);
  }
  return p;
}

/** Alle ausstehenden Zwischenstände schreiben */
export async function flushRuns() {
  if (timer) clearTimeout(timer);
  timer = null;
  const keys = [...pendingKeys];
  pendingKeys.clear();
  await Promise.all(
    keys.map(async (k) => {
      const v = current.get(k) ?? null;
      await kvSet(storageKey(k), v);
      if (k === 'daily') await kvSet(LEGACY_DAILY_KEY, null); // alten Schlüssel nicht mehr verwenden
    }),
  );
}

/** Zwischenstand übernehmen; geschrieben wird kurz danach (oder sofort). null = Durchgang beendet */
export function saveRun(key: RunKey, s: SessionSnapshot | null, immediate = false) {
  const next = s ? { ...s, key, updatedAt: Date.now() } : null;
  current.set(key, next);
  mirrorWrite(key, next);
  pendingKeys.add(key);
  emit();
  if (immediate) {
    flushRuns().catch(() => {});
    return;
  }
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    flushRuns().catch(() => {});
  }, 300);
}

// Tagestraining (bisherige Schnittstelle)
export const loadSession = () => loadRun('daily');
export const saveSession = (s: SessionSnapshot | null, immediate = false) => saveRun('daily', s, immediate);
export const flushSession = flushRuns;

export function newSessionId() {
  return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}
// „Alles löschen“: auch laufende Durchgänge im Speicher verwerfen – ein noch ausstehendes Schreiben darf sie nicht
// nach dem Löschen wieder anlegen
onDataWrite((what) => {
  if (what !== 'clear') return;
  if (timer) clearTimeout(timer);
  timer = null;
  pendingKeys.clear();
  for (const k of Object.keys(RUN_INFO) as RunKey[]) {
    current.set(k, null);
    mirrorWrite(k, null, true);
  }
  emit();
});

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushRuns().catch(() => {});
  });
  window.addEventListener('pagehide', () => {
    flushRuns().catch(() => {});
  });
}
/** nur für Tests */
export function resetSessionCache() {
  for (const k of Object.keys(RUN_INFO) as RunKey[]) mirrorWrite(k, null, true);
  current.clear();
  loading.clear();
  pendingKeys.clear();
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Grundstruktur eines Zwischenstands prüfen (Version, Pflichtfelder, Typen) */
export function wellFormed(s: unknown): s is SessionSnapshot {
  if (!s || typeof s !== 'object') return false;
  const o = s as Partial<SessionSnapshot>;
  return (
    o.v === 1 &&
    typeof o.id === 'string' &&
    typeof o.data === 'string' &&
    typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) &&
    (o.status === 'geplant' || o.status === 'laufend' || o.status === 'abgeschlossen') &&
    Array.isArray(o.steps) &&
    typeof o.i === 'number' &&
    Array.isArray(o.results) &&
    !!o.stepState && typeof o.stepState === 'object'
  );
}

/** Verweise ({$s}, {$e}) auf Straßen/Kanten müssen im aktuellen Datensatz existieren */
export function refsFit(v: unknown, ds: Dataset, depth = 0): boolean {
  if (v === null || typeof v !== 'object' || depth > 60) return true;
  if (Array.isArray(v)) return v.every((x) => refsFit(x, ds, depth + 1));
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1 && keys[0] === '$s') return typeof o.$s === 'number' && !!ds.streets[o.$s];
  if (keys.length === 1 && keys[0] === '$e') return typeof o.$e === 'number' && !!ds.edges[o.$e];
  return Object.values(o).every((x) => refsFit(x, ds, depth + 1));
}

/** Durchgang verwerfen, weil er sich nicht wiederherstellen lässt (Fehler protokolliert, Antworten bleiben gespeichert) */
export function discardRun(key: RunKey, err: unknown) {
  logError(`Fortsetzen „${RUN_INFO[key].title}“`, err, { silent: true });
  saveRun(key, null, true);
}

/**
 * Lässt sich der Zwischenstand mit diesem Datensatz fortsetzen? Laufend, nicht zu alt, gleicher Datenstand und
 * alle Verweise gültig. Passt er nicht zusammen, wird er verworfen (statt die Seite hängen zu lassen).
 */
export function usableRun(key: RunKey, s: SessionSnapshot | null | undefined, ds: Dataset): s is SessionSnapshot {
  if (!isActiveRun(s) || s.data !== ds.meta.builtAt) return false;
  if (refsFit(s.payload, ds) && refsFit(s.steps, ds) && refsFit(s.stepState, ds)) return true;
  discardRun(key, new Error('Verweise passen nicht zum Datenstand'));
  return false;
}

/** Ist ein Zwischenstand ein fortsetzbarer, laufender Durchgang? */
export function isActiveRun(s: SessionSnapshot | null | undefined, now = Date.now()): s is SessionSnapshot {
  return !!s && s.status === 'laufend' && now - s.updatedAt < RESUME_MAX_MS;
}

/** Fortschritt eines laufenden Durchgangs als kurzer Text */
export function runProgress(s: SessionSnapshot): { done: number; total: number; text: string } {
  if (s.steps?.length) return { done: Math.max(0, s.i), total: s.steps.length, text: `Schritt ${Math.max(0, s.i) + 1} von ${s.steps.length}` };
  const entries = (s.stepState?.['series.entries'] as { res?: unknown }[] | undefined) ?? [];
  const total = s.total ?? entries.length;
  const idx = (s.stepState?.['series.idx'] as number | undefined) ?? 0;
  const done = entries.filter((e) => e && e.res).length;
  return { done, total, text: total ? `Aufgabe ${Math.min(total, idx + 1)} von ${total}` : 'läuft' };
}

/** Alle laufenden Durchgänge (für Startseite und Navigation) */
export function useActiveRuns(): (SessionSnapshot & { key: RunKey })[] {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((x) => x + 1);
    listeners.add(l);
    for (const k of Object.keys(RUN_INFO) as RunKey[]) loadRun(k);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const now = Date.now();
  return (Object.keys(RUN_INFO) as RunKey[])
    .map((k) => current.get(k))
    .filter((s): s is SessionSnapshot => isActiveRun(s, now))
    .map((s) => ({ ...s, key: s.key ?? 'daily' }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Laufendes Tagestraining (für Startseite, Trainingsübersicht und Navigation) */
export function useDailyStatus(): { step: number; total: number; status: SessionStatus } | null {
  const runs = useActiveRuns();
  const s = runs.find((r) => r.key === 'daily');
  if (!s) return null;
  return { step: Math.max(0, s.i) + 1, total: s.steps.length, status: s.status };
}
