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

// ------------------------------------------------------------ Änderungsmeldung (für die automatische Sicherung)
/** Gerätebezogene Schlüssel: nicht Teil des Lernstands, nicht im Backup, lösen keine Sicherung aus */
// 'dailySession' (bis v0.6) und 'run:*' (ab v0.7): Zwischenstände laufender Trainings – gerätebezogen,
// kein Teil der Sicherung; 'errorLog': Fehlerprotokoll dieses Geräts
export const DEVICE_KV_KEYS = new Set(['backupHandle', 'backupState', 'lastBackup', 'backupDismissed', 'dailySession', 'errorLog']);
/** Gehört ein kv-Schlüssel zum Gerät (nicht zum Lernstand)? */
export const isDeviceKey = (k: string) => DEVICE_KV_KEYS.has(k) || k.startsWith('run:');
type WriteListener = (what: string) => void;
const writeListeners = new Set<WriteListener>();
/** Benachrichtigung bei jeder Änderung des Lernstands (Antworten, Lernobjekte, Einstellungen …) */
export function onDataWrite(cb: WriteListener) {
  writeListeners.add(cb);
  return () => writeListeners.delete(cb);
}
function notifyWrite(what: string) {
  for (const cb of writeListeners) {
    try {
      cb(what);
    } catch {
      /* Beobachter dürfen das Speichern nie stören */
    }
  }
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
  notifyWrite('items');
}
export async function allItems(kind?: ItemKind): Promise<LearnItem[]> {
  const d = await db();
  return kind ? d.getAllFromIndex('items', 'kind', kind) : d.getAll('items');
}
export async function deleteItem(id: string) {
  await (await db()).delete('items', id);
  notifyWrite('items');
}
export async function addAttempt(a: Attempt) {
  await (await db()).add('attempts', a);
  notifyWrite('attempts');
}
/**
 * Eine Antwort atomar verbuchen: Lernobjekt und Lernereignis in EINER Transaktion – entweder beides oder nichts
 * (kein halber Stand nach Absturz/Neuladen). Mit `dedupeKey`: existiert bereits ein Lernereignis mit diesem
 * Schlüssel, wird nichts geschrieben (sichere Wiederholung nach Unterbrechung).
 */
export async function recordAtomic(
  itemId: string,
  update: (cur: LearnItem | undefined) => LearnItem,
  attempt: Attempt,
  dedupeKey?: string,
): Promise<{ item: LearnItem; duplicate: boolean }> {
  const d = await db();
  const tx = d.transaction(['items', 'attempts'], 'readwrite');
  const items = tx.objectStore('items');
  const atts = tx.objectStore('attempts');
  const cur = (await items.get(itemId)) as LearnItem | undefined;
  if (dedupeKey) {
    const prev = (await atts.index('itemId').getAll(itemId)) as Attempt[];
    if (prev.some((a) => (a.detail as { dedupeKey?: string } | undefined)?.dedupeKey === dedupeKey)) {
      await tx.done;
      return { item: cur ?? update(undefined), duplicate: true };
    }
  }
  const next = update(cur);
  await Promise.all([items.put(next), atts.add(attempt)]);
  await tx.done;
  notifyWrite('attempts');
  return { item: next, duplicate: false };
}

/** Ein gespeichertes Lernereignis aktualisieren (z. B. nach einer Bildkorrektur) */
export async function putAttempt(a: Attempt) {
  if (a.id === undefined) throw new Error('Lernereignis ohne ID');
  await (await db()).put('attempts', a);
  notifyWrite('attempts');
}
/**
 * Ungültig gewordene Lernereignisse (detail.void, z. B. nach einer Korrektur ohne verbleibende Teilbewertung)
 * bleiben zur Nachvollziehbarkeit gespeichert, zählen aber nirgends mehr.
 */
export const isVoid = (a: Attempt) => (a.detail as { void?: boolean } | undefined)?.void === true;
export async function attemptsSince(ts: number): Promise<Attempt[]> {
  return ((await (await db()).getAllFromIndex('attempts', 'ts', IDBKeyRange.lowerBound(ts))) as Attempt[]).filter((a) => !isVoid(a));
}
/** Lernereignisse eines Lernobjekts (über den Index, schnell) */
export async function attemptsForItem(itemId: string): Promise<Attempt[]> {
  return (await db()).getAllFromIndex('attempts', 'itemId', itemId) as Promise<Attempt[]>;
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
  notifyWrite('sessions');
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
  if (!isDeviceKey(key)) notifyWrite(`kv:${key}`);
}

// ------------------------------------------------------------ Backup
export const BACKUP_FORMAT = 'bi-sim-backup';
/**
 * Dateiformat-Version. 1: ursprüngliches Format (ohne Prüfsumme). 2: mit Prüfsumme, Zählwerten und Datenschema.
 * Bei künftigen Änderungen der Datenstruktur: SCHEMA erhöhen und migrateBackup() um einen Schritt ergänzen.
 */
