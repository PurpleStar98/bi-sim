/**
 * Lokale Speicherung im Browser (IndexedDB). Kein Server, kein Konto.
 * Stores:
 *   items     Lernstand je Lernobjekt (Straße, Kreuzung, Zusammenhang, Route, Standort)
 *   attempts  jede einzelne Antwort (für Statistik)
 *   sessions  Trainingseinheiten
 *   kv        Einstellungen, Favoriten, Simulationshistorie, benutzte Startpunkte …
 */
import { openDB, type IDBPDatabase } from 'idb';
import type { ItemKind, LearnItem } from '../learning/srs';

export interface Attempt {
  id?: number;
  ts: number;
  kind: ItemKind;
  itemId: string;
  module: 'quiz' | 'kreuzung' | 'route' | 'simulation' | 'stadtteil';
  score: number;
  ms: number;
  detail?: Record<string, unknown>;
  district?: string;
}

export interface Session {
  id?: number;
  start: number;
  end: number;
  module: string;
  count: number;
  avgScore: number;
  activeMs: number;
}

const DB_NAME = 'bi-sim';
const DB_VERSION = 1;
let dbp: Promise<IDBPDatabase> | null = null;

export function db() {
  if (!dbp) {
    dbp = openDB(DB_NAME, DB_VERSION, {
      upgrade(d) {
        d.createObjectStore('items', { keyPath: 'id' }).createIndex('kind', 'kind');
        const a = d.createObjectStore('attempts', { keyPath: 'id', autoIncrement: true });
        a.createIndex('ts', 'ts');
        a.createIndex('itemId', 'itemId');
        d.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true }).createIndex('start', 'start');
        d.createObjectStore('kv');
      },
    });
  }
  return dbp;
}

/** Nur für Tests: Verbindung schließen und zurücksetzen */
export async function resetDbConnection() {
  if (dbp) (await dbp).close();
  dbp = null;
}

export async function getItem(id: string): Promise<LearnItem | undefined> {
  return (await db()).get('items', id);
}
export async function putItem(it: LearnItem) {
  await (await db()).put('items', it);
}
export async function allItems(kind?: ItemKind): Promise<LearnItem[]> {
  const d = await db();
  return kind ? d.getAllFromIndex('items', 'kind', kind) : d.getAll('items');
}
export async function deleteItem(id: string) {
  await (await db()).delete('items', id);
}
export async function addAttempt(a: Attempt) {
  await (await db()).add('attempts', a);
}
/** Ein gespeichertes Lernereignis aktualisieren (z. B. nach einer Bildkorrektur) */
export async function putAttempt(a: Attempt) {
  if (a.id === undefined) throw new Error('Lernereignis ohne ID');
  await (await db()).put('attempts', a);
}
/**
 * Ungültig gewordene Lernereignisse (detail.void, z. B. nach einer Korrektur ohne verbleibende Teilbewertung)
 * bleiben zur Nachvollziehbarkeit gespeichert, zählen aber nirgends mehr.
 */
export const isVoid = (a: Attempt) => (a.detail as { void?: boolean } | undefined)?.void === true;
export async function attemptsSince(ts: number): Promise<Attempt[]> {
  return ((await (await db()).getAllFromIndex('attempts', 'ts', IDBKeyRange.lowerBound(ts))) as Attempt[]).filter((a) => !isVoid(a));
}
/** Alle gültigen Lernereignisse (für Statistik, Kenntnismodell, Planung) */
export async function allAttempts(): Promise<Attempt[]> {
  return ((await (await db()).getAll('attempts')) as Attempt[]).filter((a) => !isVoid(a));
}
/** Alle Lernereignisse einschließlich ungültiger (für Backup und Korrekturen) */
export async function allAttemptsRaw(): Promise<Attempt[]> {
  return (await db()).getAll('attempts');
}
export async function addSession(s: Session) {
  await (await db()).add('sessions', s);
}
export async function allSessions(): Promise<Session[]> {
  return (await db()).getAll('sessions');
}
export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const v = await (await db()).get('kv', key);
  return v === undefined ? fallback : (v as T);
}
export async function kvSet<T>(key: string, value: T) {
  await (await db()).put('kv', value, key);
}

// ------------------------------------------------------------ Backup
export const BACKUP_FORMAT = 'bi-sim-backup';

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  items: LearnItem[];
  attempts: Attempt[];
  sessions: Session[];
  kv: Record<string, unknown>;
}

