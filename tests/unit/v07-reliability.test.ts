import 'fake-indexeddb/auto';
import fs from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { addAttempt, allAttemptsRaw, allItems, clearAll, exportAll, getItem, importAll, kvGet, kvSet, putItem, recordAtomic, type Backup } from '../../src/storage/db';
import { persistAnswer } from '../../src/learning/answerQueue';
import { recordAnswer, reconcileItems } from '../../src/learning/service';
import { BackupManager, memoryTarget, previewRestore } from '../../src/storage/backup';
import { newItem } from '../../src/learning/srs';
import { TaskFactory, TASK_LABEL, type TaskType } from '../../src/tasks/networkTasks';
import { buildAreaFilter } from '../../src/data/areas';

const base = { kind: 'street' as const, module: 'quiz' as const, ms: 4000 };
const answer = (id: string, score: number, ts: number, dedupeKey?: string) => recordAnswer({ ...base, id: `street:${id}`, ref: id, label: id, score, ts, dedupeKey });

describe('Antworten zuverlässig verbuchen', () => {
  beforeEach(async () => {
    await clearAll();
  });
  it('atomar: Lernobjekt und Lernereignis gemeinsam, Antwortschlüssel verhindert Doppelung', async () => {
    const r1 = await recordAtomic('street:x', () => newItem('street:x', 'street', 'x', 'X', undefined, 1), { ts: 1, kind: 'street', itemId: 'street:x', module: 'quiz', score: 1, ms: 1000, detail: { dedupeKey: 'k1' } }, 'k1');
    const r2 = await recordAtomic('street:x', () => newItem('street:x', 'street', 'x', 'X', undefined, 2), { ts: 2, kind: 'street', itemId: 'street:x', module: 'quiz', score: 0, ms: 1000, detail: { dedupeKey: 'k1' } }, 'k1');
    expect(r1.duplicate).toBe(false);
    expect(r2.duplicate).toBe(true);
    expect((await allAttemptsRaw()).length).toBe(1);
    expect(await getItem('street:x')).toBeTruthy();
  });
  it('Speichern im Hintergrund: mehrfaches Nachtragen derselben Antwort zählt einmal', async () => {
    const args = { ...base, id: 'street:y', ref: 'y', label: 'Y', score: 1, ts: 1000, dedupeKey: 'run:0:q1' };
    await Promise.all([persistAnswer(args), persistAnswer(args), persistAnswer(args)]);
    expect((await allAttemptsRaw()).length).toBe(1);
    expect((await getItem('street:y'))?.attempts).toBe(1);
  });
});