export const BACKUP_VERSION = 2;
export const DATA_SCHEMA = 1;

export interface BackupCounts {
  items: number;
  attempts: number;
  sessions: number;
  kv: number;
}
export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  schema?: number;
  app?: string;
  exportedAt: string;
  counts?: BackupCounts;
  /** SHA-256 über die Nutzdaten (items, attempts, sessions, kv) – erkennt beschädigte Dateien */
  checksum?: string;
  items: LearnItem[];
  attempts: Attempt[];
  sessions: Session[];
  kv: Record<string, unknown>;
}

const payloadString = (b: Pick<Backup, 'items' | 'attempts' | 'sessions' | 'kv'>) => JSON.stringify({ items: b.items, attempts: b.attempts, sessions: b.sessions, kv: b.kv });

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Vollständiger Lernstand (ohne gerätebezogene Angaben) mit Prüfsumme */
export async function exportAll(): Promise<Backup> {
  const d = await db();
  const kvKeys = (await d.getAllKeys('kv')) as string[];
  const kv: Record<string, unknown> = {};
  for (const k of kvKeys) if (!isDeviceKey(k)) kv[k] = await d.get('kv', k);
  const tx = d.transaction(['items', 'attempts', 'sessions'], 'readonly');
  const [items, attempts, sessions] = await Promise.all([tx.objectStore('items').getAll(), tx.objectStore('attempts').getAll(), tx.objectStore('sessions').getAll()]);
  await tx.done;
  const body = { items, attempts, sessions, kv };
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schema: DATA_SCHEMA,
    app: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : undefined,
    exportedAt: new Date().toISOString(),
    counts: { items: items.length, attempts: attempts.length, sessions: sessions.length, kv: Object.keys(kv).length },
    checksum: await sha256(payloadString(body)),
    ...body,
  };
}

/** Prüfsumme kontrollieren (ältere Dateien ohne Prüfsumme gelten als ungeprüft, nicht als fehlerhaft) */
export async function verifyBackup(b: Backup): Promise<'ok' | 'ungeprueft' | 'beschaedigt'> {
  if (!b.checksum) return 'ungeprueft';
  return (await sha256(payloadString(b))) === b.checksum ? 'ok' : 'beschaedigt';
}

/** Ältere Formate auf das aktuelle Format bringen (Datenmigration) */
export function migrateBackup(b: Backup): Backup {
  let x = { ...b };
  if (!x.version || x.version < 1) throw new Error('Unbekannte Backup-Version.');
  if (x.version > BACKUP_VERSION) throw new Error(`Die Sicherung stammt aus einer neueren BI-SIM-Version (Format ${x.version}). Bitte die App aktualisieren.`);
  if (x.version === 1) x = { ...x, schema: 1, counts: { items: x.items.length, attempts: x.attempts.length, sessions: x.sessions.length, kv: Object.keys(x.kv).length } };
  // Schema-Migrationen der Nutzdaten würden hier schrittweise folgen (schema 1 → 2 …)
  return x;
}

export function validateBackup(x: unknown): asserts x is Backup {
  const b = x as Backup;
  if (!b || b.format !== BACKUP_FORMAT) throw new Error('Die Datei ist keine BI-SIM-Sicherung.');
  if (!Array.isArray(b.items) || !Array.isArray(b.attempts) || !Array.isArray(b.sessions) || typeof b.kv !== 'object')
    throw new Error('Die Sicherung ist unvollständig oder beschädigt.');
  for (const it of b.items) if (typeof it.id !== 'string' || typeof it.kind !== 'string') throw new Error('Ungültiger Lerneintrag in der Sicherung.');
}

/** Listen in kv, die beim Zusammenführen vereinigt werden (statt „aktueller Stand gewinnt“) */
function mergeKvList(k: string, cur: unknown, inc: unknown): unknown | undefined {
  if (!Array.isArray(cur) || !Array.isArray(inc)) return undefined;
  const byKey = (keyOf: (x: Record<string, unknown>) => string, max?: number, sortBy?: string) => {
    const m = new Map<string, unknown>();
    for (const x of inc as Record<string, unknown>[]) m.set(keyOf(x), x);
    for (const x of cur as Record<string, unknown>[]) m.set(keyOf(x), x); // aktueller Stand gewinnt
    let out = [...m.values()] as Record<string, unknown>[];
    if (sortBy) out.sort((a, b) => Number(a[sortBy] ?? 0) - Number(b[sortBy] ?? 0));
    if (max) out = out.slice(-max);
    return out;
  };
  if (k === 'areas' || k === 'startPoints') return byKey((x) => String(x.id));
  if (k === 'simHistory') return byKey((x) => String(x.ts), 300, 'ts');
  if (k === 'streetOfDay') return byKey((x) => `${x.day}|${x.area ?? ''}`, 400);
  return undefined;
}

