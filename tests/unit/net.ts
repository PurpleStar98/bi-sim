/** Künstliches Straßennetz für Tests: benannte Knoten in Metern (x = Osten, y = Norden) und Kanten */
import { Dataset, FLAG_CAR, FLAG_MAIN } from '../../src/data/dataset';
import { haversine, pointAlong, type LngLat } from '../../src/geo/geo';
import { headingOnEdge, type SimStart } from '../../src/tasks/routeTasks';

const CLASSES = ['residential', 'service', 'primary', 'secondary', 'tertiary', 'unclassified', 'motorway', 'motorway_link', 'trunk'];
const O: LngLat = [8.53, 52.02];
export const toLL = ([x, y]: [number, number]): LngLat => [O[0] + x / 68600, O[1] + y / 111320];
const RANK: Record<string, number> = { primary: 1, secondary: 2, tertiary: 3 };

/** Kanten: [von, nach, Name, Klasse, Flags] */
export function makeDataset(nodes: Record<string, [number, number]>, edges: [string, string, string, string?, number?][]) {
  const ids = Object.keys(nodes);
  const idx = new Map(ids.map((k, i) => [k, i]));
  const flat: number[] = [];
  for (const k of ids) {
    const p = toLL(nodes[k]);
    flat.push(Math.round(p[0] * 1e6), Math.round(p[1] * 1e6));
  }
  const names = [...new Set(edges.map((e) => e[2]).filter(Boolean))];
  const net = edges.map(([a, b, name, cls = 'residential', flags = FLAG_CAR | FLAG_MAIN]) => [idx.get(a)!, idx.get(b)!, name ? names.indexOf(name) : -1, CLASSES.indexOf(cls), flags, haversine(toLL(nodes[a]), toLL(nodes[b])), 30, []] as [number, number, number, number, number, number, number, number[]]);
  const streets = names.map((n, i) => {
    const own = net.map((e, j) => (e[2] === i ? j : -1)).filter((j) => j >= 0);
    const pts = own.flatMap((j) => [net[j][0], net[j][1]]).map((k) => toLL(nodes[ids[k]]));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const bbox: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    return { id: `s${i}`, name: n, d: [], len: own.reduce((a, j) => a + net[j][5], 0), rank: Math.min(...own.map((j) => RANK[CLASSES[net[j][3]]] ?? 4)), bbox, c: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] as LngLat, e: own, ax: 0, str: 1 };
  });
  // Kreuzungen: Knoten mit mindestens zwei verschiedenen Straßen
  const at = ids.map((_, n) => [...new Set(net.filter((e) => e[2] >= 0 && (e[0] === n || e[1] === n)).map((e) => e[2]))]);
  const inter = at.map((s, n) => ({ id: `n${n}`, n, s })).filter((x) => x.s.length > 1);
  const meta = { version: 1, city: 'Test', builtAt: '', source: '', osmDataTimestamp: '', attribution: '', bbox: [0, 0, 0, 0] as [number, number, number, number], classes: CLASSES, districts: [], report: { warnings: [] } };
  return Object.assign(new Dataset(meta, { nodes: flat, edges: net }, streets, inter, { features: [] }), { node: (k: string) => idx.get(k)! });
}

/** Startort auf einer Kante, `along` Meter ab ihrem Anfang */
export function startOn(ds: Dataset, edge: number, along: number, forward = true): SimStart {
  const e = ds.edges[edge];
  return { edge: e, point: pointAlong(e.coords, along), heading: headingOnEdge(e, along, forward), forward, street: ds.streets[e.street], aheadNode: forward ? e.to : e.from, headingSource: 'strasse' };
}
