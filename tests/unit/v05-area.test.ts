/** Konsequente Einhaltung des Trainingsgebiets in allen Aufgaben, Optionen, Statistiken und Prognosen */
import { describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { buildAreaFilter, type AreaFilter } from '../../src/data/areas';
import { AreaScope, districtWithin, intersectAreas, scopeData, trainableStreets } from '../../src/data/scope';
import { TaskFactory, TASK_LABEL, type NetworkTask, type TaskType } from '../../src/tasks/networkTasks';
import { generateRouteTask, pickSimStart } from '../../src/tasks/routeTasks';
import { generateTrack } from '../../src/tasks/track';
import { crossingInArea, mainRoadQuestion, nearbyNames } from '../../src/tasks/simQuestions';
import { selectStreets } from '../../src/learning/quiz';
import { planDaily, planFocus } from '../../src/learning/planner';
import { buildKnowledge } from '../../src/stats/knowledge';
import { pickStreetOfDay } from '../../src/learning/streetOfDay';
import { computeForecast } from '../../src/stats/forecast';
import type { Attempt } from '../../src/storage/db';
import { newItem } from '../../src/learning/srs';
import { LocalProjection } from '../../src/geo/geo';

const ds = realDataset();
const district = buildAreaFilter(ds, { name: 'Gadderbaum', districts: ['Gadderbaum'], polygons: [] }, 'd:Gadderbaum');
// gezeichnetes Gebiet: Quadrat 1,6 km um den Jahnplatz (ohne Bezirke)
const pr = new LocalProjection(52.0222, 8.5333);
const ring = [pr.toLngLat(-800, -800), pr.toLngLat(800, -800), pr.toLngLat(800, 800), pr.toLngLat(-800, 800), pr.toLngLat(-800, -800)];
const polygon = buildAreaFilter(ds, { name: 'Innenstadtquadrat', districts: [], polygons: [ring] }, 'a:test');
const AREAS: [string, AreaFilter][] = [
  ['Bezirk', district],
  ['gezeichnetes Gebiet', polygon],
];
const optionStreetsInArea = (t: NetworkTask, a: AreaFilter) => !('options' in t) || t.options.every((o) => (o.streets ?? []).some((i) => a.hasStreet(ds.streets[i])));

describe.each(AREAS)('Trainingsgebiet: %s', (_n, area) => {
  it('Netz- und Kreuzungsaufgaben: Gegenstand und alle Antwortoptionen im Gebiet (alle Aufgabentypen)', () => {
    const f = new TaskFactory(ds, seeded(4));
    const types = Object.keys(TASK_LABEL) as TaskType[];
    let n = 0;
    for (const type of types) {
      const tasks = f.generate({ count: 6, area, types: [type], difficulty: 3 });
      for (const t of tasks) {
        n++;
        expect(f.taskInScope(t)).toBe(true);
        expect(optionStreetsInArea(t, area)).toBe(true);
        if (t.key.startsWith('intersection:')) expect(area.hasNode(ds.intersections.find((x) => x.id === t.key.split(':')[1])!.n)).toBe(true);
        else expect((t.subject ?? t.revealStreets.slice(0, 1)).some((i) => area.hasStreet(ds.streets[i]))).toBe(true);
      }
    }
    expect(n).toBeGreaterThan(20);
  });
  it('fällige Wiederholungen aus anderen Gebieten werden nicht eingeschleust', () => {
    const outside = ds.streets.find((s) => !area.hasStreet(s) && s.rank <= 3 && s.len > 800)!;
    const f = new TaskFactory(ds, seeded(5));
    const tasks = f.generate({ count: 5, area, types: ['kreuzt', 'nahe'], dueKeys: [`relation:kreuzt:${outside.id}`, `relation:nahe:${outside.id}`] });
    for (const t of tasks) expect(f.taskInScope(t)).toBe(true);
    expect(tasks.some((t) => t.key.includes(outside.id))).toBe(false);
  });
  it('Straßenquiz wählt nur Straßen des Gebiets', () => {
    const sel = selectStreets(ds, new Map(), { area, difficulty: 3, count: 30, mode: 'random', rng: seeded(2) });
    expect(sel.length).toBeGreaterThan(5);
    for (const s of sel) expect(area.hasStreet(s)).toBe(true);
  });
  it('Routenaufgaben: Start und Ziel im Gebiet', () => {
    for (let i = 0; i < 8; i++) {
      const t = generateRouteTask(ds, { difficulty: 1, area, rng: seeded(10 + i), intersectionsOnly: i % 2 === 0 });
      if (!t) continue;
      expect(area.hasNode(t.start.node)).toBe(true);
      expect(area.hasNode(t.target.node)).toBe(true);
    }
  });
  it('Simulation: Startpunkt, Strecke und Antwortoptionen im Gebiet', () => {
    const rng = seeded(7);
    for (let i = 0; i < 6; i++) {
      const st = pickSimStart(ds, { area, rng })!;
      expect(area.hasEdge(st.edge)).toBe(true);
      const names = nearbyNames(ds, st.point, [st.street.name], area, 3, rng);
      for (const n of names) expect(ds.byStreetName.get(n)!.some((s) => area.hasStreet(s))).toBe(true);
      const nc = crossingInArea(ds, st, area);
      if (nc) for (const s of nc.streets) expect(area.hasStreet(ds.streets[s])).toBe(true);
      const m = mainRoadQuestion(ds, st, area, rng);
      if (m) {
        expect(area.hasStreet(m.truth)).toBe(true);
        for (const o of m.options) expect(ds.byStreetName.get(o)!.some((s) => area.hasStreet(s))).toBe(true);
      }
    }
    const tr = generateTrack(ds, { area, maneuvers: 3, rng: seeded(3) });
    if (tr) for (const s of tr.steps) expect(area.hasEdge(ds.edges[s.edge])).toBe(true);
  });
  it('Tagestraining: alle Schritte im Gebiet', () => {
    const plan = planDaily({ ds, items: [], model: buildKnowledge(ds, [], []), area, minutes: 15, rng: seeded(3) });
    const f = new TaskFactory(ds).setScope(area);
    for (const st of plan.steps) {
      for (const s of st.streets ?? []) expect(area.hasStreet(s)).toBe(true);
      for (const t of st.tasks ?? []) expect(f.taskInScope(t)).toBe(true);
      if (st.task) expect(area.hasNode(st.task.target.node)).toBe(true);
      if (st.kind === 'sim') expect(st.area).toBeTruthy();
    }
  });
  it('Straße des Tages liegt im Gebiet', () => {
    for (const day of ['2027-01-01', '2027-01-02', '2027-01-03']) expect(area.hasStreet(pickStreetOfDay(ds, null, day, [], area)!)).toBe(true);
  });
});

describe('Statistik und Prognose nur mit Daten des Gebiets', () => {
  const inside = trainableStreets(ds, district);
  const outside = ds.streets.filter((s) => !district.hasStreet(s) && s.len > 200).slice(0, 30);
  const NOW = Date.UTC(2027, 0, 20, 12);
  const att = (s: (typeof ds.streets)[number], daysAgo: number): Attempt => ({ ts: NOW - daysAgo * 86400000, kind: 'street', itemId: `street:${s.id}`, module: 'quiz', score: 1, ms: 3000 });
  it('scopeData filtert Lernobjekte und Antworten; Routen über Start und Ziel', () => {
    const items = [newItem(`street:${inside[0].id}`, 'street', inside[0].id, 'a'), newItem(`street:${outside[0].id}`, 'street', outside[0].id, 'b')];
    const attempts = [att(inside[0], 1), att(outside[0], 1)];
    const d = scopeData(ds, district, { items, attempts });
    expect(d.items.map((i) => i.ref)).toEqual([inside[0].id]);
    expect(d.attempts).toHaveLength(1);
    const sc = new AreaScope(ds, district);
    const ints = ds.intersections.filter((x) => district.hasNode(x.n));
    expect(sc.item(`route:${ints[0].n}-${ints[1].n}`)).toBe(true);
    const outInt = ds.intersections.find((x) => !district.hasNode(x.n))!;
    expect(sc.item(`route:${ints[0].n}-${outInt.n}`)).toBe(false);
    expect(sc.item(`intersection:${outInt.id}`)).toBe(false);
  });
  it('Antworten zu Straßen anderer Gebiete verändern die Prognose nicht', () => {
    const own = inside.slice(0, 12).flatMap((s, i) => [att(s, 14 - i), att(s, 13 - i), att(s, 12 - i)]);
    const foreign = outside.flatMap((s, i) => [att(s, 14 - (i % 10)), att(s, 13 - (i % 10)), att(s, 12 - (i % 10))]);
    const a = computeForecast(ds, district, own, NOW);
    const b = computeForecast(ds, district, [...own, ...foreign], NOW);
    expect(b.learned).toBe(a.learned);
    expect(b.total).toBe(inside.length);
    expect(b.rate).toEqual(a.rate);
  });
});

describe('Gebietsschnitt und Grenzfälle', () => {
  it('Schwerpunktbezirk innerhalb eines gezeichneten Gebiets bleibt im Gebiet', () => {
    const d = districtWithin(ds, polygon, 'Mitte');
    const both = ds.streets.filter((s) => d.hasStreet(s));
    expect(both.length).toBeGreaterThan(5);
    for (const s of both) expect(polygon.hasStreet(s)).toBe(true);
    expect(intersectAreas(null, district)).toBe(district);
  });
  it('Grenzstraßen: gehören nur dazu, wenn mind. 25 % ihrer Länge im Gebiet liegen', () => {
    for (const s of ds.streets.filter((x) => polygon.hasStreet(x)).slice(0, 200)) {
      const inLen = s.e.filter((i) => polygon.hasEdge(ds.edges[i])).reduce((a, i) => a + ds.edges[i].len, 0);
      const total = s.e.reduce((a, i) => a + ds.edges[i].len, 0);
      expect(inLen / total).toBeGreaterThanOrEqual(0.25 - 1e-9);
    }
  });
  it('Fokus-Training auf eine Straße bleibt bei dieser Straße', () => {
    const s = trainableStreets(ds, district)[3];
    const plan = planFocus({ ds, items: [], model: buildKnowledge(ds, [], []), area: district, minutes: 8, streets: [s], rng: seeded(1) });
    const qs = plan.steps.filter((x) => x.kind === 'quiz').flatMap((x) => x.streets ?? []);
    for (const q of qs) expect(q.idx).toBe(s.idx);
  });
});
