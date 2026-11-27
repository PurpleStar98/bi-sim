/** Auswahl von Straßenabschnitten zu einer Route zusammensetzen. */
import type { Dataset } from '../data/dataset';
import type { Step } from './graph';

/**
 * Ein angetippter Abschnitt wird bis zur nächsten echten Kreuzung verlängert
 * (Knoten mit genau zwei Kanten derselben Straße sind keine Kreuzung).
 */
export function segmentChain(ds: Dataset, edgeId: number): number[] {
  const chain = new Set([edgeId]);
  const start = ds.edges[edgeId];
  for (const endNode of [start.from, start.to]) {
    let node = endNode;
    let prev = edgeId;
    for (let k = 0; k < 50; k++) {
      const inc = ds.adj[node].filter((e) => e !== prev);
      if (inc.length !== 1) break;
      const e = ds.edges[inc[0]];
      if (e.street !== start.street || chain.has(e.id)) break;
      chain.add(e.id);
      prev = e.id;
      node = e.from === node ? e.to : e.from;
    }
  }
  return [...chain];
}

/** Durchgehende Strecke vom Start zum Ziel über die gewählten Abschnitte (Breitensuche im Teilgraphen). */
export function pathThroughSelection(ds: Dataset, selected: number[], start: number, target: number): { steps: Step[]; reached: boolean; unused: number } {
  const sel = new Set(selected);
  const prev = new Map<number, Step>();
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const u = queue.shift()!;
    if (u === target) break;
    for (const eid of ds.adj[u]) {
      if (!sel.has(eid)) continue;
      const e = ds.edges[eid];
      const fwd = e.from === u;
      const v = fwd ? e.to : e.from;
      if (seen.has(v)) continue;
      seen.add(v);
      prev.set(v, { edge: eid, forward: fwd });
      queue.push(v);
    }
  }
  let end = target;
  const reached = seen.has(target);
  if (!reached) {
    // weitester erreichter Punkt in Richtung Ziel
    let best = start;
    let bd = Infinity;
    for (const n of seen) {
      const d = ds.nodeDistance(n, target);
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    end = best;
  }
  const steps: Step[] = [];
  let cur = end;
  while (prev.has(cur)) {
    const st = prev.get(cur)!;
    steps.push(st);
    const e = ds.edges[st.edge];
    cur = st.forward ? e.from : e.to;
  }
  steps.reverse();
  const used = new Set(steps.map((s) => s.edge));
  return { steps, reached, unused: selected.filter((e) => !used.has(e)).length };
}
