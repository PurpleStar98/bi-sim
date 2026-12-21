/**
 * v0.8: Fahranweisungen über Kreuzungen/Einmündungen und Navigationssimulation.
 * Künstliches Netz (Meter-Koordinaten) mit bekannten Kreuzungen, Einmündungen, Zufahrten, Kurven,
 * dazu Stichproben auf dem echten Bielefeld-Datensatz.
 */
import { describe, expect, it } from 'vitest';
import { Dataset, FLAG_CAR, FLAG_MAIN, FLAG_ONEWAY, FLAG_ROUNDABOUT } from '../../src/data/dataset';
import { haversine, type LngLat } from '../../src/geo/geo';
import { analyseManeuvers, junctionInstruction } from '../../src/tasks/junctions';
import { generateTrack, maneuverText, trackJunctions, endText } from '../../src/tasks/track';
import { inStreet, onStreet, theStreet, toStreet as zurStreet } from '../../src/data/grammar';
import {
  applyMove, bestRemaining, canTurnAround, distanceToTarget, driveFrom, endNode, generateNavTask, idealPath, initialNavState, navSummary, navTotals, optionsAt, planStraightCrossings, planStraightUntil,
  ruleText, sid, startNode, stepsBackToPreviousStreet, straightOption, targetNodes, turnAroundOption, undoMove, NAV_LEVELS, type NavState, type NavTask,
} from '../../src/tasks/navsim';
import type { Step } from '../../src/routing/graph';
import { realDataset, seeded } from './helpers';

const CLASSES = ['residential', 'service', 'primary', 'secondary', 'tertiary', 'unclassified', 'motorway', 'motorway_link', 'trunk'];
const O: LngLat = [8.53, 52.02];
const toLL = ([x, y]: [number, number]): LngLat => [O[0] + x / 68600, O[1] + y / 111320];

/** Kleines Netz aus benannten Knoten (Meter) und Kanten [von, nach, Name, Klasse, Flags] */
function makeDataset(nodes: Record<string, [number, number]>, edges: [string, string, string, string?, number?][]) {
  const ids = Object.keys(nodes);
  const idx = new Map(ids.map((k, i) => [k, i]));
  const flat: number[] = [];
  for (const k of ids) {
    const p = toLL(nodes[k]);
    flat.push(Math.round(p[0] * 1e6), Math.round(p[1] * 1e6));
  }
  const names = [...new Set(edges.map((e) => e[2]).filter(Boolean))];
  const net = edges.map(([a, b, name, cls = 'residential', flags = FLAG_CAR | FLAG_MAIN]) => {
    const pa = toLL(nodes[a]);
    const pb = toLL(nodes[b]);
    return [idx.get(a)!, idx.get(b)!, name ? names.indexOf(name) : -1, CLASSES.indexOf(cls), flags, haversine(pa, pb), 30, []] as [number, number, number, number, number, number, number, number[]];
  });
  const streets = names.map((n, i) => ({ id: `s${i}`, name: n, d: [], len: 100, rank: 4, bbox: [0, 0, 0, 0] as [number, number, number, number], c: O, e: net.map((e, j) => (e[2] === i ? j : -1)).filter((j) => j >= 0), ax: 0, str: 1 }));
  const meta = { version: 1, city: 'Test', builtAt: '', source: '', osmDataTimestamp: '', attribution: '', bbox: [0, 0, 0, 0] as [number, number, number, number], classes: CLASSES, districts: [], report: { warnings: [] } };
  const ds = new Dataset(meta, { nodes: flat, edges: net }, streets, [], { features: [] });
  const node = (k: string) => idx.get(k)!;
  /** Schritt von Knoten a nach b */
  const step = (a: string, b: string): Step => {
    const eid = ds.edges.findIndex((e) => (e.from === node(a) && e.to === node(b)) || (e.from === node(b) && e.to === node(a)));
    if (eid < 0) throw new Error(`keine Kante ${a}-${b}`);
    return { edge: eid, forward: ds.edges[eid].from === node(a) };
  };
  const street = (n: string) => ds.byStreetName.get(n)![0].idx;
  return { ds, node, step, street };
}

