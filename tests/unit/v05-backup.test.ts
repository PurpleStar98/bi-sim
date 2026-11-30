import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addAttempt, allAttemptsRaw, clearAll, exportAll, importAll, kvGet, kvSet, migrateBackup, onDataWrite, verifyBackup, type Backup } from '../../src/storage/db';
import { BACKUP_FILE, BackupManager, isSuspiciousShrink, memoryTarget, previewRestore } from '../../src/storage/backup';
import { recordAnswer } from '../../src/learning/service';

const managers: InstanceType<typeof BackupManager>[] = [];
afterEach(() => {
  while (managers.length) managers.pop()!.stop();
});
const mk = (...a: ConstructorParameters<typeof BackupManager>) => {
  const m = new BackupManager(...a);
  managers.push(m);
  return m;
};
const answer = (i: number, ts = Date.now()) => addAttempt({ ts: ts + i, kind: 'street', itemId: `street:s${i % 7}`, module: 'quiz', score: (i % 3) / 2, ms: 1000 });

/** Nachbildung eines FileSystemFileHandle */
function fakeHandle(perm: 'granted' | 'prompt' = 'granted') {
  const h = {
    name: 'bi-sim-sicherung.json',
    content: '' as string,
    perm,
    writes: 0,
    async queryPermission() {
      return h.perm;
    },
    async requestPermission() {
      h.perm = 'granted';
      return h.perm;
    },
    async createWritable() {
      let buf = '';
      return {
        async write(t: string) {
          buf += t;
        },
        async close() {
          h.content = buf;
          h.writes++;
        },
      };
    },
    async getFile() {
      return { text: async () => h.content };
    },
  };
  return h;
}

describe('Sicherungsdatei: Vollständigkeit, Prüfsumme, Migration', () => {
  beforeEach(async () => {
    await clearAll();
  });
  it('enthält alle Daten, aber keine gerätebezogenen Angaben; Prüfsumme erkennt Beschädigung', async () => {
    await recordAnswer({ id: 'street:a', kind: 'street', ref: 'a', label: 'A', module: 'quiz', score: 1, ms: 1000 });
    await kvSet('settings', { theme: 'dark' });
    await kvSet('areas', [{ id: 'x' }]);
    await kvSet('backupState', { internal: {}, external: {} });
    await kvSet('lastBackup', 1);
    const b = await exportAll();
    expect(b.version).toBe(2);
    expect(b.counts).toEqual({ items: 1, attempts: 1, sessions: 0, kv: 2 });
    expect(Object.keys(b.kv).sort()).toEqual(['areas', 'settings']);
    expect(await verifyBackup(b)).toBe('ok');
    const tampered = JSON.parse(JSON.stringify(b)) as Backup;
    tampered.attempts[0].score = 0.5;
    expect(await verifyBackup(tampered)).toBe('beschaedigt');
    // JSON-Umweg (Datei) verändert die Prüfsumme nicht
    expect(await verifyBackup(JSON.parse(JSON.stringify(b)))).toBe('ok');
  });
  it('ältere Sicherungen (Format 1) werden übernommen, neuere abgelehnt', () => {
    const v1 = { format: 'bi-sim-backup', version: 1, exportedAt: '2026-01-01', items: [], attempts: [{ ts: 1 }], sessions: [], kv: {} } as unknown as Backup;
    expect(migrateBackup(v1).counts?.attempts).toBe(1);
    expect(() => migrateBackup({ ...v1, version: 99 })).toThrow(/neueren/);
  });
  it('Änderungen werden gemeldet, gerätebezogene Schlüssel nicht', async () => {
    const seen: string[] = [];
    const off = onDataWrite((w) => seen.push(w));
    await answer(1);
    await kvSet('settings', {});
    await kvSet('backupState', {});
    off();
    expect(seen).toEqual(['attempts', 'kv:settings']);
  });
});

