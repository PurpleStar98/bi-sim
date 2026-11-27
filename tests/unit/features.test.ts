import { describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { namesMatch, scoreNames, suggestNames } from '../../src/learning/names';
import { buildAreaFilter } from '../../src/data/areas';
import { shortestPath, turnViolations, type Step } from '../../src/routing/graph';
import { cleanup } from '../../src/routing/mapMatch';
import { generateRouteTask, pickSimStart } from '../../src/tasks/routeTasks';
import { TaskFactory, type NameTask } from '../../src/tasks/networkTasks';
import { frHint } from '../../src/modules/SimulationRunner';
import { LocalProjection, type LngLat } from '../../src/geo/geo';

const ds = realDataset();

describe('Straßennamen eingeben', () => {
  it('toleriert Schreibweisen und kleine Tippfehler', () => {
    expect(namesMatch('Herforder Str.', 'Herforder Straße')).toBe(true);
    expect(namesMatch('herforderstrasse', 'Herforder Straße')).toBe(true);
    expect(namesMatch('Herfroder Straße', 'Herforder Straße')).toBe(true);
    expect(namesMatch('Heeper Straße', 'Herforder Straße')).toBe(false);
    expect(namesMatch('He', 'He')).toBe(false); // zu kurz
  });
  it('bewertet mehrere Namen unabhängig von der Reihenfolge', () => {
    const r = scoreNames(['Niederwall', 'Jahnplatz', 'Falsch'], ['Jahnplatz', 'Niederwall', 'Herforder Straße']);
    expect(r.score).toBeCloseTo(2 / 3);
    expect(r.correct).toEqual([true, true, false]);
  });
  it('macht Vorschläge erst ab zwei Buchstaben', () => {
    const names = [...new Set(ds.streets.map((s) => s.name))];
    expect(suggestNames('H', names)).toHaveLength(0);
    expect(suggestNames('Herf', names)).toContain('Herforder Straße');
  });
  it('erzeugt Benennen-Aufgaben mit genau den Straßen der Kreuzung', () => {
    const f = new TaskFactory(ds, seeded(4));
    const tasks = f.generate({ count: 20, types: ['kreuzung-benennen'], difficulty: 3 }) as NameTask[];
    expect(tasks.length).toBeGreaterThan(10);
    for (const t of tasks) {
      const it = ds.intersections.find((i) => `intersection:${i.id}` === t.key)!;
      const names = new Set(it.s.map((i) => ds.streets[i].name));
      for (const n of t.names) expect(names.has(n)).toBe(true);
      if (t.highlight) expect(t.names).toHaveLength(1);
    }
  });
});

describe('Trainingsgebiete', () => {
  it('kombiniert Stadtbezirke', () => {
    const f = buildAreaFilter(ds, { name: 'x', districts: ['Mitte', 'Gadderbaum'], polygons: [] }, 't1');
    const n = ds.streets.filter((s) => f.hasStreet(s)).length;
    const mitte = ds.streets.filter((s) => s.d.some((d) => d.n === 'Mitte' && d.s >= 0.25)).length;
    expect(n).toBeGreaterThan(mitte);
  });
  it('nutzt einen gezeichneten Umriss (auch über Bezirksgrenzen)', () => {
    const center: LngLat = [8.5333, 52.0222];
    const pr = new LocalProjection(center[1], center[0]);
    const ring: LngLat[] = [];
    for (let i = 0; i <= 24; i++) ring.push(pr.toLngLat(Math.cos((i / 24) * 2 * Math.PI) * 800, Math.sin((i / 24) * 2 * Math.PI) * 800));
    const f = buildAreaFilter(ds, { name: 'Kreis', districts: [], polygons: [ring] }, 't2');
    const inside = ds.streets.filter((s) => f.hasStreet(s));
    expect(inside.length).toBeGreaterThan(40);
    expect(inside.find((s) => s.name === 'Jahnplatz')).toBeTruthy();
    expect(inside.find((s) => s.name === 'Vilsendorfer Straße')).toBeFalsy();
    // Aufgaben bleiben im Gebiet
    const t = generateRouteTask(ds, { difficulty: 1, area: f, rng: seeded(3) });
    if (t) expect(f.hasNode(t.start.node)).toBe(true);
    const sim = pickSimStart(ds, { area: f, rng: seeded(5) })!;
    expect(f.hasEdge(sim.edge)).toBe(true);
  });
});

describe('Fahrbare Routen', () => {
  it('hält OSM-Abbiegeverbote ein', () => {
    expect(ds.turnRules.size).toBeGreaterThan(50);
    let checked = 0;
    for (const [k, r] of [...ds.turnRules.entries()].slice(0, 60)) {
      const [from, via] = k.split('|').map(Number);
      const e = ds.edges[from];
      const startNode = e.from === via ? e.to : e.from;
      for (const to of r.no) {
        const t = ds.edges[to];
        const target = t.from === via ? t.to : t.from;
        const p = shortestPath(ds, startNode, target, 'car-time', { startStep: { edge: from, forward: e.to === via } });
        if (!p) continue;
        checked++;
        expect(turnViolations(ds, [{ edge: from, forward: e.to === via }, ...p.steps]).filter((v) => v.kind === 'verbot')).toHaveLength(0);
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
  it('wendet nicht direkt am Start (Simulation)', () => {
    const rng = seeded(8);
    for (let i = 0; i < 15; i++) {
      const s = pickSimStart(ds, { rng })!;
      const startStep: Step = { edge: s.edge.id, forward: s.forward };
      const t = generateRouteTask(ds, { difficulty: 1, from: { node: s.aheadNode, startStep }, intersectionsOnly: true, range: [600, 2200], rng });
      if (!t) continue;
      const p = shortestPath(ds, s.aheadNode, t.target.node, 'car-time', { startStep })!;
      // Wenden direkt am Start nur, wenn es vorne nicht weitergeht (Sackgasse)
      if (p.steps[0]?.edge === s.edge.id) expect(ds.adj[s.aheadNode].length).toBe(1);
      expect(turnViolations(ds, [startStep, ...p.steps])).toHaveLength(0);
    }
  });
  it('fasst Abstecher auf derselben Kante zusammen', () => {
    expect(cleanup([{ edge: 1, forward: true }, { edge: 2, forward: false }, { edge: 2, forward: true }, { edge: 2, forward: true }, { edge: 3, forward: true }])).toEqual([
      { edge: 1, forward: true },
      { edge: 3, forward: true },
    ]);
    expect(cleanup([{ edge: 2, forward: true }, { edge: 2, forward: false }, { edge: 2, forward: true }])).toEqual([{ edge: 2, forward: true }]);
  });
});

describe('Simulation', () => {
  it('beschreibt die Fahrtrichtung (FR)', () => {
    const p: LngLat = [8.5333, 52.05]; // nördlich der Innenstadt
    expect(frHint(p, 180)).toBe('FR Süden · stadteinwärts');
    expect(frHint(p, 0)).toBe('FR Norden · stadtauswärts');
    expect(frHint([8.5333, 52.0225], 90)).toBe('FR Osten · Innenstadt');
  });
});
