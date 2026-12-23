/**
 * v0.9: feste Richtungsplätze (Norden oben, Osten rechts …), Startort der Navigation, Bewertung der Lagehinweise.
 * Künstliche Kreuzungstypen und Stichproben auf dem echten Datensatz.
 */
import { describe, expect, it } from 'vitest';
import { bySector, COMPASS8, COMPASS_ABBR, COMPASS_ARROW, COMPASS_GRID, sectorOf } from '../../src/geo/heading';
import { bearing, pointAlong } from '../../src/geo/geo';
import type { Dataset } from '../../src/data/dataset';
import {
  applyMove, distanceToTarget, endNode, generateNavTask, initialNavState, leadSteps, MAX_LEAD, navSummary, NAV_LEVELS, optionsAt, pathLength, startNodeOfTask, targetNodes, turnAroundOption, undoMove, type NavState,
} from '../../src/tasks/navsim';
import type { Step } from '../../src/routing/graph';
import { makeDataset } from './net';
import { realDataset, seeded } from './helpers';

type Net = ReturnType<typeof makeDataset>;
const step = (ds: Net, a: string, b: string): Step => {
  const e = ds.edges.find((x) => (x.from === ds.node(a) && x.to === ds.node(b)) || (x.from === ds.node(b) && x.to === ds.node(a)))!;
  return { edge: e.id, forward: e.from === ds.node(a) };
};
/** Plätze an der Kreuzung am Ende von `cur`: Kürzel → Straßennamen (Wenden = „↶“) */
function layout(ds: Dataset, cur: Step): Record<string, string[]> {
  const all = optionsAt(ds, cur).map((o) => ({ name: o.name, heading: o.heading }));
  const back = turnAroundOption(ds, cur);
  if (back) all.push({ name: '↶', heading: back.heading });
  const out: Record<string, string[]> = {};
  bySector(all, (x) => x.heading).forEach((l, i) => l.length && (out[COMPASS_ABBR[i]] = l.map((x) => x.name)));
  return out;
}

describe('Richtungsfeld: feste Plätze', () => {
  it('Norden oben, Osten rechts, Süden unten, Westen links – Diagonalen in den Ecken', () => {
    const at = (abbr: string) => {
      const i = COMPASS_GRID.indexOf(COMPASS_ABBR.indexOf(abbr as (typeof COMPASS_ABBR)[number]) as never);
      return [Math.floor(i / 3), i % 3];
    };
    expect(at('N')).toEqual([0, 1]);
    expect(at('O')).toEqual([1, 2]);
    expect(at('S')).toEqual([2, 1]);
    expect(at('W')).toEqual([1, 0]);
    expect([at('NW'), at('NO'), at('SO'), at('SW')]).toEqual([[0, 0], [0, 2], [2, 2], [2, 0]]);
    expect(COMPASS_GRID[4]).toBeNull();
    expect(new Set(COMPASS_GRID).size).toBe(9);
    COMPASS8.forEach((_, i) => expect(sectorOf(i * 45)).toBe(i));
    expect(COMPASS_ARROW[sectorOf(225)]).toBe('↙');
  });

  // Stern mit Abzweigen in alle acht Richtungen
  const dirs: Record<string, [number, number]> = { N: [0, 200], NO: [140, 140], O: [200, 0], SO: [140, -140], S: [0, -200], SW: [-140, -140], W: [-200, 0], NW: [-140, 140] };
  const star = (use: string[]) => makeDataset({ M: [0, 0], ...Object.fromEntries(use.map((d) => [d, dirs[d]])) }, use.map((d) => [d, 'M', `${d}-Straße`]));

  it('jede Straße steht an ihrem Himmelsrichtungsplatz – egal, aus welcher Richtung man kommt', () => {
    const all = Object.keys(dirs);
    const ds = star(all);
    for (const from of all) {
      const l = layout(ds, step(ds, from, 'M'));
      for (const d of all) expect(l[d], `Ankunft aus ${from}`).toEqual([d === from ? '↶' : `${d}-Straße`]);
    }
  });

  it.each([
    ['Einmündung', ['S', 'N', 'O']],
    ['T-Kreuzung am Straßenende', ['S', 'W', 'O']],
    ['schräge Kreuzung', ['SW', 'NO', 'NW', 'SO']],
    ['Gabelung', ['S', 'NW', 'NO']],
    ['fünf Arme', ['S', 'N', 'O', 'SW', 'NW']],
  ])('%s: vorhandene Richtungen am Platz, fehlende bleiben leer', (_name, use) => {
    const ds = star(use);
    for (const from of use) {
      const l = layout(ds, step(ds, from, 'M'));
      expect(Object.keys(l).sort()).toEqual([...use].sort());
      for (const d of use) if (d !== from) expect(l[d]).toEqual([`${d}-Straße`]);
    }
  });

  it('Zahl und Reihenfolge der Abzweige ändern die Plätze der übrigen nicht', () => {
    const a = star(['S', 'N', 'O', 'W']);
    const b = star(['W', 'O', 'NO', 'N', 'S']);
    const la = layout(a, step(a, 'S', 'M'));
    const lb = layout(b, step(b, 'S', 'M'));
    for (const d of ['N', 'O', 'W']) expect(lb[d]).toEqual(la[d]);
    expect(la.NO).toBeUndefined();
    expect(lb.NO).toEqual(['NO-Straße']);
  });

  it('zwei Straßen in derselben Himmelsrichtung teilen sich den Platz (keine geht verloren)', () => {
    const ds = makeDataset({ M: [0, 0], S: [0, -200], A: [180, 200], B: [130, 210] }, [['S', 'M', 'Südweg'], ['M', 'A', 'Aweg'], ['M', 'B', 'Bweg']]);
    expect(layout(ds, step(ds, 'S', 'M')).NO.sort()).toEqual(['Aweg', 'Bweg']);
  });

  it('Fahrmanöver bleibt relativ, der Platz geografisch: „links“ kann im Osten liegen', () => {
    const ds = star(['N', 'S', 'O', 'W']);
    const o = optionsAt(ds, step(ds, 'N', 'M')).find((x) => x.name === 'O-Straße')!; // Fahrt nach Süden
    expect(o.turn).toBe('links');
    expect(COMPASS_ABBR[sectorOf(o.heading)]).toBe('O');
  });
});

