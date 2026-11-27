/**
 * Route aus einer Straßenfolge ("Herforder Straße → Jahnplatz → Niederwall") rekonstruieren.
 * Suche über Zustände (Knoten, Position in der Folge): Abschnitte der aktuellen oder der nächsten Straße
 * sind normal erlaubt, kurze Verbindungsstücke anderer Straßen nur mit Strafkosten (Faktor 4).
 * Einbahnstraßen gelten; Abbiegeverbote werden anschließend in der Bewertung geprüft.
 */
import type { Dataset } from '../data/dataset';
import { canTraverse, edgeTime, pathFromSteps, type Path, type Step } from './graph';
import { normalizeName } from '../learning/names';

export interface SequenceResult {
  path: Path | null;
  coverage: number; // Anteil der Strecke auf den genannten Straßen
  breaks: [string, string][]; // aufeinanderfolgende Straßen, die sich nicht berühren
  unknown: string[]; // Namen, die es (im Netz) nicht gibt
  offSequence: { name: string; len: number }[]; // Verbindungsstücke außerhalb der Folge
}

const nodesByName = new WeakMap<Dataset, Map<string, Set<number>>>();
function nameIndex(ds: Dataset) {
  let m = nodesByName.get(ds);
  if (!m) {
    m = new Map();
    for (const e of ds.edges) {
      const k = normalizeName(ds.edgeName(e));
      if (!k) continue;
      const set = m.get(k) ?? new Set<number>();
      set.add(e.from);
      set.add(e.to);
      m.set(k, set);
    }
    nodesByName.set(ds, m);
  }
  return m;
}

/** Berühren sich zwei (gleichnamige Teilstücke von) Straßen an mindestens einem Knoten? */
export function streetsTouch(ds: Dataset, a: string, b: string): boolean {
  const idx = nameIndex(ds);
  const na = idx.get(normalizeName(a));
  const nb = idx.get(normalizeName(b));
  if (!na || !nb) return false;
  for (const n of na) if (nb.has(n)) return true;
  return false;
}

export function routeFromSequence(ds: Dataset, names: string[], start: number, target: number): SequenceResult {
  const seq = names.map(normalizeName).filter(Boolean);
  const idx = nameIndex(ds);
  const unknown = names.filter((n) => !idx.has(normalizeName(n)));
  const breaks: [string, string][] = [];
  for (let i = 1; i < names.length; i++) if (!streetsTouch(ds, names[i - 1], names[i])) breaks.push([names[i - 1], names[i]]);
  if (!seq.length) return { path: null, coverage: 0, breaks, unknown, offSequence: [] };
  const L = seq.length;
  const key = (n: number, i: number) => n * L + i;
  const dist = new Map<number, number>();
  const prev = new Map<number, { k: number; step: Step }>();
  const heap: [number, number][] = [];
  const push = (d: number, k: number) => {
    heap.push([d, k]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  dist.set(key(start, 0), 0);
  push(0, key(start, 0));
  const done = new Set<number>();
  let found = -1;
  while (heap.length) {
    const [d, k] = pop();
    if (done.has(k)) continue;
    done.add(k);
    const n = Math.floor(k / L);
    const i = k % L;
    if (n === target && i === L - 1) {
      found = k;
      break;
    }
    for (const eid of ds.adj[n]) {
      const e = ds.edges[eid];
      const fwd = e.from === n;
      if (!canTraverse(e, fwd, 'car-time')) continue;
      const v = fwd ? e.to : e.from;
      const nm = normalizeName(ds.edgeName(e));
      const base = edgeTime(e);
      const moves: [number, number][] = [];
      if (nm === seq[i]) moves.push([i, base]);
      if (i + 1 < L && nm === seq[i + 1]) moves.push([i + 1, base]);
      if (!moves.length) moves.push([i, base * 4 + 5]);
      for (const [ni, c] of moves) {
        const nk = key(v, ni);
        const nd = d + c;
        if (nd < (dist.get(nk) ?? Infinity)) {
          dist.set(nk, nd);
          prev.set(nk, { k, step: { edge: eid, forward: fwd } });
          push(nd, nk);
        }
      }
    }
  }
  if (found < 0) return { path: null, coverage: 0, breaks, unknown, offSequence: [] };
  const steps: Step[] = [];
  for (let k = found; prev.has(k); k = prev.get(k)!.k) steps.push(prev.get(k)!.step);
  steps.reverse();
  const path = pathFromSteps(ds, steps);
  const set = new Set(seq);
  let on = 0;
  const off = new Map<string, number>();
  for (const s of steps) {
    const e = ds.edges[s.edge];
    const nm = ds.edgeName(e);
    if (set.has(normalizeName(nm))) on += e.len;
    else off.set(nm || 'unbenannter Weg', (off.get(nm || 'unbenannter Weg') ?? 0) + e.len);
  }
  return {
    path,
    coverage: path.len ? on / path.len : 0,
    breaks,
    unknown,
    offSequence: [...off.entries()].map(([name, len]) => ({ name, len })).sort((a, b) => b.len - a.len),
  };
}