describe('Alte Sicherungskopien bleiben voll verwendbar', () => {
  beforeEach(async () => {
    await clearAll();
  });
  const demo = () => JSON.parse(fs.readFileSync('tests/fixtures/demo-backup.json', 'utf8')) as Backup;

  it('Format 1 (bis v0.4) wird erkannt, geprüft und eingelesen', async () => {
    const p = await previewRestore(JSON.stringify(demo()));
    expect(p.integrity).toBe('ungeprueft');
    expect(p.onlyBackup).toBeGreaterThan(0);
    const r = await importAll(p.backup, 'merge');
    expect(r.addedAttempts).toBe(p.onlyBackup);
  });

  it('Zusammenführen ist wiederholbar (keine Doppelungen) und überschreibt nichts Neueres', async () => {
    // aktueller Stand: eigene Einstellungen, ein eigenes Gebiet, neuere Antworten
    await kvSet('settings', { areaKey: 'a:mein', undoDelay: 4000 });
    await kvSet('areas', [{ id: 'mein', name: 'Mein Gebiet', districts: ['Mitte'], polygons: [] }]);
    const now = Date.now();
    await answer('achenkamp@52.047,8.557', 1, now - 1000);
    const old = demo();
    old.kv = { ...old.kv, settings: { areaKey: '', undoDelay: 0 }, areas: [{ id: 'alt', name: 'Altes Gebiet', districts: ['Brackwede'], polygons: [] }] };
    const m = new BackupManager(memoryTarget(), async () => null);
    await m.restore(old, 'merge');
    const n1 = (await allAttemptsRaw()).length;
    await m.restore(old, 'merge');
    expect((await allAttemptsRaw()).length).toBe(n1); // zweites Mal: nichts doppelt
    expect(await kvGet('settings', null)).toEqual({ areaKey: 'a:mein', undoDelay: 4000 }); // Einstellungen bleiben
    const areas = await kvGet<{ id: string }[]>('areas', []);
    expect(areas.map((a) => a.id).sort()).toEqual(['alt', 'mein']); // Gebiete vereinigt
    // Lernobjekt aus beiden Ständen: Anzahl Antworten = alle Antworten (aus Sicherung + neu)
    const id = 'street:achenkamp@52.047,8.557';
    const all = (await allAttemptsRaw()).filter((a) => a.itemId === id);
    expect((await getItem(id))?.attempts).toBe(all.length);
    expect(all.length).toBeGreaterThan(1);
  });

  it('Lernobjekte nach dem Zusammenführen aus allen Antworten neu berechnet', async () => {
    await putItem({ ...newItem('street:z', 'street', 'z', 'Z', undefined, 1), attempts: 1, correct: 1 });
    for (let k = 0; k < 4; k++) await addAttempt({ ts: 1000 + k, kind: 'street', itemId: 'street:z', module: 'quiz', score: k % 2, ms: 3000 });
    expect(await reconcileItems(['street:z'])).toBe(1);
    const it = await getItem('street:z');
    expect(it?.attempts).toBe(4);
    expect(it?.correct).toBe(2);
  });

  it('eine aktuelle Sicherung (Format 2) enthält alles und lässt sich unverändert wieder einlesen', async () => {
    await answer('aachener-strasse@51.983,8.486', 1, Date.now());
    const b = await exportAll();
    expect(b.version).toBe(2);
    const p = await previewRestore(JSON.stringify(b));
    expect(p.integrity).toBe('ok');
    expect(p.onlyBackup).toBe(0);
    expect((await allItems()).length).toBe(1);
  });
});

describe('Kreuzungstraining startet immer', () => {
  it('ein Fehler in einer einzelnen Aufgabe verhindert den Start nicht', () => {
    const ds = realDataset();
    const f = new TaskFactory(ds, seeded(3));
    // eine Aufgabenart wirft (z. B. ungewöhnliche Geodaten) – die übrigen werden trotzdem gestellt
    (f as unknown as { kreuzt: () => never }).kreuzt = () => {
      throw new Error('Testfehler');
    };
    const errors: string[] = [];
    const t = f.generate({ count: 10, types: Object.keys(TASK_LABEL) as TaskType[], dueKeys: ['relation:hinaus:unbekannt', 'intersection:gibtsnicht', 'relation:kreuzt:aachener-strasse@51.983,8.486'], onError: (w) => errors.push(w) });
    expect(t.length).toBeGreaterThan(5);
    expect(errors.length).toBeGreaterThan(0);
  });
  it('fällige Wiederholungen außerhalb des Gebiets werden günstig übersprungen', () => {
    const ds = realDataset();
    const mitte = buildAreaFilter(ds, { name: 'Mitte', districts: ['Mitte'], polygons: [] }, 'd:Mitte');
    const outside = ds.streets.filter((s) => !mitte.hasStreet(s)).slice(0, 3000).map((s) => `relation:nahe:${s.id}`);
    const t0 = Date.now();
    const t = new TaskFactory(ds, seeded(5)).generate({ count: 8, area: mitte, dueKeys: outside });
    expect(t.length).toBeGreaterThan(0);
    expect(Date.now() - t0).toBeLessThan(3000);
    for (const task of t) expect(new TaskFactory(ds).setScope(mitte).taskInScope(task)).toBe(true);
  });
});
