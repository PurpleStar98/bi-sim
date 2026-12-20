/**
 * Automatische Datensicherung.
 *
 * Was gesichert wird: der vollständige Lernstand aus IndexedDB (Lernobjekte, alle Antworten, Trainingseinheiten,
 * Einstellungen, Gebiete, Startpunkte, Simulationsverlauf, Bildkorrekturen …) als eine JSON-Datei mit Prüfsumme.
 *
 * Wohin (Ebenen):
 *  1. Gerätesicherung (immer, automatisch): Datei im privaten Dateisystem des Browsers (Origin Private File System).
 *     Schützt vor beschädigten/geleerten Datenbanken und ist Grundlage für „Rückgängig“ nach einer Wiederherstellung –
 *     liegt aber im selben Browser-Speicher: wer die Website-Daten löscht, löscht auch sie.
 *  2. Externe Sicherungsdatei (automatisch, wo der Browser es erlaubt – z. B. Chrome/Edge am PC): eine einmal gewählte
 *     Datei wird bei jeder Änderung überschrieben. Nach einem Neustart kann der Browser eine erneute Freigabe verlangen
 *     (ein Tipp); Chrome bietet dafür „Bei jedem Besuch erlauben“ an.
 *  3. Wo 2 nicht geht (z. B. Android-Chrome): Erinnerung + „Sichern/Teilen“ (Google Drive, Dateien …) mit einem Tipp.
 *
 * Zuverlässigkeit:
 *  - Schreiben über createWritable(): der Browser schreibt in eine Zwischendatei und ersetzt die alte erst beim
 *    erfolgreichen Abschluss – ein Abbruch hinterlässt die vorherige, intakte Sicherung.
 *  - Die vorherige Gerätesicherung wird zusätzlich als „.prev“ aufbewahrt.
 *  - Schrumpfschutz: Enthält der aktuelle Stand deutlich weniger Antworten als die letzte Sicherung (z. B. nach
 *    Datenverlust), wird NICHT automatisch überschrieben – stattdessen Hinweis und Wiederherstellungsangebot.
 *  - Jede Datei trägt Prüfsumme, Zählwerte und Formatversion (Migration älterer Sicherungen).
 */
import { allAttemptsRaw, attemptKey, clearAll, exportAll, importAll, kvGet, kvSet, migrateBackup, onDataWrite, requestPersistence, validateBackup, verifyBackup, type Backup, type BackupCounts } from './db';
import { reconcileItems } from '../learning/service';

export const BACKUP_FILE = 'bi-sim-sicherung.json';
const PREV_FILE = 'bi-sim-sicherung.prev.json';
const BEFORE_RESTORE_FILE = 'bi-sim-vor-wiederherstellung.json';
/** Inhalt einer vorhandenen Sicherungsdatei vor dem ersten automatischen Überschreiben (Sicherheitskopie) */
const BEFORE_LINK_FILE = 'bi-sim-vor-verknuepfung.json';
const DEBOUNCE_MS = 6000;
const MAX_WAIT_MS = 60000;
/** Schrumpfschutz: weniger als die Hälfte der Antworten der letzten Sicherung (ab 20 Antworten) */
export function isSuspiciousShrink(prev: BackupCounts | undefined, next: BackupCounts): boolean {
  if (!prev || prev.attempts < 20) return false;
  return next.attempts < prev.attempts * 0.5;
}

export interface TargetState {
  at?: number; // letzte erfolgreiche Sicherung
  counts?: BackupCounts;
  error?: string;
  errorAt?: number;
  /** Prüfsumme des zuletzt geschriebenen Stands (unveränderter Stand wird nicht erneut geschrieben) */
  checksum?: string;
}
export interface BackupState {
  lastChange?: number;
  internal: TargetState & { supported?: boolean };
  external: TargetState & {
    name?: string;
    permission?: 'granted' | 'prompt' | 'denied';
    supported?: boolean;
    /** gewählte Datei enthält Antworten, die im aktuellen Stand fehlen → nicht überschreiben, bis übernommen oder bewusst freigegeben */
    hold?: { attempts: number; exportedAt?: string };
    /** Prüfung der verknüpften Datei: nicht mehr vorhanden/lesbar bzw. keine BI-SIM-Sicherung (dann nie überschreiben) */
    problem?: 'missing' | 'invalid';
  };
  /** Schrumpfschutz ausgelöst: automatische Sicherung angehalten */
  blocked?: { at: number; current: BackupCounts; saved: BackupCounts };
  /** einmalig erlaubtes Verkleinern (nach bewusstem „Alles löschen“) */
  allowShrinkOnce?: boolean;
  /** letzte manuelle Sicherung (Herunterladen/Teilen) */
  manualAt?: number;
}

