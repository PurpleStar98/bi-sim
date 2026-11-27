import { describe, expect, it } from 'vitest';
// @ts-expect-error – JavaScript-Modul ohne Typen
import { buildDataset, assembleRings } from '../../scripts/build-data.mjs';

const line = (id: number, name: string, hw: string, coords: number[][], extra: Record<string, string> = {}) => ({
  id, tags: { highway: hw, name, ...extra }, coords, keys: coords.map((c) => c.join(',')),
});

describe('Datenimport', () => {
  it('baut Graph, Straßen und Kreuzungen; trennt gleichnamige Straßen an verschiedenen Orten', () => {
    const ways = [
      line(1, 'Hauptstraße', 'primary', [[8.50, 52.00], [8.51, 52.00], [8.52, 52.00]]),
      line(2, 'Querweg', 'residential', [[8.51, 51.99], [8.51, 52.00], [8.51, 52.01]], { oneway: 'yes' }),
      line(3, 'Querweg', 'residential', [[8.60, 51.99], [8.60, 52.00]]), // gleicher Name, 6 km entfernt
      line(4, '', 'residential', [[8.52, 52.00], [8.52, 52.01]]),
      { id: 5, tags: { highway: 'residential', name: 'Kaputt' }, coords: [[8.5, 52.0]], keys: ['x'] },
    ];
    const ds = buildDataset({ ways, boundaries: [], osmTimestamp: 't', missingNodes: 0, source: 'test' }, { builtAt: 'x' });
    expect(ds.meta.report.waysInvalidGeometry).toBe(1);
    const q = ds.streets.filter((s: { name: string }) => s.name === 'Querweg');
    expect(q).toHaveLength(2);
    expect(q.every((s: { dup: number }) => s.dup === 2)).toBe(true);
    expect(ds.intersections).toHaveLength(1);
    // Hauptstraße wird an der Kreuzung geteilt, Querweg ebenfalls -> 2 + 2 + 1 + 1 Kanten
    expect(ds.network.edges).toHaveLength(6);
    const oneway = ds.network.edges.filter((e: number[]) => (e[4] & 2) === 2);
    expect(oneway).toHaveLength(2);
  });
  it('setzt Grenzringe aus Teilstücken zusammen', () => {
    const rings = assembleRings([[[0, 0], [1, 0]], [[1, 1], [1, 0]], [[1, 1], [0, 1], [0, 0]]]);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toHaveLength(5);
  });
});
