/**
 * Map-Matching einer Freihandzeichnung auf das Straßennetz.
 *
 * Verfahren: Hidden-Markov-Modell nach Newson & Krumm (2009), wie es auch
 * OSRM/Valhalla/GraphHopper verwenden – hier vereinfacht und im Browser:
 *  - Die Zeichnung wird gleichmäßig abgetastet.
 *  - Für jeden Punkt werden nahe Straßenabschnitte als Kandidaten gesucht (Emission ~ Abstand).
 *  - Übergänge zwischen Kandidaten werden über die tatsächliche Netzdistanz bewertet:
 *    Eine plausible Fahrt hat ungefähr dieselbe Netzlänge wie die gezeichnete Strecke.
 *  - Der wahrscheinlichste Pfad wird mit dem Viterbi-Algorithmus bestimmt.
 * Die Zeichnung wird also NICHT als Luftlinie bewertet, sondern als Folge realer Straßenabschnitte.
 */
import type { Dataset } from '../data/dataset';
import { haversine, lineLength, resample, type LngLat } from '../geo/geo';
import { buildPath, dijkstra, isWrongWay, pathFromSteps, shortestPath, type Step } from './graph';

interface Candidate {
  edge: number;
  along: number;
  dist: number;
  point: LngLat;
}

export interface MatchResult {
  steps: Step[]; // zusammenhängende Kantenfolge (bei Lücken: nur der längste Teil)
  segments: Step[][];
  gaps: LngLat[]; // Stellen, an denen die Zeichnung nicht ins Netz passt
  offRoadShare: number; // Anteil der Zeichnung ohne Straße in der Nähe
  drawnLength: number;
  samples: number;
}

export interface MatchOptions {
  radius?: number; // Suchradius in Metern (abhängig von Zoom/Fingerbreite)
  maxCandidates?: number;
}

export function matchDrawing(ds: Dataset, drawn: LngLat[], opts: MatchOptions = {}): MatchResult {
  const radius = Math.max(15, opts.radius ?? 35);
  const K = opts.maxCandidates ?? 5;
  const drawnLength = lineLength(drawn);
  const empty: MatchResult = { steps: [], segments: [], gaps: [], offRoadShare: 1, drawnLength, samples: 0 };
  if (drawn.length < 2 || drawnLength < 5) return empty;
  let step = Math.max(12, radius / 2);
  if (drawnLength / step > 400) step = drawnLength / 400;
  const pts = resample(drawn, step);

  const cands: (Candidate[] | null)[] = pts.map((p) => {
    const near = ds.edgesNear(p, radius);
    const out: Candidate[] = [];
    for (const n of near) {
      if (out.length >= K) break;
      out.push({ edge: n.edge.id, along: n.along, dist: n.dist, point: n.point });
    }
    return out.length ? out : null;
  });
  const offRoad = cands.filter((c) => !c).length;
  const sigma = radius / 2;
  const beta = Math.max(20, radius);
  const emission = (c: Candidate) => -0.5 * (c.dist / sigma) ** 2;

  /** Netzdistanz zwischen zwei Kandidaten + Pfad */
  function transition(a: Candidate, b: Candidate, maxDist: number): { d: number; steps: Step[] } | null {
    const ea = ds.edges[a.edge];
    const eb = ds.edges[b.edge];
    if (a.edge === b.edge) {
      const fwd = b.along >= a.along;
      const dd = Math.abs(b.along - a.along);
      return { d: isWrongWay(ea, fwd) ? dd * 3 + 30 : dd, steps: [{ edge: a.edge, forward: fwd }] };
    }
    const res = dijkstra(
      ds,
      [
        { node: ea.from, cost: a.along },
        { node: ea.to, cost: ea.len - a.along },
      ],
      'match',
      { maxCost: maxDist * 3, targets: new Set([eb.from, eb.to]) },
    );
    const viaFrom = (res.dist.get(eb.from) ?? Infinity) + b.along;
    const viaTo = (res.dist.get(eb.to) ?? Infinity) + (eb.len - b.along);
    const d = Math.min(viaFrom, viaTo);
    if (!Number.isFinite(d) || d > maxDist) return null;
    const entry = viaFrom <= viaTo ? eb.from : eb.to;
    const p = buildPath(ds, res, entry);
    if (!p) return null;
    // Startkante: Richtung abhängig davon, über welchen Endknoten verlassen wurde
    const exitNode = p.nodes[0];
    const steps: Step[] = [{ edge: a.edge, forward: exitNode === ea.to }];
    steps.push(...p.steps);
    steps.push({ edge: b.edge, forward: entry === eb.from });
    return { d, steps };
  }

  const segments: Step[][] = [];
  const gaps: LngLat[] = [];
  // Viterbi über gültige Punkte, mit Neustart bei Brüchen
  let prevIdx = -1;
  let score: number[] = [];
  let back: { prev: number; steps: Step[] }[][] = [];
  let layerIdx: number[] = [];

  const flush = () => {
    if (layerIdx.length < 2) {
      score = [];
      back = [];
      layerIdx = [];
      return;
    }
    let best = 0;
    for (let i = 1; i < score.length; i++) if (score[i] > score[best]) best = i;
    const lastCand = cands[layerIdx[layerIdx.length - 1]]![best];
    const chain: Step[][] = [];
    for (let L = layerIdx.length - 1; L > 0; L--) {
      const b = back[L][best];
      chain.push(b.steps);
      best = b.prev;
    }
    const firstCand = cands[layerIdx[0]]![best];
    chain.reverse();
    let steps = cleanup(chain.flat());
    // Anfangs- und Endkante nur zählen, wenn mindestens die Hälfte davon befahren wurde
    const traversed = (st: Step, c: Candidate, atEnd: boolean) => {
      const len = ds.edges[st.edge].len;
      return atEnd ? (st.forward ? c.along : len - c.along) : st.forward ? len - c.along : c.along;
    };
    if (steps.length > 1) {
      const l = steps[steps.length - 1];
      if (l.edge === lastCand.edge && traversed(l, lastCand, true) < ds.edges[l.edge].len / 2) steps = steps.slice(0, -1);
    }
    if (steps.length > 1) {
      const f = steps[0];
      if (f.edge === firstCand.edge && traversed(f, firstCand, false) < ds.edges[f.edge].len / 2) steps = steps.slice(1);
    }
    segments.push(repairWrongWay(ds, steps));
    score = [];
    back = [];
    layerIdx = [];
  };

  for (let i = 0; i < pts.length; i++) {
    const cs = cands[i];
    if (!cs) continue;
    if (prevIdx < 0 || !layerIdx.length) {
      score = cs.map(emission);
      back = [cs.map(() => ({ prev: -1, steps: [] }))];
      layerIdx = [i];
      prevIdx = i;
      continue;
    }
    const prevCs = cands[prevIdx]!;
    const gc = haversine(pts[prevIdx], pts[i]);
    const maxDist = gc * 2.5 + 2 * radius + 60;
    const newScore: number[] = [];
    const newBack: { prev: number; steps: Step[] }[] = [];
    for (let b = 0; b < cs.length; b++) {
      let bestS = -Infinity;
      let bestB: { prev: number; steps: Step[] } = { prev: -1, steps: [] };
      for (let a = 0; a < prevCs.length; a++) {
        if (!Number.isFinite(score[a])) continue;
        const tr = transition(prevCs[a], cs[b], maxDist);
        if (!tr) continue;
        const s = score[a] - Math.abs(tr.d - gc) / beta + emission(cs[b]);
        if (s > bestS) {
          bestS = s;
          bestB = { prev: a, steps: tr.steps };
        }
      }
      newScore.push(bestS);
      newBack.push(bestB);
    }
    if (newScore.every((s) => !Number.isFinite(s))) {
      // Bruch: bisherige Kette abschließen, neu beginnen
      gaps.push(pts[i]);
      flush();
      score = cs.map(emission);
      back = [cs.map(() => ({ prev: -1, steps: [] }))];
      layerIdx = [i];
    } else {
      score = newScore;
      back.push(newBack);
      layerIdx.push(i);
    }
    prevIdx = i;
  }
  flush();

  const lens = segments.map((s) => s.reduce((a, st) => a + ds.edges[st.edge].len, 0));
  let main = 0;
  for (let i = 1; i < lens.length; i++) if (lens[i] > lens[main]) main = i;
  return {
    steps: segments[main] ?? [],
    segments,
    gaps,
    offRoadShare: pts.length ? offRoad / pts.length : 1,
    drawnLength,
    samples: pts.length,
  };
}