// ------------------------------------------------------------ Speicherziele

export interface BackupTarget {
  read(name: string): Promise<string | null>;
  write(name: string, text: string): Promise<void>;
  remove?(name: string): Promise<void>;
}

class UnsupportedError extends Error {}

/** Privates Dateisystem des Browsers (OPFS) */
export function opfsTarget(): BackupTarget | null {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  const dir = () => navigator.storage.getDirectory();
  return {
    async read(name) {
      try {
        const h = await (await dir()).getFileHandle(name);
        return await (await h.getFile()).text();
      } catch {
        return null;
      }
    },
    async write(name, text) {
      const h = await (await dir()).getFileHandle(name, { create: true });
      if (!('createWritable' in h)) throw new UnsupportedError('Dieser Browser kann im privaten Dateisystem nicht schreiben.');
      const w = await h.createWritable();
      await w.write(text);
      await w.close(); // ersetzt die Datei erst jetzt (atomar)
    },
    async remove(name) {
      try {
        await (await dir()).removeEntry(name);
      } catch {
        /* nicht vorhanden */
      }
    },
  };
}

/** Im Speicher (für Tests) */
export function memoryTarget(): BackupTarget & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async read(n) {
      return files.get(n) ?? null;
    },
    async write(n, t) {
      files.set(n, t);
    },
    async remove(n) {
      files.delete(n);
    },
  };
}

export const externalSupported = () => typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
/** Vorhandene Datei öffnen und weiterführen (Datei-Zugriff mit Schreibrecht) */
export const externalOpenSupported = () => typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';

async function permissionOf(h: FileSystemFileHandle, request = false): Promise<'granted' | 'prompt' | 'denied'> {
  try {
    const q = await h.queryPermission?.({ mode: 'readwrite' });
    if (q === 'granted' || !request) return (q ?? 'granted') as 'granted' | 'prompt' | 'denied';
    return ((await h.requestPermission?.({ mode: 'readwrite' })) ?? 'granted') as 'granted' | 'prompt' | 'denied';
  } catch {
    return 'prompt';
  }
}
/** Antworten in einer vorhandenen Sicherungsdatei, die im aktuellen Stand fehlen (leere/fremde Datei: keine) */
async function missingInCurrent(h: FileSystemFileHandle): Promise<{ attempts: number; exportedAt?: string } | undefined> {
  try {
    const text = await (await h.getFile()).text();
    if (!text.trim()) return undefined;
    const p = await previewRestore(text);
    return p.onlyBackup > 0 ? { attempts: p.onlyBackup, exportedAt: p.backup.exportedAt } : undefined;
  } catch {
    return undefined;
  }
}
async function writeHandle(h: FileSystemFileHandle, text: string) {
  const w = await h.createWritable();
  await w.write(text);
  await w.close();
}

// ------------------------------------------------------------ Sicherungsdienst

type Listener = (s: BackupState) => void;

/** Grobe Prüfung, ob ein Dateiinhalt eine BI-SIM-Sicherung ist (alle Formate seit v0.3) */
export function looksLikeBackup(text: string): boolean {
  try {
    const b = JSON.parse(text) as Partial<Backup> | null;
    return !!b && typeof b === 'object' && (Array.isArray(b.attempts) || Array.isArray(b.items));
  } catch {
    return false;
  }
}

export class BackupManager {
  state: BackupState = { internal: {}, external: {} };
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private firstPending = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private started = false;
  private offWrite: (() => void) | null = null;

