import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { planDaily } from '../../src/learning/planner';
import { buildKnowledge } from '../../src/stats/knowledge';
import { dehydrate, flushSession, loadSession, rehydrate, resetSessionCache, restoreSteps, saveSession, serializeSteps, type SessionSnapshot } from '../../src/learning/sessionStore';
import { recordAnswer } from '../../src/learning/service';
import { allAttemptsRaw, clearAll, kvGet, kvSet } from '../../src/storage/db';
import { buildAreaFilter } from '../../src/data/areas';
import { pickSimStart } from '../../src/tasks/routeTasks';

const ds = realDataset();

describe('Tagestraining: Zwischenstand speicherbar und wiederherstellbar', () => {
  it('Plan übersteht Speichern/Laden unverändert (dieselben Straßen-Objekte, dieselben Aufgaben)', () => {
    const area = buildAreaFilter(ds, { name: 'Mitte', districts: ['Mitte'], polygons: [] }, 'd:Mitte');
    const plan = planDaily({ ds, items: [], model: buildKnowledge(ds, [], []), area, minutes: 15, rng: seeded(3) });
    expect(plan.steps.length).toBeGreaterThan(0);
    const stored = JSON.parse(JSON.stringify(serializeSteps(plan, ds))); // wie in IndexedDB: reine Daten
    const back = restoreSteps(stored, ds, area);
    expect(back.length).toBe(plan.steps.length);
    back.forEach((s, k) => {
      const o = plan.steps[k];
      expect(s.kind).toBe(o.kind);
      expect(s.title).toBe(o.title);
      if (o.streets) o.streets.forEach((st, j) => expect(s.streets![j]).toBe(st)); // identische Objekte
      if (o.tasks) expect(s.tasks).toEqual(o.tasks);
      if (o.task) expect(s.task).toEqual(o.task);
      expect(s.area ?? null).toBe(o.area ? area : null);
    });
    // klein genug für häufiges Speichern
    expect(JSON.stringify(stored).length).toBeLessThan(200_000);
  });

  it('Verweise auf Straßen und Kanten im Schrittzustand (z. B. Startort der Simulation) werden aufgelöst', () => {
    const start = pickSimStart(ds, { area: buildAreaFilter(ds, { name: 'Mitte', districts: ['Mitte'], polygons: [] }, 'd:Mitte'), rng: seeded(5) })!;
    const state = { 'pos.start': start, 'series.entries': [{ value: 'Testweg', res: { score: 1 } }, {}], seen: new Set([1, 2]) };
    const back = rehydrate<typeof state>(JSON.parse(JSON.stringify(dehydrate(state, ds))), ds);
    expect(back['pos.start'].street).toBe(start.street);
    expect(back['pos.start'].edge).toBe(start.edge);
    expect(back['pos.start'].point).toEqual(start.point);
    expect(back['series.entries']).toEqual(state['series.entries']);
    expect([...back.seen]).toEqual([1, 2]);
  });
});

describe('Keine doppelten Lernereignisse bei Wiederaufnahme', () => {
  beforeEach(async () => {
    await clearAll();
  });
  const base = { id: 'street:test', kind: 'street' as const, ref: 'test', label: 'Teststraße', module: 'quiz' as const, ms: 3000 };
  it('gleicher Antwortschlüssel → nur einmal verbucht; Lernstand unverändert', async () => {
    const a = await recordAnswer({ ...base, score: 1, dedupeKey: 'abc:0:q1' });
    const b = await recordAnswer({ ...base, score: 0, dedupeKey: 'abc:0:q1' });
    expect((await allAttemptsRaw()).length).toBe(1);
    expect(b.attempts).toBe(a.attempts);
    expect(b.correct).toBe(1);
    await recordAnswer({ ...base, score: 1, dedupeKey: 'abc:0:q2' });
    await recordAnswer({ ...base, score: 1 });
    expect((await allAttemptsRaw()).length).toBe(3);
    expect((await allAttemptsRaw())[0].detail?.dedupeKey).toBe('abc:0:q1');
  });
});

describe('Zwischenstand in der Datenbank', () => {
  it('wird gespeichert und nach einem Neustart gelesen', async () => {
    await clearAll();
    resetSessionCache();
    const snap: SessionSnapshot = { v: 1, id: 'x1', data: ds.meta.builtAt, createdAt: 1, updatedAt: 1, status: 'laufend', areaKey: '', areaName: 'Ganz Bielefeld', goal: 'Ziel', steps: [], i: 2, results: [{ title: 'A', score: 0.5 }], stepState: { 'series.idx': 3 } };
    saveSession(snap);
    await flushSession();
    expect((await kvGet<SessionSnapshot | null>('run:daily', null))?.i).toBe(2);
    resetSessionCache(); // wie ein Neuladen der App
    const back = await loadSession();
    expect(back?.status).toBe('laufend');
    expect(back?.stepState).toEqual({ 'series.idx': 3 });
    expect(back?.results).toEqual([{ title: 'A', score: 0.5 }]);
  });

  it('Zwischenstand aus v0.6 (Schlüssel „dailySession“) wird übernommen', async () => {
    await clearAll();
    resetSessionCache();
    const old: SessionSnapshot = { v: 1, id: 'alt', data: ds.meta.builtAt, createdAt: 1, updatedAt: Date.now(), status: 'laufend', areaKey: '', areaName: 'Ganz Bielefeld', goal: 'Ziel', steps: [{}], i: 0, results: [], stepState: { 'series.idx': 1 } };
    await kvSet('dailySession', old);
    const back = await loadSession();
    expect(back?.id).toBe('alt');
    expect(back?.stepState).toEqual({ 'series.idx': 1 });
  });
});