describe('Automatische Sicherung', () => {
  beforeEach(async () => {
    await clearAll();
  });
  it('schreibt Gerätesicherung (mit Vorgänger) und externe Datei; überschreibt immer dieselbe Datei', async () => {
    const mem = memoryTarget();
    const h = fakeHandle();
    const m = mk(mem, async () => h as unknown as FileSystemFileHandle);
    await m.start();
    for (let i = 0; i < 5; i++) await answer(i);
    await m.run();
    expect(JSON.parse(mem.files.get(BACKUP_FILE)!).counts.attempts).toBe(5);
    expect(JSON.parse(h.content).counts.attempts).toBe(5);
    await answer(10);
    await m.run();
    expect(JSON.parse(mem.files.get(BACKUP_FILE)!).counts.attempts).toBe(6);
    expect(JSON.parse(mem.files.get('bi-sim-sicherung.prev.json')!).counts.attempts).toBe(5);
    expect(h.writes).toBe(2); // dieselbe Datei, überschrieben
    // unveränderter Stand: nichts neu schreiben, Vorgängerversion bleibt die echte Vorversion
    await m.run();
    await m.run();
    expect(h.writes).toBe(2);
    expect(JSON.parse(mem.files.get('bi-sim-sicherung.prev.json')!).counts.attempts).toBe(5);
    expect(m.state.internal.at).toBeGreaterThan(0);
    expect(m.state.external.at).toBeGreaterThan(0);
    expect((await kvGet<{ internal: { counts: { attempts: number } } }>('backupState', null as never)).internal.counts.attempts).toBe(6);
  });
  it('ohne Freigabe wird die externe Datei nicht beschrieben, sondern auf Freigabe gewartet', async () => {
    const mem = memoryTarget();
    const h = fakeHandle('prompt');
    const m = mk(mem, async () => h as unknown as FileSystemFileHandle);
    await m.start();
    await answer(1);
    await m.run();
    expect(h.writes).toBe(0);
    expect(m.state.external.permission).toBe('prompt');
    expect(await m.resumeExternal()).toBe(true);
    expect(h.writes).toBe(1);
  });
  it('vorhandene Sicherungsdatei mit fehlenden Antworten wird beim Verknüpfen nicht überschrieben', async () => {
    // Datei stammt z. B. von vor dem Löschen der Browserdaten
    for (let i = 0; i < 30; i++) await answer(i, Date.now() - 86400000);
    const old = JSON.stringify(await exportAll());
    await clearAll();
    await answer(100);
    class Handle {
      name = 'bi-sim-sicherung.json';
      content = old;
      writes = 0;
      async queryPermission() {
        return 'granted';
      }
      async getFile() {
        const c = this.content;
        return { text: async () => c };
      }
      async createWritable() {
        let buf = '';
        return {
          write: async (t: string) => {
            buf += t;
          },
          close: async () => {
            this.content = buf;
            this.writes++;
          },
        };
      }
    }
    const h = new Handle();
    const g = globalThis as unknown as { window?: unknown };
    g.window = { showSaveFilePicker: async () => h };
    try {
      const m = mk(memoryTarget(), async () => h as unknown as FileSystemFileHandle);
      await m.start();
      expect(await m.chooseExternal()).toBe('existing');
      expect(m.state.external.hold?.attempts).toBe(30);
      await m.run();
      expect(h.writes).toBe(0);
      expect(h.content).toBe(old);
      // übernehmen (zusammenführen) → danach wird die Datei automatisch weitergeführt
      await m.restore((await previewRestore(h.content)).backup, 'merge');
      expect(m.state.external.hold).toBeUndefined();
      expect(JSON.parse(h.content).counts.attempts).toBe(31);
    } finally {
      delete g.window;
    }
  });
  it('Schrumpfschutz: deutlich kleinerer Stand überschreibt keine gute Sicherung', async () => {
    const mem = memoryTarget();
    const m = mk(mem, async () => null);
    await m.start();
    for (let i = 0; i < 40; i++) await answer(i);
    await m.run();
    // Datenverlust simulieren
    await clearAll();
    await answer(1);
    await m.run();
    expect(m.state.blocked?.saved.attempts).toBe(40);
    expect(JSON.parse(mem.files.get(BACKUP_FILE)!).counts.attempts).toBe(40); // unverändert
    expect(isSuspiciousShrink({ items: 0, attempts: 40, sessions: 0, kv: 0 }, { items: 0, attempts: 30, sessions: 0, kv: 0 })).toBe(false);
    // bewusst akzeptieren
    await m.acceptShrink();
    expect(JSON.parse(mem.files.get(BACKUP_FILE)!).counts.attempts).toBe(1);
  });
  it('Schrumpfschutz greift auch ohne gespeicherten Zustand (liest die vorhandene Gerätesicherung)', async () => {
    const mem = memoryTarget();
    const m1 = mk(mem, async () => null);
    await m1.start();
    for (let i = 0; i < 30; i++) await answer(i);
    await m1.run();
    await clearAll(); // löscht auch den Zustand der Sicherung
    await answer(1);
    const m2 = mk(mem, async () => null);
    await m2.start();
    await m2.run();
    expect(m2.state.blocked).toBeTruthy();
    expect(JSON.parse(mem.files.get(BACKUP_FILE)!).counts.attempts).toBe(30);
  });
  it('„Alles löschen“ legt eine Rückfallkopie an und erlaubt danach das Verkleinern', async () => {
    const mem = memoryTarget();
    const m = mk(mem, async () => null);
    await m.start();
    for (let i = 0; i < 25; i++) await answer(i);
    await m.run();
    await m.clearAllSafely();
    await answer(1);
    await m.run();
    expect(m.state.blocked).toBeFalsy();
    expect(JSON.parse((await m.readInternal('beforeRestore'))!).counts.attempts).toBe(25);
  });
});