/*
 * Hauptstraße von Süden (A) nach Norden (F), mit
 *  B: Einmündung rechts (Ostweg)
 *  G: Kurve ohne Abzweig
 *  C: Kreuzung (Querstraße)
 *  D: Zufahrt rechts (service) – zählt nicht
 *  E: Kreuzung (Westring links / Zielstraße rechts)
 *  F: Ende der Straße (Endstraße nach links und rechts)
 */
const net = makeDataset(
  { A: [0, 0], B: [0, 100], G: [15, 150], C: [0, 200], Cw: [-120, 200], Ce: [120, 200], D: [0, 300], Dx: [60, 300], E: [0, 400], W: [-120, 400], Z: [120, 400], Z2: [240, 400], F: [0, 500], Fw: [-120, 500], Fe: [120, 500], Ob: [120, 100] },
  [
    ['A', 'B', 'Hauptstraße'], ['B', 'G', 'Hauptstraße'], ['G', 'C', 'Hauptstraße'], ['C', 'D', 'Hauptstraße'], ['D', 'E', 'Hauptstraße'], ['E', 'F', 'Hauptstraße'],
    ['B', 'Ob', 'Ostweg'], ['Cw', 'C', 'Querstraße'], ['C', 'Ce', 'Querstraße'], ['D', 'Dx', '', 'service'],
    ['W', 'E', 'Westring'], ['E', 'Z', 'Zielstraße'], ['Z', 'Z2', 'Zielstraße'], ['Fw', 'F', 'Endstraße'], ['F', 'Fe', 'Endstraße'],
  ],
);
const { ds: tds, step } = net;
const text = (start: Step, steps: Step[], turn: 'rechts' | 'links' | 'geradeaus', toName?: string) => {
  const j = analyseManeuvers(tds, start, steps, [startNode(tds, steps[steps.length - 1])], [steps.length - 1]);
  return junctionInstruction(turn, j.maneuvers[0], toName);
};

