import { describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { buildAreaFilter } from '../../src/data/areas';
import { buildCluster, CLOSENESS, confusableNeighbors, streetDistance, suggestCluster, type Closeness } from '../../src/tasks/neighborhood';
import { TaskFactory } from '../../src/tasks/networkTasks';

const ds = realDataset();
const mitte = buildAreaFilter(ds, { name: 'Mitte', districts: ['Mitte'], polygons: [] }, 'd:Mitte');
const ring: [number, number][] = [[8.525, 52.015], [8.545, 52.015], [8.545, 52.03], [8.525, 52.03], [8.525, 52.015]];
const square = buildAreaFilter(ds, { name: 'Quadrat', districts: [], polygons: [ring] }, 'a:q');

describe('Nachbarstraßen: Nähe an der echten Geometrie', () => {
  it('Abstand Geometrie zu Geometrie: kreuzende Straßen 0 m, sonst ≤ Mittelpunktabstand', () => {
    const it0 = ds.intersections.find((x) => x.s.length >= 2 && ds.streets[x.s[0]].name !== ds.streets[x.s[1]].name)!;
    const [a, b] = [ds.streets[it0.s[0]], ds.streets[it0.s[1]]];
    expect(streetDistance(ds, a, b)).toBeLessThan(1);
    // lange Straße: Mittelpunktabstand würde Nachbarn übersehen
    const long = ds.streets.filter((s) => mitte.hasStreet(s) && s.len > 1500)[0];
    const n = confusableNeighbors(ds, long, 120);
    expect(n.length).toBeGreaterThan(0);
    for (const x of n) expect(streetDistance(ds, long, x.street)).toBeLessThanOrEqual(120);
    expect(n.some((x) => Math.hypot((x.street.c[0] - long.c[0]) * 68600, (x.street.c[1] - long.c[1]) * 111200) > 400)).toBe(true);
  });

  for (const [name, area] of [['Bezirk', mitte], ['Umriss', square]] as const)
    for (const cl of ['eng', 'mittel', 'weit'] as Closeness[])
      it(`Gruppe (${cl}, ${name}): im Gebiet, kompakt, eindeutige Namen, jede Straße hat einen nahen Nachbarn`, () => {
        const c = suggestCluster(ds, area, cl, { rng: seeded(7) })!;
        expect(c).not.toBeNull();
        expect(c.streets.length).toBeGreaterThanOrEqual(4);
        expect(new Set(c.streets.map((s) => s.name)).size).toBe(c.streets.length);
        for (const s of c.streets) {
          expect(area.hasStreet(s)).toBe(true);
          expect(s.len).toBeGreaterThanOrEqual(60);
          const nearest = Math.min(...c.streets.filter((x) => x !== s).map((x) => streetDistance(ds, s, x)));
          expect(nearest).toBeLessThanOrEqual(CLOSENESS[cl].radius);
        }
        expect(c.span).toBeLessThanOrEqual(CLOSENESS[cl].span + 1);
        expect(c.maxGap).toBeLessThanOrEqual(CLOSENESS[cl].radius);
      });

  it('Ausgangspunkt auf der Karte: Gruppe enthält die Straße am Punkt', () => {
    const s = ds.streets.find((x) => mitte.hasStreet(x) && x.rank >= 3 && x.len > 150)!;
    const c = suggestCluster(ds, mitte, 'mittel', { near: s.c, rng: seeded(2) })!;
    expect(c.streets.map((x) => x.idx)).toContain(c.seed.idx);
    expect(ds.distanceToStreet(s.c, c.seed).dist).toBeLessThan(150);
  });

  it('Aufgabe „Welche Straße ist hier markiert?“: Optionen sind nahe Nachbarn im Gebiet, eindeutig', () => {
    const f = new TaskFactory(ds, seeded(4)).setScope(square);
    const c = buildCluster(ds, suggestCluster(ds, square, 'mittel', { rng: seeded(4) })!.seed, 'mittel', square)!;
    let n = 0;
    for (const s of c.streets) {
      const t = f.nachbar(s, { within: c.streets, radius: CLOSENESS.mittel.radius * 2 });
      if (!t) continue;
      n++;
      expect(t.options.filter((o) => o.correct).map((o) => o.label)).toEqual([s.name]);
      expect(new Set(t.options.map((o) => o.label)).size).toBe(4);
      for (const o of t.options) for (const i of o.streets!) expect(square.hasStreet(ds.streets[i])).toBe(true);
      expect(f.taskInScope(t)).toBe(true);
    }
    expect(n).toBeGreaterThan(0);
    // Wiederholung über den Lernobjekt-Schlüssel
    const any = f.generate({ count: 5, area: square, types: ['nachbar'] });
    expect(any.length).toBeGreaterThan(0);
    expect(f.fromKey(any[0].key)?.type).toBe('nachbar');
  });

  it('schnell genug für die Bedienung', () => {
    const t0 = performance.now();
    suggestCluster(ds, null, 'weit', { rng: seeded(9) });
    suggestCluster(ds, null, 'eng', { rng: seeded(9) });
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});