describe('Richtungen und Start auf echten Kartendaten', () => {
  const ds = realDataset();
  const rng = seeded(97);
  const tasks = Array.from({ length: 60 }, () => generateNavTask(ds, { rng, level: NAV_LEVELS.nah })).filter((t) => !!t);

  it('Platz = tatsächliche Richtung der Straße ab der Kreuzung, unabhängig von der Ankunft', () => {
    let n = 0;
    let single = 0;
    let near = 0;
    for (let k = 0; k < 4000 && n < 2500; k++) {
      const e = ds.edges[Math.floor(rng() * ds.edges.length)];
      const cur = { edge: e.id, forward: rng() < 0.5 };
      const at = endNode(ds, cur);
      for (const o of optionsAt(ds, cur)) {
        const ed = ds.edges[o.step.edge];
        // unabhängig nachgerechnet: vom Knoten zum Punkt 30 m weiter auf der Straße
        const line = o.step.forward ? ed.coords : ed.coords.slice().reverse();
        const ref = bearing(ds.nodes[at], pointAlong(line, Math.min(30, ed.len)));
        const off = Math.abs(((o.heading - ref + 540) % 360) - 180);
        // Kurven direkt hinter der Kreuzung dürfen etwas abweichen
        expect(off, `${o.name}`).toBeLessThan(90);
        if (off < 30) near++;
        n++;
        // dieselbe Straße, andere Ankunft: derselbe Platz
        const other = ds.adj[at].map((id) => ds.edges[id]).find((x) => x.id !== e.id && x.id !== ed.id && (x.from === at) !== (x.to === at));
        if (!other) continue;
        const again = optionsAt(ds, { edge: other.id, forward: other.to === at }).find((x) => x.step.edge === o.step.edge && x.step.forward === o.step.forward);
        if (!again) continue;
        single++;
        expect(sectorOf(again.heading)).toBe(sectorOf(o.heading));
      }
    }
    expect(n).toBeGreaterThan(1500);
    expect(near / n).toBeGreaterThan(0.985);
    expect(single).toBeGreaterThan(500);
  });

  it('Aufgabe beginnt am Start; die erste Entscheidung liegt in der Nähe und das Ziel ist noch nicht erreicht', () => {
    expect(tasks.length).toBeGreaterThan(50);
    for (const t of tasks) {
      const s = initialNavState(ds, t!, targetNodes(ds, t!.target));
      expect(s.status).toBe('fahrt');
      const lead = leadSteps(s);
      const e = ds.edges[lead[0].edge];
      expect(lead[0].forward ? e.from : e.to).toBe(startNodeOfTask(ds, t!));
      expect(ds.edgeName(e) || 'unbenannte Straße').toBe(t!.startStreet);
    }
    const leads = tasks.map((t) => pathLength(ds, leadSteps(initialNavState(ds, t!, targetNodes(ds, t!.target)))));
    expect(leads.filter((l) => l <= MAX_LEAD).length / leads.length).toBeGreaterThan(0.95);
  });

  it('leadSteps bleibt nach einer Entscheidung und nach „Rückgängig“ gleich', () => {
    const t = tasks[0]!;
    const targets = targetNodes(ds, t.target);
    const s0 = initialNavState(ds, t, targets);
    const o = optionsAt(ds, s0.cur)[0];
    const s1 = applyMove(ds, s0, { steps: [o.step], kind: 'abbiegen', label: o.turn }, distanceToTarget(ds, t.target), targets).state;
    expect(leadSteps(s1)).toEqual(leadSteps(s0));
    expect(leadSteps(undoMove(s1))).toEqual(leadSteps(s0));
  });

  it('Lagehinweise zählen wenig, sind gedeckelt, und ältere Stände ohne das Feld bleiben gültig', () => {
    const t = tasks[0]!;
    const base: NavState = { ...initialNavState(ds, t, targetNodes(ds, t.target)), status: 'ziel', len: t.optimal };
    const none = navSummary(t, base);
    const three = navSummary(t, { ...base, clues: 3 });
    expect(none.clues).toBe(0);
    expect(three.clues).toBe(3);
    expect(none.score - three.score).toBeGreaterThan(0);
    expect(none.score - three.score).toBeLessThanOrEqual(0.0901);
    expect(navSummary(t, { ...base, clues: 60 }).score).toBeGreaterThanOrEqual(none.score * 0.5 - 1e-9);
  });
});