describe('Fahranweisungen mit Kreuzungen und Einmündungen', () => {
  it('zählt Straßen auf der Abbiegeseite: Einmündung + Kreuzung → dritte Straße rechts', () => {
    const t = text(step('A', 'B'), [step('B', 'G'), step('G', 'C'), step('C', 'D'), step('D', 'E'), step('E', 'Z')], 'rechts', 'Zielstraße');
    expect(t).toBe('Nimm die dritte Straße rechts in die Zielstraße.');
  });
  it('Zufahrten (service) und Kurven ohne Abzweig zählen nicht', () => {
    const j = analyseManeuvers(tds, step('A', 'B'), [step('B', 'G'), step('G', 'C'), step('C', 'D'), step('D', 'E'), step('E', 'W')], [net.node('E')], [4]);
    // passiert: B (Einmündung rechts) und C (Kreuzung) – nicht G (Kurve) und nicht D (Zufahrt)
    expect(j.maneuvers[0].passed.map((p) => p.nodes)).toEqual([[net.node('B')], [net.node('C')]]);
    expect(j.maneuvers[0].passed[0]).toMatchObject({ left: false, right: true });
    expect(j.maneuvers[0].passed[1]).toMatchObject({ left: true, right: true });
    expect(j.maneuvers[0].at.kind).toBe('kreuzung');
  });
  it('nur auf der anderen Seite gelegene Einmündungen zählen beim Linksabbiegen nicht', () => {
    expect(text(step('A', 'B'), [step('B', 'G'), step('G', 'C'), step('C', 'D'), step('D', 'E'), step('E', 'W')], 'links')).toBe('Nimm die zweite Straße links.');
  });
  it('nur Kreuzungen dazwischen: „überquerst eine Kreuzung und biegst an der darauffolgenden … ab“', () => {
    expect(text(step('B', 'G'), [step('G', 'C'), step('C', 'D'), step('D', 'E'), step('E', 'W')], 'links', 'Westring')).toBe('Du überquerst eine Kreuzung und biegst an der darauffolgenden links ab in den Westring.');
  });
  it('nächste Kreuzung bzw. Einmündung ohne Zwischenstationen', () => {
    expect(text(step('C', 'D'), [step('D', 'E'), step('E', 'Z')], 'rechts')).toBe('An der nächsten Kreuzung biegst du rechts ab.');
    expect(text(step('A', 'B'), [step('B', 'Ob')], 'rechts', 'Ostweg')).toBe('Du biegst an der nächsten Einmündung rechts ab in den Ostweg.');
  });
  it('Straßenende (T-Kreuzung): „Am Ende der Straße …“', () => {
    expect(text(step('E', 'F'), [step('F', 'Fe')], 'rechts', 'Endstraße')).toBe('Am Ende der Straße biegst du rechts ab in die Endstraße.');
    expect(text(step('C', 'D'), [step('D', 'E'), step('E', 'F'), step('F', 'Fw')], 'links')).toBe('Du fährst bis zum Ende der Straße (vorbei an einer Kreuzung) und biegst dort links ab.');
  });
  it('lange Abschnitte bekommen die Meter nur als Ergänzung', () => {
    const j = analyseManeuvers(tds, step('A', 'B'), [step('B', 'G'), step('G', 'C'), step('C', 'D'), step('D', 'E'), step('E', 'Z')], [net.node('E')], [4]);
    const long = { ...j.maneuvers[0], dist: 900 };
    expect(junctionInstruction('rechts', long)).toBe('Nimm die dritte Straße rechts (nach ca. 900 m).');
  });
  it('echte Strecken: Anweisungen über Kreuzungen, stimmige Zählung', () => {
    const ds = realDataset();
    const rng = seeded(21);
    let total = 0;
    let junctionBased = 0;
    for (let i = 0; i < 40; i++) {
      const t = generateTrack(ds, { maneuvers: 5, rng });
      if (!t) continue;
      const j = trackJunctions(ds, t)!;
      expect(j.maneuvers).toHaveLength(t.maneuvers.length);
      t.maneuvers.forEach((m, k) => {
        const txt = maneuverText(m, true, j.maneuvers[k]);
        expect(txt.length).toBeGreaterThan(10);
        total++;
        if (!/^Nach ca\./.test(txt) && !/^Du fährst geradeaus weiter/.test(txt)) junctionBased++;
        const n = /Nimm die (\w+) Straße (rechts|links|halb rechts|halb links)/.exec(txt);
        if (n) {
          const side = n[2].endsWith('rechts') ? 'right' : 'left';
          const count = j.maneuvers[k].passed.filter((p) => p[side]).length + 1;
          expect(['erste', 'zweite', 'dritte', 'vierte', 'fünfte', 'sechste', 'siebte', 'achte', 'neunte', 'zehnte'][count - 1] ?? `${count}.`).toBe(n[1]);
        }
      });
      expect(endText(t, j)).toMatch(/hältst du nach ca\. .* an\.$/);
    }
    expect(total).toBeGreaterThan(150);
    expect(junctionBased / total).toBeGreaterThan(0.9);
  });
});

describe('Artikel für Straßennamen', () => {
  it('leitet das Geschlecht aus der Endung ab und rät sonst nicht', () => {
    expect(inStreet('Gütersloher Straße')).toBe('in die Gütersloher Straße');
    expect(inStreet('Ehlentruper Weg')).toBe('in den Ehlentruper Weg');
    expect(inStreet('Wöhrmannsfeld')).toBe('in das Wöhrmannsfeld');
    expect(inStreet('Am Preßwerk')).toBe('in die Straße „Am Preßwerk“');
    expect(onStreet('Jahnplatz')).toBe('auf dem Jahnplatz');
    expect(onStreet('Hohe Luft')).toBe('auf der Straße „Hohe Luft“');
    expect(theStreet('Staudenweg')).toBe('der Staudenweg');
    expect(zurStreet('Niederwall')).toBe('zum Niederwall');
  });
});