  constructor(
    private internal: BackupTarget | null = opfsTarget(),
    private getHandle: () => Promise<FileSystemFileHandle | null> = async () => kvGet<FileSystemFileHandle | null>('backupHandle', null),
  ) {}

  /** Start: Zustand laden, Änderungen beobachten, beim Verlassen der Seite sofort sichern */
  async start() {
    if (this.started) return;
    this.started = true;
    this.state = { internal: {}, external: {}, ...(await kvGet<BackupState | null>('backupState', null)) };
    this.state.internal.supported = !!this.internal; // bei jedem Start neu prüfen (Browser-Update)
    this.state.external.supported = externalSupported();
    const h = await this.getHandle();
    if (h) this.state.external.permission = await permissionOf(h);
    this.emit();
    this.checkExternal().catch(() => {});
    const off = onDataWrite(() => this.changed());
    this.offWrite = () => {
      off();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
      window.addEventListener('pagehide', () => this.flush());
    }
    // dauerhafte Speicherung anfragen (verhindert automatisches Löschen bei Speicherknappheit)
    requestPersistence().catch(() => {});
    // Abgleich beim Start: holt eine verpasste Sicherung nach (App vorher geschlossen) und erkennt einen
    // plötzlich verkleinerten Lernstand (Schrumpfschutz). Unveränderter Stand wird nicht neu geschrieben.
    this.schedule(3000);
  }

  /** Beobachtung beenden (Tests) */
  stop() {
    this.offWrite?.();
    this.offWrite = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.started = false;
  }

  subscribe(cb: Listener) {
    this.listeners.add(cb);
    cb(this.state);
    return () => {
      this.listeners.delete(cb);
    };
  }
  private emit() {
    for (const l of this.listeners) l({ ...this.state, internal: { ...this.state.internal }, external: { ...this.state.external } });
  }
  private async save() {
    await kvSet('backupState', this.state);
    this.emit();
  }

