import 'fake-indexeddb/auto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { realDataset } from './helpers';
import { computeStreak, STREAK_MIN } from '../../src/stats/streak';
import { tipUsage } from '../../src/stats/stats';
import { refsFit, wellFormed, type SessionSnapshot } from '../../src/learning/sessionStore';
import { allAttemptsRaw, clearAll, type Attempt } from '../../src/storage/db';
import { flushOutbox, persistAnswer } from '../../src/learning/answerQueue';
import { BackupManager, looksLikeBackup, memoryTarget } from '../../src/storage/backup';
import { recordAnswer } from '../../src/learning/service';

// Kalendertage in mitteleuropäischer Zeit (Sommerzeit-Test)
process.env.TZ = 'Europe/Berlin';

// einfacher localStorage für Node (Ausgangskorb, Spiegel der Zwischenstände)
beforeAll(() => {
  const m = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  } as Storage;
});

const at = (y: number, mo: number, d: number, h = 10) => new Date(y, mo - 1, d, h).getTime();
const quiz = (ts: number, n = STREAK_MIN): Pick<Attempt, 'ts' | 'module'>[] => Array.from({ length: n }, (_, i) => ({ ts: ts + i * 1000, module: 'quiz' as const }));

describe('Trainingsserie (Flamme)', () => {
  it('zählt aufeinanderfolgende Kalendertage mit echtem Training; heute darf noch offen sein', () => {
    const now = at(2026, 6, 10, 9);
    const a = [...quiz(at(2026, 6, 7)), ...quiz(at(2026, 6, 8)), ...quiz(at(2026, 6, 9))];
    const s = computeStreak(a, now);
    expect(s.current).toBe(3);
    expect(s.todayDone).toBe(false);
    expect(s.need).toBe(STREAK_MIN);
    // heute geschafft: 4 Tage
    expect(computeStreak([...a, ...quiz(at(2026, 6, 10, 8))], now).current).toBe(4);
  });
  it('mehrere Trainings am selben Tag zählen einmal; zu wenige Antworten zählen nicht', () => {
    const now = at(2026, 6, 10, 20);
    const a = [...quiz(at(2026, 6, 10, 7)), ...quiz(at(2026, 6, 10, 12)), ...quiz(at(2026, 6, 10, 19))];
    expect(computeStreak(a, now).current).toBe(1);
    expect(computeStreak(quiz(at(2026, 6, 10, 7), STREAK_MIN - 1), now).current).toBe(0);
  });
  it('ein ausgelassener Tag beendet die Serie; der Rekord bleibt', () => {
    const now = at(2026, 6, 10, 12);
    const a = [...quiz(at(2026, 6, 1)), ...quiz(at(2026, 6, 2)), ...quiz(at(2026, 6, 3)), ...quiz(at(2026, 6, 5)), ...quiz(at(2026, 6, 9))];
    const s = computeStreak(a, now);
    expect(s.current).toBe(1); // nur gestern
    expect(s.best).toBe(3);
    // vorgestern zuletzt trainiert → Serie 0
    expect(computeStreak(quiz(at(2026, 6, 8)), now).current).toBe(0);
  });
  it('Routen/Simulation zählen dreifach (2 Routen = genug)', () => {
    const now = at(2026, 6, 10, 20);
    expect(computeStreak([{ ts: at(2026, 6, 10, 9), module: 'route' }, { ts: at(2026, 6, 10, 10), module: 'simulation' }], now).todayDone).toBe(true);
  });
  it('Zeitumstellung (Sommerzeit) unterbricht nichts', () => {
    // Ende März: Umstellung auf Sommerzeit (in Mitteleuropa)
    const now = at(2026, 3, 31, 0) + 30 * 60000;
    const a = [27, 28, 29, 30].flatMap((d) => quiz(at(2026, 3, d, 0) + 40 * 60000));
    expect(computeStreak(a, now).current).toBe(4);
  });
});

describe('Zwischenstände prüfen', () => {
  const ds = realDataset();
  const snap = (over: Partial<SessionSnapshot> = {}): SessionSnapshot => ({ v: 1, id: 'x', data: ds.meta.builtAt, createdAt: 1, updatedAt: 2, status: 'laufend', areaKey: '', areaName: '', goal: '', steps: [], i: 0, results: [], stepState: {}, ...over });
  it('erkennt unvollständige/beschädigte Zwischenstände', () => {
    expect(wellFormed(snap())).toBe(true);
    expect(wellFormed({ v: 1, id: 'x' })).toBe(false);
    expect(wellFormed({ ...snap(), steps: 'x' })).toBe(false);
    expect(wellFormed({ ...snap(), status: 'irgendwas' })).toBe(false);
    expect(wellFormed(null)).toBe(false);
    expect(wellFormed(5)).toBe(false);
  });
  it('Verweise müssen zum Datensatz passen', () => {
    expect(refsFit({ a: [{ $s: 0 }, { $e: 1 }] }, ds)).toBe(true);
    expect(refsFit({ a: [{ $s: ds.streets.length + 5 }] }, ds)).toBe(false);
    expect(refsFit({ deep: { list: [{ $e: -1 }] } }, ds)).toBe(false);
  });
});