describe('Navigationssimulation (künstliches Netz)', () => {
  const task: NavTask = { start: step('A', 'B'), startStreet: 'Hauptstraße', target: net.street('Zielstraße'), targetName: 'Zielstraße', optimal: 0 };
  const dist = distanceToTarget(tds, task.target);
  const targets = targetNodes(tds, task.target);
  task.optimal = tds.edges[task.start.edge].len + dist[task.start.edge * 2 + (task.start.forward ? 1 : 0)];

  it('hält nur an Entscheidungsstellen – Kurven und Zufahrten werden durchfahren', () => {
    const s = initialNavState(tds, task, targets);
    // an B (Einmündung Ostweg) ist zu entscheiden
    expect(endNode(tds, s.cur)).toBe(net.node('B'));
    const r = driveFrom(tds, step('B', 'G'), targets);
    // durch die Kurve G bis zur Kreuzung C
    expect(endNode(tds, r.steps[r.steps.length - 1])).toBe(net.node('C'));
    expect(r.stop).toBe('entscheidung');
    // D hat nur eine Zufahrt: kein Halt, weiter bis E = Ziel (Zielstraße beginnt dort)
    const r2 = driveFrom(tds, step('C', 'D'), targets);
    expect(endNode(tds, r2.steps[r2.steps.length - 1])).toBe(net.node('E'));
    expect(r2.stop).toBe('ziel');
  });
  it('Möglichkeiten mit Richtung und Namen, von links nach rechts', () => {
    const opts = optionsAt(tds, step('G', 'C'), dist);
    expect(opts.map((o) => `${o.turn}:${o.name}`)).toEqual(['links:Querstraße', 'geradeaus:Hauptstraße', 'rechts:Querstraße']);
    // geradeaus ist der kürzeste Weg zum Ziel
    const best = opts.reduce((a, b) => (b.value < a.value ? b : a));
    expect(best.turn).toBe('geradeaus');
  });
  it('falsche Entscheidung: Umweg erkannt; Rückgängig stellt Position, Richtung und Statistik wieder her', () => {
    let s = initialNavState(tds, task, targets);
    const before = { cur: s.cur, len: s.len, path: s.path.length };
    const wrong = applyMove(tds, s, { steps: driveFrom(tds, step('B', 'Ob'), targets).steps, kind: 'abbiegen', label: 'rechts (Ostweg)' }, dist, targets);
    expect(wrong.decision.ok).toBe(false);
    expect(wrong.decision.best).toContain('geradeaus');
    s = wrong.state;
    expect(s.decisions).toHaveLength(1);
    s = undoMove(s);
    expect(s.cur).toEqual(before.cur);
    expect(s.len).toBe(before.len);
    expect(s.path).toHaveLength(before.path);
    expect(s.decisions).toHaveLength(0);
    expect(s.undone).toHaveLength(1);
    expect(s.undos).toBe(1);
    // richtiger Weg danach
    const ok = applyMove(tds, s, { steps: driveFrom(tds, step('B', 'G'), targets).steps, kind: 'abbiegen', label: 'geradeaus' }, dist, targets);
    expect(ok.decision.ok).toBe(true);
    const sum = navSummary(task, ok.state);
    expect(sum).toMatchObject({ decisions: 1, correct: 1, wrong: 0, undone: 1, undos: 1, reached: false });
  });
  it('„Geradeaus bis Straße X“ mit Erreichbarkeitsprüfung', () => {
    const at = step('A', 'B');
    const r = planStraightUntil(tds, at, 'Querstraße', targets);
    expect(r.ok).toBe(true);
    if (r.ok) expect(endNode(tds, r.steps[r.steps.length - 1])).toBe(net.node('C'));
    const bad = planStraightUntil(tds, at, 'Gibtsnichtstraße', targets);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/keine bekannte Straße/);
    // Endstraße liegt hinter dem Ziel: vorher ist das Ziel erreicht
    const t2 = planStraightUntil(tds, step('C', 'D'), 'Ostweg', targets);
    expect(t2.ok).toBe(false);
  });
  it('„über N Kreuzungen geradeaus“ hält an der folgenden Entscheidung', () => {
    const r = planStraightCrossings(tds, step('A', 'B'), 1, targets);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(endNode(tds, r.steps[r.steps.length - 1])).toBe(net.node('C'));
      expect(r.stop).toBe('entscheidung');
    }
  });
  it('Wenden: erlaubt auf normalen Straßen, nicht in Einbahnstraßen', () => {
    expect(canTurnAround(tds, step('B', 'G'))).toBe(true);
    expect(turnAroundOption(tds, step('B', 'G'), dist)?.turn).toBe('wenden');
    const one = makeDataset({ A: [0, 0], B: [0, 100], C: [0, 200], X: [100, 100] }, [
      ['A', 'B', 'Einbahn', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['B', 'C', 'Einbahn', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['B', 'X', 'Quer'],
    ]);
    expect(canTurnAround(one.ds, one.step('A', 'B'))).toBe(false);
    // Einbahnstraße gegen die Richtung ist keine Möglichkeit
    const d = distanceToTarget(one.ds, one.street('Quer'));
    expect(d[one.step('C', 'B').edge * 2 + 0]).toBe(Infinity);
  });
  it('Zurück zur vorherigen Straße und Gesamtstatistik', () => {
    let s = initialNavState(tds, task, targets);
    s = applyMove(tds, s, { steps: driveFrom(tds, step('B', 'Ob'), targets).steps, kind: 'abbiegen', label: 'rechts' }, dist, targets).state;
    expect(stepsBackToPreviousStreet(tds, s)).toEqual({ count: 1, name: 'Hauptstraße' });
    const totals = navTotals([
      { itemId: 'route:nav:s1', detail: { reached: true, decisions: 5, correct: 4, wrong: 1, helps: 1, undos: 2, len: 1200 } },
      { itemId: 'route:nav:s2', detail: { reached: false, decisions: 3, correct: 1, wrong: 2, helps: 0, undos: 0, len: 800 } },
      { itemId: 'location:x', detail: { reached: true } },
    ]);
    expect(totals).toEqual({ runs: 2, reached: 1, decisions: 8, correct: 5, wrong: 3, helps: 1, undos: 2, len: 2000 });
  });
});