  /** Der Lernstand hat sich geändert */
  changed() {
    this.state.lastChange = Date.now();
    this.emit();
    if (!this.firstPending) this.firstPending = Date.now();
    // höchstens 60 s Verzögerung, auch bei Daueraktivität
    this.schedule(Date.now() - this.firstPending > MAX_WAIT_MS ? 0 : DEBOUNCE_MS);
  }
  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, ms);
  }
  /** Ausstehende Sicherung sofort ausführen */
  flush() {
    if (this.timer || (this.state.lastChange ?? 0) > (this.state.internal.at ?? 0)) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      return this.run();
    }
    return Promise.resolve();
  }

  /** Sicherung jetzt erstellen (Gerät + ggf. externe Datei) */
  run(opts: { force?: boolean } = {}): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.doRun(opts).finally(() => {
      this.running = null;
      this.firstPending = 0;
      if (this.again) {
        this.again = false;
        this.schedule(500);
      }
    });
    return this.running;
  }

  private async doRun(opts: { force?: boolean }) {
    const backup = await exportAll();
    const counts = backup.counts!;
    const text = JSON.stringify(backup);
    const now = Date.now();
    // Schrumpfschutz gegen versehentliches Überschreiben einer guten Sicherung (größte bekannte Sicherung zählt)
    const known = [this.state.internal.counts, this.state.external.counts].filter((c): c is BackupCounts => !!c);
    const savedCounts = known.length ? known.reduce((a, b) => (b.attempts > a.attempts ? b : a)) : await this.readInternalCounts();
    if (!opts.force && !this.state.allowShrinkOnce && isSuspiciousShrink(savedCounts, counts)) {
      this.state.blocked = { at: now, current: counts, saved: savedCounts! };
      await this.save();
      return;
    }
    this.state.blocked = undefined;
    this.state.allowShrinkOnce = false;
    // bereits genau dieser Stand gesichert? Dann nicht erneut schreiben – sonst würde die Vorgängerversion
    // durch eine identische Kopie ersetzt
    const same = (t: TargetState) => !!backup.checksum && t.checksum === backup.checksum && !!t.at && !t.error;
    // 1. Gerätesicherung (mit Vorgängerversion)
    if (this.internal && this.state.internal.supported !== false) {
      if (same(this.state.internal) && (await this.internal.read(BACKUP_FILE)) !== null) {
        this.state.internal = { ...this.state.internal, at: now };
      } else {
        try {
          const prev = await this.internal.read(BACKUP_FILE);
          if (prev) await this.internal.write(PREV_FILE, prev);
          await this.internal.write(BACKUP_FILE, text);
          this.state.internal = { ...this.state.internal, at: now, counts, checksum: backup.checksum, error: undefined, errorAt: undefined };
        } catch (e) {
          if (e instanceof UnsupportedError) this.state.internal = { supported: false };
          else this.state.internal = { ...this.state.internal, error: (e as Error).message || 'Schreiben fehlgeschlagen', errorAt: now };
        }
      }
    }
    // 2. Externe Datei (nur mit erteilter Berechtigung – sonst Hinweis; nie über eine Datei mit fehlenden Antworten)
    const h = await this.getHandle();
    // eine Datei, die keine BI-SIM-Sicherung (mehr) ist, wird nie überschrieben
    if (h && !this.state.external.hold && this.state.external.problem !== 'invalid') {
      const perm = await permissionOf(h);
      this.state.external.permission = perm;
      if (perm === 'granted' && same(this.state.external)) {
        this.state.external = { ...this.state.external, at: now };
      } else if (perm === 'granted') {
        try {
          await writeHandle(h, text);
          this.state.external = { ...this.state.external, at: now, counts, checksum: backup.checksum, error: undefined, errorAt: undefined, name: h.name, problem: undefined };
        } catch (e) {
          this.state.external = { ...this.state.external, error: (e as Error).message || 'Schreiben fehlgeschlagen', errorAt: now };
        }
      }
    }
    await this.save();
  }

  private async readInternalCounts(): Promise<BackupCounts | undefined> {
    const t = await this.internal?.read(BACKUP_FILE);
    if (!t) return undefined;
    try {
      const b = JSON.parse(t) as Backup;
      return b.counts ?? { items: b.items?.length ?? 0, attempts: b.attempts?.length ?? 0, sessions: b.sessions?.length ?? 0, kv: Object.keys(b.kv ?? {}).length };
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------- externe Datei

  /**
   * Sicherungsdatei wählen (muss aus einem Klick heraus aufgerufen werden).
   * Enthält die gewählte Datei bereits eine Sicherung mit Antworten, die hier fehlen (z. B. neues Gerät oder
   * gelöschte Browserdaten), wird sie NICHT überschrieben: 'existing' → erst übernehmen oder bewusst freigeben.
   */
  async chooseExternal(): Promise<'linked' | 'existing' | null> {
    if (!externalSupported()) return null;
    const h = await window.showSaveFilePicker!({ suggestedName: BACKUP_FILE, id: 'bi-sim-backup', types: [{ description: 'BI-SIM-Sicherung', accept: { 'application/json': ['.json'] } }] });
    await kvSet('backupHandle', h);
    const hold = await missingInCurrent(h);
    this.state.external = { supported: externalSupported(), name: h.name, permission: 'granted', hold };
    if (hold) {
      await this.save();
      return 'existing';
    }
    await this.run();
    return 'linked';
  }
  /**
   * Vorhandene (z. B. früher manuell gespeicherte) Sicherungsdatei verknüpfen und ab jetzt automatisch aktualisieren.
   * Ablauf ohne Datenverlust in beide Richtungen:
   *  1. Datei lesen und prüfen (alle Formate seit v0.3, auch ohne Prüfsumme)
   *  2. Sicherheitskopie des alten Inhalts auf dem Gerät ablegen
   *  3. Antworten aus der Datei, die hier fehlen, übernehmen (Zusammenführen – hier vorhandene bleiben)
   *  4. Datei mit dem vollständigen, zusammengeführten Stand überschreiben; danach automatisch nach jeder Änderung
   * Rückgabe: Anzahl übernommener Antworten (oder null, wenn der Browser das nicht unterstützt).
   */
  async linkExistingExternal(): Promise<{ merged: number; name: string } | null> {
    if (!externalOpenSupported()) return null;
    const [h] = await window.showOpenFilePicker!({ id: 'bi-sim-backup', multiple: false, types: [{ description: 'BI-SIM-Sicherung', accept: { 'application/json': ['.json'] } }] });
    if (!h) return null;
    const perm = await permissionOf(h, true);
    if (perm !== 'granted') throw new Error('Ohne Schreibrecht kann die Datei nicht automatisch aktualisiert werden. Bitte beim Nachfragen „Bearbeiten erlauben“ wählen.');
    const text = await (await h.getFile()).text();
    let merged = 0;
    if (text.trim()) {
      const p = await previewRestore(text); // wirft bei fremden/beschädigten Dateien – dann wird nichts verändert
      try {
        await this.internal?.write(BEFORE_LINK_FILE, text);
      } catch {
        /* ohne Gerätespeicher keine Sicherheitskopie – die Datei wird trotzdem nur ergänzt, nie gekürzt */
      }
      if (p.onlyBackup > 0) {
        await this.snapshotBeforeRestore();
        const r = await importAll(p.backup, 'merge');
        if (r.affectedItems.length) await reconcileItems(r.affectedItems);
        merged = r.addedAttempts;
      }
    }
    await kvSet('backupHandle', h);
    this.state.external = { supported: externalSupported(), name: h.name, permission: 'granted' };
    await this.save();
    await this.run({ force: true });
    return { merged, name: h.name };
  }

  /**
   * Ist die verknüpfte Datei noch vorhanden, lesbar und eine BI-SIM-Sicherung? Prüft ohne Rückfrage an den Nutzer
   * (ohne erteilte Freigabe: 'prompt'). Das Ergebnis steht in state.external.problem.
   */
  async checkExternal(): Promise<'none' | 'ok' | 'prompt' | 'missing' | 'invalid'> {
    const h = await this.getHandle();
    if (!h) return 'none';
    const perm = await permissionOf(h);
    if (perm !== this.state.external.permission) {
      this.state.external.permission = perm;
      this.emit();
    }
    if (perm !== 'granted') return 'prompt';
    let res: 'ok' | 'missing' | 'invalid' = 'ok';
    try {
      const text = await (await h.getFile()).text();
      if (text.trim() && !looksLikeBackup(text)) res = 'invalid';
    } catch {
      res = 'missing';
    }
    const problem = res === 'ok' ? undefined : res;
    if (this.state.external.problem !== problem) {
      this.state.external.problem = problem;
      await this.save();
      if (!problem) this.schedule(0);
    }
    return res;
  }

  /** Datei mit fehlenden Antworten trotzdem überschreiben (bewusste Entscheidung) */
  async releaseHold() {
    this.state.external.hold = undefined;
    await this.save();
    await this.run();
  }
  /** Erneute Freigabe nach einem Neustart (muss aus einem Klick heraus aufgerufen werden) */
  async resumeExternal(): Promise<boolean> {
    const h = await this.getHandle();
    if (!h) return false;
    const perm = await permissionOf(h, true);
    this.state.external.permission = perm;
    await this.save();
    if (perm === 'granted') await this.run();
    return perm === 'granted';
  }
  async unlinkExternal() {
    await kvSet('backupHandle', null);
    this.state.external = { supported: externalSupported() };
    await this.save();
  }

  /** Manuelle Sicherung (Herunterladen/Teilen) vermerken */
  async noteManual() {
    this.state.manualAt = Date.now();
    await this.save();
  }

  // ---------------------------------------------------------- Schrumpfschutz / Löschen

  /** Bewusstes Verkleinern bestätigen (z. B. nach „Alles löschen“) */
  async acceptShrink() {
    this.state.allowShrinkOnce = true;
    this.state.blocked = undefined;
    await this.save();
    await this.run({ force: true });
  }
  /** Vor „Alles löschen“: Stand als „vor der Wiederherstellung/Löschung“ ablegen, danach Verkleinern erlauben */
  async clearAllSafely() {
    await this.snapshotBeforeRestore();
    await clearAll();
    // clearAll leert auch den Zustand der Sicherung – gerätebezogene Angaben neu schreiben
    this.state = { internal: { supported: !!this.internal }, external: { supported: externalSupported() }, allowShrinkOnce: true };
    await this.save();
  }

  // ---------------------------------------------------------- Wiederherstellung

  async snapshotBeforeRestore() {
    if (!this.internal) return;
    try {
      await this.internal.write(BEFORE_RESTORE_FILE, JSON.stringify(await exportAll()));
    } catch {
      /* ohne Gerätespeicher keine Rückfallkopie */
    }
  }
  async readInternal(which: 'current' | 'prev' | 'beforeRestore' | 'beforeLink' = 'current'): Promise<string | null> {
    if (!this.internal) return null;
    return this.internal.read(which === 'current' ? BACKUP_FILE : which === 'prev' ? PREV_FILE : which === 'beforeLink' ? BEFORE_LINK_FILE : BEFORE_RESTORE_FILE);
  }
  async readExternal(): Promise<{ text: string; name: string } | null> {
    const h = await this.getHandle();
    if (!h) return null;
    if ((await permissionOf(h, true)) !== 'granted') return null;
    return { text: await (await h.getFile()).text(), name: h.name };
  }

  /** Wiederherstellen: vorher Rückfallkopie, danach Sicherung neu schreiben (auch bei kleinerem Stand) */
  async restore(b: Backup, mode: 'merge' | 'replace') {
    await this.snapshotBeforeRestore();
    const r = await importAll(b, mode);
    // zusammengeführte Lernobjekte aus allen Antworten neu berechnen (konsistent, unabhängig von der Reihenfolge)
    if (mode === 'merge' && r.affectedItems.length) await reconcileItems(r.affectedItems);
    this.state.allowShrinkOnce = true;
    this.state.blocked = undefined;
    // nach dem Übernehmen prüfen, ob die verknüpfte Datei noch Antworten enthält, die fehlen
    if (this.state.external.hold) {
      const h = await this.getHandle();
      this.state.external.hold = h ? await missingInCurrent(h) : undefined;
    }
    await this.save();
    await this.run({ force: true });
  }
}

// ------------------------------------------------------------ Prüfen und Vergleichen vor der Wiederherstellung

export interface RestorePreview {
  backup: Backup;
  integrity: 'ok' | 'ungeprueft' | 'beschaedigt';
  exportedAt: Date;
  counts: BackupCounts;
  current: BackupCounts;
  /** Antworten, die nur im aktuellen Stand vorhanden sind (gingen beim Ersetzen verloren) */
  onlyCurrent: number;
  /** Antworten, die nur in der Sicherung vorhanden sind (kommen hinzu) */
  onlyBackup: number;
  newestCurrent: number | null;
  newestBackup: number | null;
}

/** Datei lesen, prüfen und mit dem aktuellen Stand vergleichen (ändert nichts) */
export async function previewRestore(text: string): Promise<RestorePreview> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Die Datei ist keine gültige Sicherung (kein lesbares JSON – eventuell unvollständig).');
  }
  validateBackup(raw);
  const integrity = await verifyBackup(raw);
  if (integrity === 'beschaedigt') throw new Error('Die Sicherung ist beschädigt (Prüfsumme stimmt nicht). Bitte eine andere Sicherung wählen.');
  const backup = migrateBackup(raw);
  const cur = await allAttemptsRaw();
  const curKeys = new Set(cur.map(attemptKey));
  const bKeys = new Set(backup.attempts.map(attemptKey));
  const current = await currentCounts();
  return {
    backup,
    integrity,
    exportedAt: new Date(backup.exportedAt),
    counts: backup.counts!,
    current,
    // genau das, was beim Zusammenführen hinzukäme (eindeutige Antworten) bzw. beim Ersetzen verloren ginge
    onlyCurrent: cur.filter((a) => !bKeys.has(attemptKey(a))).length,
    onlyBackup: [...bKeys].filter((k) => !curKeys.has(k)).length,
    newestCurrent: cur.length ? Math.max(...cur.map((a) => a.ts)) : null,
    newestBackup: backup.attempts.length ? Math.max(...backup.attempts.map((a) => a.ts)) : null,
  };
}

export async function currentCounts(): Promise<BackupCounts> {
  const b = await exportAll();
  return b.counts!;
}

/** Gemeinsamer Sicherungsdienst der App */
export const backupManager = new BackupManager();
