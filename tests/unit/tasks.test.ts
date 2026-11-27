import { describe, expect, it } from 'vitest';
import { TaskFactory, type ChoiceTask } from '../../src/tasks/networkTasks';
import { nextCrossing, pickSimStart } from '../../src/tasks/routeTasks';
import { realDataset, seeded } from './helpers';

const ds = realDataset();

describe('Kreuzungs- und Zusammenhangsaufgaben', () => {
  const f = new TaskFactory(ds, seeded(42));
  const tasks = f.generate({ count: 120, difficulty: 3 });
  it('erzeugt alle Aufgabentypen', () => {
    const types = new Set(tasks.map((t) => t.type));
    expect(types.size).toBeGreaterThanOrEqual(6);
  });
  it('hat genau eine richtige Antwort und eindeutige Optionen', () => {
    for (const t of tasks.filter((x): x is ChoiceTask => x.mode === 'choice')) {
      expect(t.options.filter((o) => o.correct).length).toBe(1);
      expect(new Set(t.options.map((o) => o.label)).size).toBe(t.options.length);
    }
  });
  it('"kreuzt": falsche Optionen berühren die Straße wirklich nicht', () => {
    for (const t of tasks.filter((x): x is ChoiceTask => x.type === 'kreuzt')) {
      const s = t.focusStreets[0];
      const touching = new Set(ds.intersections.filter((i) => i.s.includes(s)).flatMap((i) => i.s.map((x) => ds.streets[x].name)));
      for (const o of t.options) expect(touching.has(o.label)).toBe(o.correct);
    }
  });
  it('"lage": die richtige Straße liegt vollständig in der genannten Richtung', () => {
    for (const t of tasks.filter((x): x is ChoiceTask => x.type === 'lage')) {
      const base = ds.streets[t.revealStreets[0]];
      const c = ds.streets[t.options.find((o) => o.correct)!.streets![0]];
      if (t.question.includes('nördlich')) expect(c.bbox[1]).toBeGreaterThan(base.bbox[3]);
      if (t.question.includes('südlich')) expect(c.bbox[3]).toBeLessThan(base.bbox[1]);
      if (t.question.includes('östlich')) expect(c.bbox[0]).toBeGreaterThan(base.bbox[2]);
      if (t.question.includes('westlich')) expect(c.bbox[2]).toBeLessThan(base.bbox[0]);
    }
  });
  it('lässt sich aus dem Lernobjekt-Schlüssel wiederherstellen', () => {
    for (const t of tasks.slice(0, 40)) {
      const r = f.fromKey(t.key);
      expect(r, t.key).not.toBeNull();
      expect(r!.key).toBe(t.key);
    }
  });
});

describe('Simulation', () => {
  it('wählt abwechslungsreiche Startpunkte und findet die nächste Querstraße', () => {
    const rng = seeded(9);
    const avoid: [number, number][] = [];
    let found = 0;
    for (let i = 0; i < 20; i++) {
      const s = pickSimStart(ds, { avoid, rng })!;
      expect(s).not.toBeNull();
      avoid.push(s.point);
      const n = nextCrossing(ds, s);
      if (n) {
        found++;
        expect(n.streets.every((x) => ds.streets[x].name !== s.street.name)).toBe(true);
      }
    }
    expect(found).toBeGreaterThan(12);
  });
});