describe('Antworten: erst vormerken, dann speichern (keine Lücke beim Verlassen der Seite)', () => {
  beforeEach(async () => {
    await clearAll();
    localStorage.clear();
  });
  const base = { kind: 'street' as const, module: 'quiz' as const, ms: 3000, id: 'street:w', ref: 'w', label: 'W', score: 1 };
  it('die Antwort steht sofort im Ausgangskorb und verschwindet nach dem Speichern', async () => {
    const p = persistAnswer({ ...base, ts: 1000, dedupeKey: 'k-a' });
    expect(JSON.parse(localStorage.getItem('bisim-outbox')!)).toHaveLength(1);
    await p;
    expect(localStorage.getItem('bisim-outbox')).toBeNull();
    expect((await allAttemptsRaw()).length).toBe(1);
  });
  it('Seite während des Speicherns verlassen: beim nächsten Start nachgetragen – genau einmal', async () => {
    // Antwort war schon gespeichert, nur das Austragen fehlte (ungünstigster Moment) + eine noch nicht gespeicherte
    await recordAnswer({ ...base, ts: 2000, dedupeKey: 'k-b' });
    localStorage.setItem('bisim-outbox', JSON.stringify([{ ...base, ts: 2000, dedupeKey: 'k-b' }, { ...base, id: 'street:v', ref: 'v', label: 'V', ts: 3000, dedupeKey: 'k-c' }]));
    const r = await flushOutbox();
    expect(r.saved).toBe(2);
    expect(r.left).toBe(0);
    expect((await allAttemptsRaw()).length).toBe(2);
    await flushOutbox();
    expect((await allAttemptsRaw()).length).toBe(2);
  });
});

describe('Statistik: sicher / mit Hilfe / unbekannt / falsch', () => {
  it('trennt die Ergebnisarten und zählt Tipps', () => {
    const now = Date.now();
    const a = (score: number, detail?: Record<string, unknown>): Attempt => ({ ts: now - 1000, kind: 'street', itemId: 's', module: 'quiz', score, ms: 1000, detail });
    const rows = tipUsage([a(1), a(0.9, { tipCost: 0.2, tips: ['a', 'b'] }), a(0, { giveUp: 'unbekannt', marked: 'lang' }), a(0, { giveUp: 'abruf' }), a(0.3), a(0.5, { tipCost: 0.1, tips: ['a'] })], 30, now);
    expect(rows[0]).toMatchObject({ total: 6, selfOk: 1, tipOk: 1, giveUp: 2, marked: 1, wrong: 2, tipped: 2, tipsUsed: 3 });
  });
});

describe('Verknüpfte Sicherungsdatei prüfen', () => {
  const handle = (file: () => Promise<string>, writes: string[]) =>
    ({
      name: 'sicherung.json',
      queryPermission: async () => 'granted',
      getFile: async () => ({ text: file }),
      createWritable: async () => ({ write: async (t: string) => void writes.push(t), close: async () => {} }),
    }) as unknown as FileSystemFileHandle;
  beforeEach(async () => {
    await clearAll();
  });
  it('erkennt gelöschte und ungültige Dateien; eine ungültige Datei wird nie überschrieben', async () => {
    expect(looksLikeBackup(JSON.stringify({ version: 2, attempts: [], items: [] }))).toBe(true);
    expect(looksLikeBackup('kein json')).toBe(false);
    expect(looksLikeBackup(JSON.stringify({ foo: 1 }))).toBe(false);
    const writes: string[] = [];
    let content: () => Promise<string> = async () => {
      throw new Error('NotFoundError');
    };
    const m = new BackupManager(memoryTarget(), async () => handle(() => content(), writes));
    m.state.external = { name: 'sicherung.json', permission: 'granted' };
    expect(await m.checkExternal()).toBe('missing');
    expect(m.state.external.problem).toBe('missing');
    content = async () => 'kein json';
    expect(await m.checkExternal()).toBe('invalid');
    await recordAnswer({ kind: 'street', module: 'quiz', ms: 1, id: 'street:z', ref: 'z', label: 'Z', score: 1 });
    await m.run({ force: true });
    expect(writes).toHaveLength(0);
    content = async () => '';
    expect(await m.checkExternal()).toBe('ok');
    expect(m.state.external.problem).toBeUndefined();
    await m.run({ force: true });
    expect(writes.length).toBeGreaterThan(0);
    m.stop();
  });
});