/**
 * Sicherung einspielen.
 * mode "replace": alles ersetzen. mode "merge": nichts geht verloren – Antworten und Einheiten werden ergänzt
 * (Duplikate über Zeitstempel + Lernobjekt erkannt, auch innerhalb der Sicherung), pro Lernobjekt zunächst der
 * zuletzt bearbeitete Stand (danach aus allen Antworten neu berechnet, siehe BackupManager.restore), Gebiete,
 * Startpunkte und Verläufe vereinigt; Einstellungen dieses Geräts bleiben erhalten.
 * Rückgabe (merge): Lernobjekte, zu denen neue Antworten hinzukamen.
 */
export async function importAll(input: unknown, mode: 'replace' | 'merge' = 'replace'): Promise<{ addedAttempts: number; affectedItems: string[] }> {
  validateBackup(input);
  const data = migrateBackup(input);
  const d = await db();
  let result = { addedAttempts: 0, affectedItems: [] as string[] };
  const tx = d.transaction(['items', 'attempts', 'sessions', 'kv'], 'readwrite');
  if (mode === 'replace') {
    // gerätebezogene Angaben (z. B. verknüpfte Sicherungsdatei) bleiben erhalten
    const keep: [string, unknown][] = [];
    for (const k of (await tx.objectStore('kv').getAllKeys()) as string[]) {
      if (!isDeviceKey(k)) continue;
      const v = await tx.objectStore('kv').get(k);
      if (v !== undefined) keep.push([k, v]);
    }
    await Promise.all([tx.objectStore('items').clear(), tx.objectStore('attempts').clear(), tx.objectStore('sessions').clear(), tx.objectStore('kv').clear()]);
    for (const it of data.items) await tx.objectStore('items').put(it);
    for (const a of data.attempts) await tx.objectStore('attempts').put(a);
    for (const s of data.sessions) await tx.objectStore('sessions').put(s);
    for (const [k, v] of Object.entries(data.kv)) if (!isDeviceKey(k)) await tx.objectStore('kv').put(v, k);
    for (const [k, v] of keep) await tx.objectStore('kv').put(v, k);
  } else {
    for (const it of data.items) {
      const cur = (await tx.objectStore('items').get(it.id)) as LearnItem | undefined;
      if (!cur || cur.lastSeen < it.lastSeen) await tx.objectStore('items').put(it);
    }
    // Schlüssel über die ursprüngliche Zuordnung: eine korrigierte Antwort (andere itemId) ist dieselbe Antwort
    const existing = new Set(((await tx.objectStore('attempts').getAll()) as Attempt[]).map(attemptKey));
    const affected = new Set<string>();
    let added = 0;
    for (const a of data.attempts) {
      const k = attemptKey(a);
      if (existing.has(k)) continue;
      existing.add(k);
      affected.add(a.itemId);
      added++;
      await tx.objectStore('attempts').add(withoutId(a));
    }
    result = { addedAttempts: added, affectedItems: [...affected] };
    const existingS = new Set(((await tx.objectStore('sessions').getAll()) as Session[]).map((s) => `${s.start}|${s.module}`));
    for (const s of data.sessions) if (!existingS.has(`${s.start}|${s.module}`)) await tx.objectStore('sessions').add(withoutId(s));
    for (const [k, v] of Object.entries(data.kv)) {
      if (isDeviceKey(k)) continue;
      const cur = await tx.objectStore('kv').get(k);
      if (k === 'imageCorrections' && Array.isArray(cur) && Array.isArray(v)) {
        // Korrekturen beider Geräte zusammenführen (je Bild gewinnt die neuere)
        const byKey = new Map<string, { key: string; updatedAt: number }>();
        for (const c of [...cur, ...v] as { key: string; updatedAt: number }[]) if (!byKey.has(c.key) || byKey.get(c.key)!.updatedAt < c.updatedAt) byKey.set(c.key, c);
        await tx.objectStore('kv').put([...byKey.values()], k);
      } else if (cur === undefined) await tx.objectStore('kv').put(v, k);
      else {
        const merged = mergeKvList(k, cur, v);
        if (merged !== undefined) await tx.objectStore('kv').put(merged, k);
      }
    }
  }
  await tx.done;
  notifyWrite('import');
  return result;
}

/** Mehrere Lernobjekte in einer Transaktion schreiben */
export async function putItems(list: LearnItem[]) {
  if (!list.length) return;
  const tx = (await db()).transaction('items', 'readwrite');
  for (const it of list) await tx.store.put(it);
  await tx.done;
  notifyWrite('items');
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
  notifyWrite('clear');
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