describe('Navigationssimulation (echtes Netz)', () => {
  it('der ideale Weg erreicht jedes Ziel ohne Fehlentscheidung und in kürzester Länge', () => {
    const ds = realDataset();
    const rng = seeded(5);
    for (let i = 0; i < 8; i++) {
      const task = generateNavTask(ds, { rng, level: NAV_LEVELS.nah })!;
      expect(task).not.toBeNull();
      const dist = distanceToTarget(ds, task.target);
      const tn = targetNodes(ds, task.target);
      let s = initialNavState(ds, task, tn);
      for (let k = 0; k < 150 && s.status === 'fahrt'; k++) {
        const opts = optionsAt(ds, s.cur, dist, tn).filter((o) => !o.rule);
        const cand = opts.length ? opts : [turnAroundOption(ds, s.cur, dist, tn)!];
        const best = cand.reduce((a, b) => (b.value < a.value ? b : a));
        s = applyMove(ds, s, { steps: driveFrom(ds, best.step, tn).steps, kind: 'abbiegen', label: best.turn }, dist, tn).state;
      }
      const sum = navSummary(task, s);
      expect(sum.reached).toBe(true);
      expect(sum.wrong).toBe(0);
      expect(sum.overrides).toBe(0);
      expect(sum.len).toBeLessThanOrEqual(Math.round(task.optimal) + 1);
      expect(sum.score).toBeGreaterThan(0.99);
      // idealPath entspricht derselben Länge
      const ideal = [task.start, ...idealPath(ds, task.start, dist, tn)];
      expect(Math.abs(ideal.reduce((a, st) => a + ds.edges[st.edge].len, 0) - task.optimal)).toBeLessThan(1);
    }
  });
});

/*
 * Kartenregeln übergehen: Hauptweg von Süden (A) nach Norden (C). An B links der Einbahnweg
 * (nur von W nach B befahrbar), rechts die Ostgasse. Ziel: Zielweg westlich von W. Erlaubt geht es
 * nur außen herum über C – Nordweg – Westweg.
 */