describe('Wiederherstellung', () => {
  beforeEach(async () => {
    await clearAll();
  });
  it('Vorschau vergleicht und warnt vor Verlust; Zusammenführen ohne Duplikate', async () => {
    for (let i = 0; i < 10; i++) await answer(i, 1000);
    const text = JSON.stringify(await exportAll());
    for (let i = 10; i < 13; i++) await answer(i, 1000);
    const p = await previewRestore(text);
    expect(p.integrity).toBe('ok');
    expect(p.counts.attempts).toBe(10);
    expect(p.current.attempts).toBe(13);
    expect(p.onlyCurrent).toBe(3);
    expect(p.onlyBackup).toBe(0);
    const mem = memoryTarget();
    const m = mk(mem, async () => null);
    await m.start();
    await m.restore(p.backup, 'merge');
    expect(await allAttemptsRaw()).toHaveLength(13);
    // Rückfallkopie des Stands vor der Wiederherstellung
    expect(JSON.parse((await m.readInternal('beforeRestore'))!).counts.attempts).toBe(13);
  });
  it('Ersetzen übernimmt die Sicherung, behält aber gerätebezogene Angaben', async () => {
    for (let i = 0; i < 4; i++) await answer(i, 5000);
    const b = await exportAll();
    await answer(99, 9000);
    await kvSet('backupState', { internal: { at: 5 }, external: {} });
    await importAll(b, 'replace');
    expect(await allAttemptsRaw()).toHaveLength(4);
    expect(await kvGet('backupState', null)).toEqual({ internal: { at: 5 }, external: {} });
  });
  it('beschädigte oder unvollständige Dateien werden abgelehnt, bevor etwas geändert wird', async () => {
    await answer(1);
    const b = JSON.parse(JSON.stringify(await exportAll())) as Backup;
    b.attempts[0].score = 0.123;
    await expect(previewRestore(JSON.stringify(b))).rejects.toThrow(/beschädigt/);
    await expect(previewRestore('{"format":"bi-sim-backup","version":2,"items":[')).rejects.toThrow(/kein lesbares JSON/);
    await expect(previewRestore('{"format":"etwas anderes"}')).rejects.toThrow(/keine BI-SIM-Sicherung/);
    expect(await allAttemptsRaw()).toHaveLength(1);
  });
});
