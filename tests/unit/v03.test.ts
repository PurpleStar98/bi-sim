import { describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { buildKnowledge, competenceProfile, estimate, streetEstimate, type Evidence } from '../../src/stats/knowledge';
import type { Attempt } from '../../src/storage/db';
import { newItem } from '../../src/learning/srs';
import { planDaily, planFocus, REMEDIATION } from '../../src/learning/planner';
import { TaskFactory, scoreMulti, type ChoiceTask, type MultiTask } from '../../src/tasks/networkTasks';
import { routeFromSequence } from '../../src/routing/sequence';
import { corridor, describeRoute } from '../../src/routing/evaluate';
import { canTraverse, plausibleRoutes, shortestPath } from '../../src/routing/graph';
import { generateRouteTask } from '../../src/tasks/routeTasks';
import { generateTrack } from '../../src/tasks/track';
import { buildAreaFilter } from '../../src/data/areas';

const ds = realDataset();
const DAY = 86400000;
const NOW = Date.UTC(2026, 10, 27, 12);
const sid = (name: string) => ds.byStreetName.get(name)![0];
const att = (itemId: string, kind: Attempt['kind'], module: Attempt['module'], score: number, daysAgo: number, detail?: Record<string, unknown>): Attempt => ({ ts: NOW - daysAgo * DAY, kind, itemId, module, score, ms: 5000, detail });

describe('Kenntnismodell', () => {
  const h = sid('Herforder Straße');
  it('ein einzelner Treffer ergibt höchstens "Mittel"', () => {
    const m = buildKnowledge(ds, [att(`street:${h.id}`, 'street', 'quiz', 1, 0)], [], NOW);
    const e = streetEstimate(m.streets.get(h.idx), 'erkennung', NOW);
    expect(e.level).toBe('gelb');
    expect(e.quality).toBe('gering');
  });
  it('gefestigt erst mit mehreren richtigen Antworten an verschiedenen Tagen', () => {
    const sameDay = buildKnowledge(ds, [0, 0, 0, 0].map(() => att(`street:${h.id}`, 'street', 'quiz', 1, 0)), [], NOW);
    expect(streetEstimate(sameDay.streets.get(h.idx), 'erkennung', NOW).level).toBe('gelb');
    const spread = buildKnowledge(ds, [9, 5, 2, 0].map((d) => att(`street:${h.id}`, 'street', 'quiz', 1, d)), [], NOW);
    expect(streetEstimate(spread.streets.get(h.idx), 'erkennung', NOW).level).toBe('gruen');
  });
  it('Gesamtkenntnis braucht mindestens zwei Kompetenzen für "gefestigt"', () => {
    const quizOnly = buildKnowledge(ds, [9, 5, 2, 0].map((d) => att(`street:${h.id}`, 'street', 'quiz', 1, d)), [], NOW);
    expect(streetEstimate(quizOnly.streets.get(h.idx), 'gesamt', NOW).level).toBe('gelb');
    const both = buildKnowledge(ds, [...[9, 5, 2, 0].map((d) => att(`street:${h.id}`, 'street', 'quiz', 1, d)), ...[8, 4, 1, 0].map((d) => att(`relation:kreuzt:${h.id}`, 'relation', 'kreuzung', 1, d))], [], NOW);
    expect(streetEstimate(both.streets.get(h.idx), 'gesamt', NOW).level).toBe('gruen');
  });
  it('letzte falsche Antwort begrenzt auf "Unsicher"; untrainiert bleibt grau', () => {
    const m = buildKnowledge(ds, [9, 5, 2].map((d) => att(`street:${h.id}`, 'street', 'quiz', 1, d)).concat([att(`street:${h.id}`, 'street', 'quiz', 0, 0, { error: 'falsche-gegend' })]), [], NOW);
    const e = streetEstimate(m.streets.get(h.idx), 'erkennung', NOW);
    expect(['orange', 'rot']).toContain(e.level);
    expect(streetEstimate(undefined, 'gesamt').level).toBe('none');
  });
  it('ordnet Antworten Straßen zu – auch alte Antworten ohne Zusatzinfos (Rückwärtskompatibilität)', () => {
    const it0 = ds.intersections[5];
    const m = buildKnowledge(ds, [att(`intersection:${it0.id}`, 'intersection', 'kreuzung', 1, 1)], [], NOW);
    for (const s of it0.s) expect(m.streets.get(s)?.dims.kreuzung?.n).toBe(1);
    const t = generateRouteTask(ds, { difficulty: 1, rng: seeded(2) })!;
    const m2 = buildKnowledge(ds, [att(`route:${t.id}`, 'route', 'route', 0.8, 1)], [], NOW);
    expect([...m2.streets.values()].some((k) => k.dims.route)).toBe(true);
  });
  it('fällige Wiederholungen werden der Straße zugeordnet', () => {
    const item = { ...newItem(`street:${h.id}`, 'street', h.id, h.name, undefined, NOW - 10 * DAY), attempts: 2, due: NOW - DAY };
    const m = buildKnowledge(ds, [att(`street:${h.id}`, 'street', 'quiz', 1, 5)], [item], NOW);
    expect(m.streets.get(h.idx)!.due).toBe(1);
  });
  it('Schätzung ist nachvollziehbar (Formel)', () => {
    const e: Evidence = { n: 1, wsum: 1, wscore: 1, days: new Set(['x']), last: NOW, scores: [1], modules: new Set(['quiz']), errors: {}, tipped: 0, lastTipped: false };
    expect(estimate(e, NOW).value).toBeCloseTo((1 + 0.35 * 1.5) / (1 + 1.5));
  });
});

describe('Kompetenzprofil', () => {
  it('zeigt "zu wenig Daten" statt künstlicher Werte', () => {
    const m = buildKnowledge(ds, [att(`street:${sid('Jahnplatz').id}`, 'street', 'quiz', 1, 1)], [], NOW);
    const p = competenceProfile(m, [], NOW);
    expect(p.every((c) => c.value === null)).toBe(true);
    expect(p.map((c) => c.key)).toContain('erinnerung');
  });
});

describe('Adaptive Planung', () => {
  it('Tagesplan für Einsteiger hat mehrere Schritte mit Begründung', () => {
    const plan = planDaily({ ds, items: [], model: buildKnowledge(ds, [], [], NOW), area: null, minutes: 12, rng: seeded(1), now: NOW });
    expect(plan.steps.length).toBeGreaterThanOrEqual(2);
    for (const s of plan.steps) expect(s.reason.length).toBeGreaterThan(10);
    expect(plan.goal).toContain('Ziel heute');
  });
  it('Fehler führen zu einer anderen Übungsform', () => {
    const s = sid('Niederwall');
    const attempts = [3, 2, 1].map((d) => att(`street:${s.id}`, 'street', 'quiz', 0.1, d, { error: 'nachbarstrasse' }));
    const model = buildKnowledge(ds, attempts, [], NOW);
    const plan = planFocus({ ds, items: [], model, area: null, minutes: 8, streets: [s], rng: seeded(3), now: NOW });
    const net = plan.steps.find((x) => x.kind === 'net');
    expect(net).toBeTruthy();
    expect(REMEDIATION.nachbarstrasse).toContain(net!.tasks![0].type);
  });
  it('Fokus auf schwache Straßen eines Gebiets', () => {
    const area = buildAreaFilter(ds, { name: 'Mitte', districts: ['Mitte'], polygons: [] }, 'd:Mitte');
    const weak = ds.streets.filter((x) => x.d[0]?.n === 'Mitte' && x.len > 500).slice(0, 5);
    const model = buildKnowledge(ds, weak.flatMap((x) => [att(`street:${x.id}`, 'street', 'quiz', 0, 1)]), [], NOW);
    const plan = planFocus({ ds, items: [], model, area, minutes: 8, set: 'weak', rng: seeded(4), now: NOW });
    expect(plan.steps[0].streets!.every((x) => weak.some((w) => w.idx === x.idx))).toBe(true);
  });
});

describe('Netzverständnis (neue Aufgaben)', () => {
  const f = new TaskFactory(ds, seeded(77));
  const tasks = f.generate({ count: 70, types: ['nahe', 'zwischen', 'verbindung', 'hinaus', 'umfeld', 'bereich', 'achse'], difficulty: 3 });
  it('erzeugt alle neuen Typen', () => {
    expect(new Set(tasks.map((t) => t.type)).size).toBeGreaterThanOrEqual(6);
  });
  it('"nahe": richtige Straßen ≤ 250 m, falsche ≥ 900 m entfernt', () => {
    for (const t of tasks.filter((x): x is MultiTask => x.type === 'nahe')) {
      const base = ds.streets[t.revealStreets[0]];
      for (const o of t.options) {
        const other = ds.streets[o.streets![0]];
        const d = Math.min(...other.e.flatMap((i) => ds.edges[i].coords).map((p) => ds.distanceToStreet(p, base).dist));
        if (o.correct) expect(d).toBeLessThanOrEqual(260);
        else expect(d).toBeGreaterThan(850);
      }
    }
  });
  it('"verbindung": nur die richtige Option berührt beide Straßen', () => {
    for (const t of tasks.filter((x): x is ChoiceTask => x.type === 'verbindung')) {
      const [a, b] = t.revealStreets;
      const touches = (x: number, y: number) => ds.intersections.some((i) => i.s.includes(x) && i.s.includes(y));
      for (const o of t.options) expect(touches(o.streets![0], a) && touches(o.streets![0], b)).toBe(o.correct);
    }
  });
  it('Mehrfachauswahl-Bewertung', () => {
    const opts = [{ label: 'a', correct: true }, { label: 'b', correct: true }, { label: 'c', correct: false }];
    expect(scoreMulti(opts, new Set([0, 1]))).toBe(1);
    expect(scoreMulti(opts, new Set([0]))).toBe(0.5);
    expect(scoreMulti(opts, new Set([0, 2]))).toBe(0);
  });
  it('Aufgaben gezielt zu einer Straße', () => {
    const s = sid('Herforder Straße');
    const t = f.taskForStreet(s, ['kreuzt'])!;
    expect(t.subject).toContain(s.idx);
  });
});

describe('Routen', () => {
  it('rekonstruiert eine Route aus einer Straßenfolge', () => {
    const rng = seeded(12);
    let ok = 0;
    for (let i = 0; i < 8; i++) {
      const t = generateRouteTask(ds, { difficulty: 1, rng, intersectionsOnly: true })!;
      const ref = shortestPath(ds, t.start.node, t.target.node, 'car-time')!;
      const names = describeRoute(ds, ref.steps).filter((x) => x.name !== 'unbenannter Abschnitt').map((x) => x.name);
      const r = routeFromSequence(ds, names, t.start.node, t.target.node);
      expect(r.path).not.toBeNull();
      if (r.coverage > 0.85) ok++;
    }
    expect(ok).toBeGreaterThanOrEqual(6);
  });
  it('meldet Straßen, die sich nicht berühren', () => {
    const r = routeFromSequence(ds, ['Herforder Straße', 'Sennestadtring'], ds.intersections[0].n, ds.intersections[1].n);
    expect(r.breaks).toHaveLength(1);
  });
  it('Korridor: plausible Alternativen liegen im Korridor der Vergleichsrouten', () => {
    const t = generateRouteTask(ds, { difficulty: 2, rng: seeded(9) })!;
    const refs = plausibleRoutes(ds, t.start.node, t.target.node, 3);
    expect(corridor(ds, refs[0].steps, refs)).toBeGreaterThan(0.95);
  });
  it('Verbindung zwischen zwei Bezirken', () => {
    const t = generateRouteTask(ds, { difficulty: 2, districts: ['Mitte', 'Sennestadt'], rng: seeded(5) })!;
    expect(ds.districtOf(t.start.point)).toBe('Mitte');
    expect(ds.districtOf(t.target.point)).toBe('Sennestadt');
  });
});

describe('Streckenverfolgung', () => {
  it('erzeugt fahrbare Strecken mit der gewünschten Zahl an Manövern', () => {
    const rng = seeded(21);
    for (let i = 0; i < 6; i++) {
      const t = generateTrack(ds, { maneuvers: 5, rng })!;
      expect(t).not.toBeNull();
      expect(t.maneuvers).toHaveLength(5);
      for (const st of t.steps) expect(canTraverse(ds.edges[st.edge], st.forward, 'car-time')).toBe(true);
      for (let k = 1; k < t.steps.length; k++) {
        const a = t.steps[k - 1];
        const b = t.steps[k];
        const v = a.forward ? ds.edges[a.edge].to : ds.edges[a.edge].from;
        expect(b.forward ? ds.edges[b.edge].from : ds.edges[b.edge].to).toBe(v);
        expect(ds.turnAllowed(a.edge, v, b.edge)).toBe(true);
      }
    }
  });
});

describe('Eigener Startpunkt', () => {
  it('Routen und Strecken beginnen am Startpunkt', async () => {
    const { startNodeOf, simStartAt } = await import('../../src/data/startPoints');
    const sp = { id: 's1', name: 'Mein Startpunkt', point: ds.nodes[ds.intersections[100].n], created: 0 };
    const node = startNodeOf(ds, sp)!;
    expect(node).not.toBeNull();
    const t = generateRouteTask(ds, { difficulty: 1, from: { node }, rng: seeded(3) })!;
    expect(t.start.node).toBe(node);
    const tr = generateTrack(ds, { maneuvers: 4, rng: seeded(4), fixedStart: () => simStartAt(ds, node, seeded(5)) })!;
    expect(tr).not.toBeNull();
    expect(tr.start.point).toEqual(ds.nodes[node]);
  });
});

describe('Simulation mit Foto: Fahrtrichtung passend zur Fahrbahn', () => {
  it('legt den Start nie entgegen einer Einbahn-/Richtungsfahrbahn', async () => {
    const { startFromImage } = await import('../../src/modules/SimulationRunner');
    const { canTraverse } = await import('../../src/routing/graph');
    const { headingOnEdge } = await import('../../src/tasks/routeTasks');
    const { angleDiff, pointAlong } = await import('../../src/geo/geo');
    const det = ds.byStreetName.get('Detmolder Straße')!.flatMap((s) => s.e).map((i) => ds.edges[i]).filter((e) => e.flags & 2 && e.cls !== 'service' && e.len > 80);
    expect(det.length).toBeGreaterThan(5);
    let checked = 0;
    for (const e of det.slice(0, 20)) {
      // Foto mitten auf der Fahrbahn, aber in die (dort verbotene) Gegenrichtung
      const p = pointAlong(e.coords, e.len / 2);
      const heading = (headingOnEdge(e, e.len / 2, true) + 180) % 360;
      const st = startFromImage(ds, { id: 'x', url: '', point: p, heading, headingReliable: true, attribution: '', link: '' }, null);
      if (!st) continue;
      checked++;
      expect(canTraverse(st.edge, st.forward, 'car-time')).toBe(true);
      expect(angleDiff(st.heading, heading)).toBeLessThanOrEqual(1);
      expect(st.edge.id).not.toBe(e.id);
    }
    expect(checked).toBeGreaterThan(3);
  });
});