/**
 * Doppelte Kanten zusammenfassen und kurze Hin-und-zurück-Artefakte entfernen.
 * Aufeinanderfolgende Schritte auf derselben Kante werden zu ihrer Nettobewegung zusammengefasst:
 * endet die Folge am selben Knoten, an dem sie begann, war es nur ein Abstecher und entfällt.
 */
export function cleanup(steps: Step[]): Step[] {
  let cur = steps;
  for (let pass = 0; pass < 20; pass++) {
    const out: Step[] = [];
    let changed = false;
    let i = 0;
    while (i < cur.length) {
      let j = i + 1;
      while (j < cur.length && cur[j].edge === cur[i].edge) j++;
      if (j - i === 1) out.push(cur[i]);
      else {
        changed = true;
        const first = cur[i];
        const last = cur[j - 1];
        if (first.forward === last.forward) out.push(last); // Nettobewegung einmal über die Kante
      }
      i = j;
    }
    cur = out;
    if (!changed) break;
  }
  return cur;
}

/**
 * Kurze Stücke gegen die Einbahnrichtung (typisch an Kreuzungsdreiecken, mit dem Finger nicht
 * präzise zeichenbar) durch eine erlaubte, ähnlich lange Verbindung ersetzen.
 * Längere Falschfahrten bleiben erhalten und werden in der Bewertung angezeigt.
 */
export function repairWrongWay(ds: Dataset, steps: Step[], maxRun = 60): Step[] {
  const out: Step[] = [];
  let i = 0;
  while (i < steps.length) {
    const e = ds.edges[steps[i].edge];
    if (!isWrongWay(e, steps[i].forward)) {
      out.push(steps[i++]);
      continue;
    }
    let j = i;
    let len = 0;
    while (j < steps.length && isWrongWay(ds.edges[steps[j].edge], steps[j].forward)) len += ds.edges[steps[j++].edge].len;
    const run = steps.slice(i, j);
    if (len <= maxRun) {
      const nodes = pathFromSteps(ds, run).nodes;
      const alt = shortestPath(ds, nodes[0], nodes[nodes.length - 1], 'car-dist');
      if (alt && alt.len <= len * 1.5 + 40) {
        out.push(...alt.steps);
        i = j;
        continue;
      }
    }
    out.push(...run);
    i = j;
  }
  return cleanup(out);
}