export async function exportAll(): Promise<Backup> {
  const d = await db();
  const kvKeys = (await d.getAllKeys('kv')) as string[];
  const kv: Record<string, unknown> = {};
  for (const k of kvKeys) kv[k] = await d.get('kv', k);
  return {
    format: BACKUP_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    items: await d.getAll('items'),
    attempts: await d.getAll('attempts'),
    sessions: await d.getAll('sessions'),
    kv,
  };
}

export function validateBackup(x: unknown): asserts x is Backup {
  const b = x as Backup;
  if (!b || b.format !== BACKUP_FORMAT) throw new Error('Die Datei ist keine BI-SIM-Sicherung.');
  if (!Array.isArray(b.items) || !Array.isArray(b.attempts) || !Array.isArray(b.sessions) || typeof b.kv !== 'object')
    throw new Error('Die Sicherung ist unvollständig oder beschädigt.');
  for (const it of b.items) if (typeof it.id !== 'string' || typeof it.kind !== 'string') throw new Error('Ungültiger Lerneintrag in der Sicherung.');
}

/**
 * Sicherung einspielen.
 * mode "replace": alles ersetzen. mode "merge": pro Lernobjekt gewinnt der zuletzt bearbeitete Stand,
 * Antworten/Einheiten werden ergänzt (Duplikate über Zeitstempel vermieden).
 */
export async function importAll(data: unknown, mode: 'replace' | 'merge' = 'replace') {
  validateBackup(data);
  const d = await db();
  const tx = d.transaction(['items', 'attempts', 'sessions', 'kv'], 'readwrite');
  if (mode === 'replace') {
    await Promise.all([tx.objectStore('items').clear(), tx.objectStore('attempts').clear(), tx.objectStore('sessions').clear(), tx.objectStore('kv').clear()]);
    for (const it of data.items) await tx.objectStore('items').put(it);
    for (const a of data.attempts) await tx.objectStore('attempts').put(a);
    for (const s of data.sessions) await tx.objectStore('sessions').put(s);
    for (const [k, v] of Object.entries(data.kv)) await tx.objectStore('kv').put(v, k);
  } else {
    for (const it of data.items) {
      const cur = (await tx.objectStore('items').get(it.id)) as LearnItem | undefined;
      if (!cur || cur.lastSeen < it.lastSeen) await tx.objectStore('items').put(it);
    }
    // Schlüssel über die ursprüngliche Zuordnung: eine korrigierte Antwort (andere itemId) ist dieselbe Antwort
    const existing = new Set(((await tx.objectStore('attempts').getAll()) as Attempt[]).map(attemptKey));
    for (const a of data.attempts) if (!existing.has(attemptKey(a))) await tx.objectStore('attempts').add(withoutId(a));
    const existingS = new Set(((await tx.objectStore('sessions').getAll()) as Session[]).map((s) => `${s.start}|${s.module}`));
    for (const s of data.sessions) if (!existingS.has(`${s.start}|${s.module}`)) await tx.objectStore('sessions').add(withoutId(s));
    for (const [k, v] of Object.entries(data.kv)) {
      const cur = await tx.objectStore('kv').get(k);
      if (k === 'imageCorrections' && Array.isArray(cur) && Array.isArray(v)) {
        // Korrekturen beider Geräte zusammenführen (je Bild gewinnt die neuere)
        const byKey = new Map<string, { key: string; updatedAt: number }>();
        for (const c of [...cur, ...v] as { key: string; updatedAt: number }[]) if (!byKey.has(c.key) || byKey.get(c.key)!.updatedAt < c.updatedAt) byKey.set(c.key, c);
        await tx.objectStore('kv').put([...byKey.values()], k);
      } else if (!cur) await tx.objectStore('kv').put(v, k);
    }
  }
  await tx.done;
}

/** Eindeutiger Schlüssel eines Lernereignisses (unabhängig von späteren Korrekturen der Zuordnung) */
export function attemptKey(a: Attempt) {
  const orig = (a.detail as { corrBase?: { itemId?: string } } | undefined)?.corrBase?.itemId;
  return `${a.ts}|${orig ?? a.itemId}`;
}

function withoutId<T extends { id?: number }>(x: T): T {
  const c = { ...x };
  delete c.id;
  return c;
}

export async function clearAll() {
  const d = await db();
  const tx = d.transaction(['items', 'attempts', 'sessions', 'kv'], 'readwrite');
  await Promise.all(['items', 'attempts', 'sessions', 'kv'].map((s) => tx.objectStore(s).clear()));
  await tx.done;
}

/** Browser um dauerhafte Speicherung bitten (verhindert automatisches Löschen bei Speichermangel). */
export async function requestPersistence(): Promise<boolean | null> {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    /* nicht unterstützt */
  }
  return null;
}