describe('Navigationssimulation: Kartenregeln übergehen', () => {
  const r = makeDataset(
    { A: [0, 0], B: [0, 100], C: [0, 200], W: [-120, 100], Z: [-240, 100], E: [120, 100], Cw: [-120, 200], E2: [240, 100] },
    [
      ['A', 'B', 'Hauptweg'], ['B', 'C', 'Hauptweg'],
      ['W', 'B', 'Einbahnweg', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['B', 'E', 'Ostgasse'], ['E', 'E2', 'Ostgasse'],
      ['C', 'Cw', 'Nordweg'], ['Cw', 'W', 'Westweg'], ['W', 'Z', 'Zielweg'],
    ],
  );
  const target = r.street('Zielweg');
  const dist = distanceToTarget(r.ds, target);
  const tn = targetNodes(r.ds, target);
  const start = r.step('A', 'B');
  const task: NavTask = { start, startStreet: 'Hauptweg', target, targetName: 'Zielweg', optimal: r.ds.edges[start.edge].len + dist[sid(start)] };

  it('bietet links, geradeaus, rechts und Wenden an – auch gegen die Einbahnstraße (markiert)', () => {
    const opts = optionsAt(r.ds, start, dist, tn);
    expect(opts.map((o) => `${o.turn}:${o.name}:${o.rule ?? ''}`)).toEqual(['links:Einbahnweg:einbahn', 'geradeaus:Hauptweg:', 'rechts:Ostgasse:']);
    const ta = turnAroundOption(r.ds, start, dist, tn);
    expect(ta).toMatchObject({ turn: 'wenden' });
    expect(ta!.rule).toBeUndefined();
    // die Empfehlung bleibt die erlaubte Route
    expect(Math.min(...opts.filter((o) => !o.rule).map((o) => o.value))).toBeCloseTo(task.optimal - r.ds.edges[start.edge].len, 0);
  });

  it('übergangene Einbahnstraße: erreicht das Ziel, wird vermerkt, zählt nicht als Fehler', () => {
    const s0 = initialNavState(r.ds, task, tn);
    expect(endNode(r.ds, s0.cur)).toBe(r.node('B'));
    const left = optionsAt(r.ds, s0.cur, dist, tn).find((o) => o.rule === 'einbahn')!;
    const m = applyMove(r.ds, s0, { steps: driveFrom(r.ds, left.step, tn).steps, kind: 'abbiegen', label: 'links (Einbahnweg)' }, dist, tn);
    expect(m.decision).toMatchObject({ ok: true, rule: 'einbahn' });
    expect(m.decision.best).toContain('geradeaus');
    expect(m.state.status).toBe('ziel');
    const sum = navSummary(task, m.state);
    expect(sum).toMatchObject({ reached: true, wrong: 0, overrides: 1 });
    // kürzer als der erlaubte Weg – die Effizienz bleibt bei höchstens 100 %
    expect(sum.len).toBeLessThan(sum.optimal);
    expect(sum.score).toBe(1);
  });

  it('Regel übergangen und dabei ein Umweg: wird trotzdem als Umweg bewertet', () => {
    // Ziel Nordweg: geradeaus 100 m; gegen die Einbahnstraße + Westweg 220 m
    const t2 = r.street('Nordweg');
    const d2 = distanceToTarget(r.ds, t2);
    const tn2 = targetNodes(r.ds, t2);
    const contra = r.step('B', 'W');
    expect(d2[sid(contra)]).toBe(Infinity);
    // beste erlaubte Fortsetzung nach der übergangenen Regel: über den Westweg
    expect(bestRemaining(r.ds, contra, d2, tn2)).toBeCloseTo(100, 0);
    const s: NavState = { cur: r.step('A', 'B'), path: [r.step('A', 'B')], len: 100, decisions: [], undone: [], history: [], helps: 0, undos: 0, status: 'fahrt' };
    const m = applyMove(r.ds, s, { steps: [contra], kind: 'abbiegen', label: 'links' }, d2, tn2);
    expect(m.decision.rule).toBe('einbahn');
    expect(m.decision.ok).toBe(false);
    expect(m.decision.detour).toBeGreaterThan(100);
    expect(m.decision.detour).toBeLessThan(140);
  });

  it('einzige Weiterfahrt verboten: anhalten und selbst entscheiden lassen; bei laufender Geisterfahrt weiterfahren', () => {
    const one = makeDataset({ A: [0, 0], B: [0, 100], C: [0, 200], D: [0, 300], X: [100, 300] }, [
      ['A', 'B', 'Zufahrt'],
      ['C', 'B', 'Einbahn', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['D', 'C', 'Einbahn', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['D', 'X', 'Quer'],
    ]);
    const t = one.street('Quer');
    const targetsQ = targetNodes(one.ds, t);
    // legal an B angekommen: geradeaus nur gegen die Einbahnstraße → Halt (früher: Sackgasse)
    const r1 = driveFrom(one.ds, one.step('A', 'B'), targetsQ);
    expect(r1.stop).toBe('entscheidung');
    expect(optionsAt(one.ds, one.step('A', 'B'))[0].rule).toBe('einbahn');
    // schon gegen die Einbahnstraße unterwegs: an C ohne Abzweig weiter bis D (Ziel)
    const r2 = driveFrom(one.ds, one.step('B', 'C'), targetsQ);
    expect(r2.stop).toBe('ziel');
    expect(endNode(one.ds, r2.steps[r2.steps.length - 1])).toBe(one.node('D'));
  });

  it('Wenden überall – markiert in Einbahnstraße, Kreisverkehr und auf Kraftfahrstraßen; nie auf getrennten Autobahn-Fahrbahnen', () => {
    const w = makeDataset({ A: [0, 0], B: [0, 100], C: [0, 200], D: [0, 300], E: [0, 400], F: [0, 500] }, [
      ['A', 'B', 'Einbahn', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['B', 'C', 'Ring', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY | FLAG_ROUNDABOUT],
      ['C', 'D', 'Bundesstraße', 'trunk'],
      ['D', 'E', 'Autobahn', 'motorway', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['E', 'F', 'Wohnweg'],
    ]);
    expect(turnAroundOption(w.ds, w.step('A', 'B'))?.rule).toBe('einbahn');
    expect(turnAroundOption(w.ds, w.step('B', 'C'))?.rule).toBe('einbahn');
    expect(ruleText('einbahn', true)).toMatch(/Kreisverkehr/);
    expect(turnAroundOption(w.ds, w.step('C', 'D'))?.rule).toBe('wendeverbot');
    expect(turnAroundOption(w.ds, w.step('D', 'E'))).toBeNull();
    expect(turnAroundOption(w.ds, w.step('E', 'F'))?.rule).toBeUndefined();
    // keine Geisterfahrt auf die Autobahn: vom Wohnweg aus gibt es dort keine Weiterfahrt
    expect(optionsAt(w.ds, w.step('F', 'E'))).toHaveLength(0);
  });

  it('Abbiegeverbot laut Karte: Möglichkeit bleibt, markiert; „geradeaus“ bevorzugt die erlaubte Fahrbahn', () => {
    const t = makeDataset({ A: [0, 0], B: [0, 100], C: [0, 200], L: [-100, 100], R: [100, 100] }, [['A', 'B', 'Hauptweg'], ['B', 'C', 'Hauptweg'], ['B', 'L', 'Linksweg'], ['B', 'R', 'Rechtsweg']]);
    const ab = t.step('A', 'B');
    t.ds.turnRules.set(`${ab.edge}|${t.node('B')}`, { no: new Set([t.step('B', 'L').edge]), only: new Set() });
    const opts = optionsAt(t.ds, ab);
    expect(opts.map((o) => `${o.turn}:${o.rule ?? ''}`)).toEqual(['links:abbiegeverbot', 'geradeaus:', 'rechts:']);
    // getrennte Fahrbahnen derselben Straße: geradeaus = erlaubte Fahrbahn, Gegenfahrbahn kein Halt
    const dual = makeDataset({ A: [0, 0], B: [0, 100], P: [8, 200], Q: [-8, 200], C: [0, 300] }, [
      ['A', 'B', 'Allee'],
      ['B', 'P', 'Allee', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['P', 'C', 'Allee', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['C', 'Q', 'Allee', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
      ['Q', 'B', 'Allee', 'residential', FLAG_CAR | FLAG_MAIN | FLAG_ONEWAY],
    ]);
    const so = straightOption(dual.ds, dual.step('A', 'B'));
    expect(so?.rule).toBeUndefined();
    expect(so?.step).toEqual(dual.step('B', 'P'));
    expect(optionsAt(dual.ds, dual.step('A', 'B')).some((o) => o.rule === 'einbahn')).toBe(true);
    const drive = driveFrom(dual.ds, dual.step('A', 'B'), new Set([dual.node('C')]));
    expect(drive.stop).toBe('ziel');
  });

  it('alte gespeicherte Stände ohne Regelvermerk bleiben gültig', () => {
    const s: NavState = { ...initialNavState(r.ds, task, tn), decisions: [{ node: 1, kind: 'abbiegen', label: 'links', ok: true, detour: 0, best: '' }] };
    expect(navSummary(task, s).overrides).toBe(0);
    expect(idealPath(r.ds, s.cur, dist, tn).length).toBeGreaterThan(0);
  });
});
