import { describe, expect, it } from 'vitest';
import { realDataset, seeded } from './helpers';
import { pathGeometry, plausibleRoutes, shortestPath, overlapShare } from '../../src/routing/graph';
import { matchDrawing } from '../../src/routing/mapMatch';
import { evaluateRoute } from '../../src/routing/evaluate';
import { generateRouteTask } from '../../src/tasks/routeTasks';
import { BI_PROJ, type LngLat } from '../../src/geo/geo';

const ds = realDataset();

function noisy(line: LngLat[], meters: number, rng: () => number): LngLat[] {
  return line.map((p) => {
    const [x, y] = BI_PROJ.toXY(p);
    return BI_PROJ.toLngLat(x + (rng() - 0.5) * 2 * meters, y + (rng() - 0.5) * 2 * meters);
  });
}

describe('Routing', () => {
  it('findet Routen zwischen zufälligen Aufgaben', () => {
    const rng = seeded(7);
    for (let i = 0; i < 15; i++) {
      const t = generateRouteTask(ds, { difficulty: 2, rng });
      expect(t).not.toBeNull();
      const p = shortestPath(ds, t!.start.node, t!.target.node, 'car-time');
      expect(p).not.toBeNull();
      expect(p!.len).toBeGreaterThanOrEqual(t!.straight * 0.99);
      expect(p!.len).toBeLessThan(t!.straight * 4);
    }
  });
  it('liefert mehrere plausible, unterschiedliche Routen', () => {
    const rng = seeded(3);
    let multi = 0;
    for (let i = 0; i < 10; i++) {
      const t = generateRouteTask(ds, { difficulty: 2, rng })!;
      const rs = plausibleRoutes(ds, t.start.node, t.target.node);
      expect(rs.length).toBeGreaterThanOrEqual(1);
      if (rs.length > 1) multi++;
      for (let a = 1; a < rs.length; a++) expect(overlapShare(ds, rs[a].steps, rs[0].steps)).toBeLessThan(0.95);
    }
    expect(multi).toBeGreaterThan(3);
  });
});

describe('Map-Matching und Routenbewertung', () => {
  it('ordnet eine verrauschte Zeichnung der richtigen Route zu', () => {
    const rng = seeded(11);
    let good = 0;
    const N = 12;
    for (let i = 0; i < N; i++) {
      const t = generateRouteTask(ds, { difficulty: 1, rng })!;
      const ref = shortestPath(ds, t.start.node, t.target.node, 'car-time')!;
      const drawn = noisy(pathGeometry(ds, ref.steps), 10, rng);
      const m = matchDrawing(ds, drawn, { radius: 35 });
      const share = overlapShare(ds, ref.steps, m.steps);
      if (share > 0.85) good++;
      const fb = evaluateRoute(ds, m.steps, t.start.node, t.target.node, { offRoadShare: m.offRoadShare });
      if (share > 0.95) {
        expect(fb.reliable).toBe(true);
        expect(fb.score).toBeGreaterThan(0.8);
      }
    }
    expect(good).toBeGreaterThanOrEqual(N - 2);
  });
  it('bewertet Zeichnungen abseits der Straßen nicht', () => {
    const t = generateRouteTask(ds, { difficulty: 1, rng: seeded(5) })!;
    // gerade Luftlinie mit großem Versatz -> viel off-road
    const a = ds.nodes[t.start.node];
    const b = ds.nodes[t.target.node];
    const drawn: LngLat[] = [];
    for (let k = 0; k <= 50; k++) drawn.push([a[0] + (b[0] - a[0]) * (k / 50) + 0.004, a[1] + (b[1] - a[1]) * (k / 50) + 0.004]);
    const m = matchDrawing(ds, drawn, { radius: 25 });
    const fb = evaluateRoute(ds, m.steps, t.start.node, t.target.node, { offRoadShare: m.offRoadShare });
    expect(fb.score === null || fb.score === 0).toBe(true);
  });
  it('erkennt einen Umweg', () => {
    const rng = seeded(21);
    let found = 0;
    for (let i = 0; i < 8; i++) {
      const t = generateRouteTask(ds, { difficulty: 1, rng })!;
      // Umweg: über einen Punkt seitlich der direkten Strecke
      const a = ds.nodes[t.start.node];
      const b = ds.nodes[t.target.node];
      const mid: LngLat = [(a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.8, (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.5];
      const near = ds.edgesNear(mid, 600, (e) => (e.flags & 1) === 1 && (e.flags & 16) === 16)[0];
      if (!near) continue;
      const p1 = shortestPath(ds, t.start.node, near.edge.from, 'car-time');
      const p2 = shortestPath(ds, near.edge.from, t.target.node, 'car-time');
      if (!p1 || !p2) continue;
      const fb = evaluateRoute(ds, [...p1.steps, ...p2.steps], t.start.node, t.target.node);
      if (fb.ratioLen > 1.5) {
        found++;
        expect(fb.score!).toBeLessThan(0.8);
      }
    }
    expect(found).toBeGreaterThan(0);
  });
});
