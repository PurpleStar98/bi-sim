/**
 * Navigationssimulation: Ein Pfeil fährt auf dem echten Straßennetz und hält an jeder relevanten
 * Entscheidungsstelle (Kreuzung/Einmündung mit mehreren befahrbaren Möglichkeiten). Kurven,
 * Zufahrten und Stellen ohne Wahl werden automatisch durchfahren.
 *
 * Angeboten wird jede tatsächlich vorhandene Weiterfahrt – auch gegen eine Einbahnstraße oder ein
 * Abbiegeverbot laut Kartendaten. Solche Möglichkeiten tragen `rule`, bleiben aber wählbar (die
 * Kartendaten können falsch oder veraltet sein). Ausnahme: getrennte Fahrbahnen von Autobahn und
 * Schnellstraße (Leitplanke) – dort gibt es keine Geisterfahrt und kein Wenden.
 *
 * Reine Logik ohne UI – der Zustand ist serialisierbar (Fortsetzen nach Neuladen) und testbar.
 */
import type { Dataset, Edge } from '../data/dataset';
import { FLAG_CAR, FLAG_MAIN, FLAG_ROUNDABOUT } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { bearing, haversine, pointAlong, type LngLat } from '../geo/geo';
import { canTraverse, type Step } from '../routing/graph';
import { isRelevantBranch } from './junctions';
import { theStreet } from '../data/grammar';
import { pickSimStart, type SimStart } from './routeTasks';

export type NavTurn = 'scharf links' | 'links' | 'halb links' | 'geradeaus' | 'halb rechts' | 'rechts' | 'scharf rechts' | 'wenden';
/** Laut Kartendaten nicht erlaubt: gegen die Einbahnstraße, Abbiegeverbot, Wenden verboten */
export type NavRule = 'einbahn' | 'abbiegeverbot' | 'wendeverbot';

export interface NavTask {
  /** erster Schritt: Der Pfeil startet am Anfang dieser Kante */
  start: Step;
  startStreet: string;
  /** Zielstraße (Index in ds.streets) */
  target: number;
  targetName: string;
  /** kürzeste befahrbare Strecke vom Start bis zur Zielstraße (Meter) */
  optimal: number;
}

export interface NavOption {
  step: Step;
  /** geografische Richtung, in die es an der Kreuzung losgeht (0 = Norden, 90 = Osten …) – unabhängig von der Fahrtrichtung */
  heading: number;
  /** Fahrmanöver: Winkel relativ zur Ankunftsrichtung (− links, + rechts) */
  angle: number;
  turn: NavTurn;
  name: string;
  /** Strecke bis zum Ziel über diese Möglichkeit (Infinity = Ziel nicht erreichbar) */
  value: number;
  /** Verstößt gegen eine Regel der Kartendaten – trotzdem wählbar */
  rule?: NavRule;
}

export interface NavDecision {
  /** Knoten, an dem entschieden wurde */
  node: number;
  kind: 'abbiegen' | 'geradeaus-bis' | 'kreuzungen' | 'wenden';
  label: string;
  ok: boolean;
  /** Umweg gegenüber der besten Möglichkeit (Meter) */
  detour: number;
  best: string;
  /** Kartenregel, die mit dieser Entscheidung übergangen wurde (ältere Stände: fehlt) */
  rule?: NavRule;
}

export interface NavSnapshot {
  cur: Step;
  pathLen: number;
  len: number;
  decisions: number;
}

export interface NavState {
  /** zuletzt befahrene Kante; der Pfeil steht an ihrem Ende */
  cur: Step;
  /** alle befahrenen Schritte (inkl. Start) */
  path: Step[];
  /** gefahrene Strecke (Meter) */
  len: number;
  decisions: NavDecision[];
  /** rückgängig gemachte Entscheidungen (zählen nicht als richtig/falsch) */
  undone: NavDecision[];
  history: NavSnapshot[];
  helps: number;
  undos: number;
  /** aufgedeckte Orientierungshinweise (ältere Stände: fehlt) */
  clues?: number;
  status: 'fahrt' | 'ziel' | 'aufgegeben';
}

const LINK = /_link$/;
/** Mit dem Auto befahrbar und Teil des Hauptnetzes */
export const navDrivable = (e: Edge) => (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0;
export const endNode = (ds: Dataset, s: Step) => (s.forward ? ds.edges[s.edge].to : ds.edges[s.edge].from);
export const startNode = (ds: Dataset, s: Step) => (s.forward ? ds.edges[s.edge].from : ds.edges[s.edge].to);
const reverse = (s: Step): Step => ({ edge: s.edge, forward: !s.forward });
const coordsOf = (ds: Dataset, s: Step): LngLat[] => (s.forward ? ds.edges[s.edge].coords : ds.edges[s.edge].coords.slice().reverse());
const norm = (a: number) => ((a + 540) % 360) - 180;
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function outHeading(ds: Dataset, s: Step, d = 20): number {
  const c = coordsOf(ds, s);
  return bearing(c[0], pointAlong(c, Math.min(d, Math.max(1, ds.edges[s.edge].len))));
}
export function inHeading(ds: Dataset, s: Step, d = 20): number {
  const c = coordsOf(ds, s);
  return bearing(pointAlong(c, Math.max(0, ds.edges[s.edge].len - d)), c[c.length - 1]);
}

export function turnName(angle: number): NavTurn {
  const a = Math.abs(angle);
  if (a < 25) return 'geradeaus';
  const side = angle > 0 ? 'rechts' : 'links';
  if (a < 60) return `halb ${side}` as NavTurn;
  if (a <= 140) return side;
  return `scharf ${side}` as NavTurn;
}

// ------------------------------------------------------------------------------------- Entfernung zum Ziel

/** Knoten, an denen die Zielstraße erreicht ist */
export function targetNodes(ds: Dataset, target: number): Set<number> {
  const s = new Set<number>();
  for (const eid of ds.streets[target].e) {
    const e = ds.edges[eid];
    if (!navDrivable(e)) continue;
    s.add(e.from);
    s.add(e.to);
  }
  return s;
}

/** Index eines Fahrzustands (Kante + Richtung) */
export const sid = (s: Step) => s.edge * 2 + (s.forward ? 1 : 0);
const fromSid = (id: number): Step => ({ edge: id >> 1, forward: (id & 1) === 1 });

/** Darf hier gewendet werden? (nicht auf Autobahn/Kraftfahrstraße, nicht im Kreisverkehr, nicht in Einbahnstraßen) */
export function canTurnAround(ds: Dataset, cur: Step): boolean {
  const e = ds.edges[cur.edge];
  if (/^(motorway|trunk)/.test(e.cls) || e.flags & FLAG_ROUNDABOUT) return false;
  return canTraverse(e, !cur.forward, 'car-dist');
}

const oneway = (e: Edge) => !canTraverse(e, true, 'car-dist') || !canTraverse(e, false, 'car-dist');
/** Getrennte Richtungsfahrbahn von Autobahn/Schnellstraße (inkl. Auf- und Abfahrten): baulich nur in Fahrtrichtung */
export const separatedCarriageway = (e: Edge) => /^motorway/.test(e.cls) || (/^trunk/.test(e.cls) && oneway(e));

/** Welche Kartenregel verletzt die Weiterfahrt von `cur` nach `nx`? (undefined = erlaubt) */
export function ruleOf(ds: Dataset, cur: Step, nx: Step): NavRule | undefined {
  if (!canTraverse(ds.edges[nx.edge], nx.forward, 'car-dist')) return 'einbahn';
  if (nx.edge === cur.edge && nx.forward !== cur.forward) return canTurnAround(ds, cur) ? undefined : 'wendeverbot';
  if (!ds.turnAllowed(cur.edge, endNode(ds, cur), nx.edge)) return 'abbiegeverbot';
  return undefined;
}

/** Erste Kartenregel, die eine Folge von Schritten ab `from` verletzt */
export function moveRule(ds: Dataset, from: Step, steps: Step[]): NavRule | undefined {
  let prev = from;
  for (const st of steps) {
    const r = ruleOf(ds, prev, st);
    if (r) return r;
    prev = st;
  }
  return undefined;
}

/** Kurztext zu einer übergangenen Regel */
export function ruleText(rule: NavRule, roundabout = false): string {
  if (rule === 'einbahn') return roundabout ? 'Kreisverkehr – laut Karte nur in Fahrtrichtung' : 'laut Karte Einbahnstraße';
  if (rule === 'abbiegeverbot') return 'laut Karte Abbiegeverbot';
  return 'laut Karte Wenden nicht erlaubt';
}

/**
 * Mögliche Weiterfahrten am Ende von `cur` (ohne Winkel): befahrbar, Abbiegeregeln beachtet, kein Wenden.
 * Zufahrten und kurze unbenannte Stummel zählen nur, wenn es sonst nichts gibt.
 */
export function movesFrom(ds: Dataset, cur: Step): Step[] {
  const v = endNode(ds, cur);
  const all: Step[] = [];
  const main: Step[] = [];
  for (const eid of ds.adj[v]) {
    if (eid === cur.edge) continue;
    const e = ds.edges[eid];
    const forward = e.from === v;
    if (!navDrivable(e) || !canTraverse(e, forward, 'car-dist') || !ds.turnAllowed(cur.edge, v, eid)) continue;
    const st = { edge: eid, forward };
    all.push(st);
    if (isRelevantBranch(ds, e) || LINK.test(e.cls)) main.push(st);
  }
  return main.length ? main : all;
}

/**
 * Alle tatsächlich vorhandenen Weiterfahrten am Ende von `cur` – ohne Rücksicht auf Einbahnstraßen
 * und Abbiegeverbote (außer auf getrennten Fahrbahnen von Autobahn/Schnellstraße), ohne Wenden.
 */
export function physicalMovesFrom(ds: Dataset, cur: Step): Step[] {
  const v = endNode(ds, cur);
  const all: Step[] = [];
  const main: Step[] = [];
  for (const eid of ds.adj[v]) {
    if (eid === cur.edge) continue;
    const e = ds.edges[eid];
    const forward = e.from === v;
    if (!navDrivable(e) || (separatedCarriageway(e) && !canTraverse(e, forward, 'car-dist'))) continue;
    const st = { edge: eid, forward };
    all.push(st);
    if (isRelevantBranch(ds, e) || LINK.test(e.cls)) main.push(st);
  }
  return main.length ? main : all;
}

/**
 * Rückwärts-Dijkstra über Fahrzustände: Strecke (Meter), die nach dem Befahren eines Schritts noch
 * mindestens bis zur Zielstraße nötig ist. Beachtet Einbahnstraßen und Abbiegeverbote; gewendet
 * wird nur, wo es nicht anders weitergeht (Sackgasse).
 */
export function distanceToTarget(ds: Dataset, target: number): Float64Array {
  const n = ds.edges.length * 2;
  const dist = new Float64Array(n).fill(Infinity);
  const targets = targetNodes(ds, target);
  const hd: number[] = [];
  const hi: number[] = [];
  const swap = (i: number, j: number) => {
    [hd[i], hd[j]] = [hd[j], hd[i]];
    [hi[i], hi[j]] = [hi[j], hi[i]];
  };
  const push = (d: number, id: number) => {
    hd.push(d);
    hi.push(id);
    let i = hd.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hd[p] <= hd[i]) break;
      swap(i, p);
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const top: [number, number] = [hd[0], hi[0]];
    const ld = hd.pop()!;
    const lid = hi.pop()!;
    if (hd.length) {
      hd[0] = ld;
      hi[0] = lid;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < hd.length && hd[l] < hd[m]) m = l;
        if (r < hd.length && hd[r] < hd[m]) m = r;
        if (m === i) break;
        swap(m, i);
        i = m;
      }
    }
    return top;
  };
  // Ziel: jeder Schritt, der an der Zielstraße endet
  for (const v of targets)
    for (const eid of ds.adj[v]) {
      const e = ds.edges[eid];
      if (!navDrivable(e) || e.from === e.to) continue;
      const st: Step = { edge: eid, forward: e.to === v };
      if (!canTraverse(e, st.forward, 'car-dist')) continue;
      dist[sid(st)] = 0;
      push(0, sid(st));
    }
  const done = new Uint8Array(n);
  const movesCache = new Map<number, Step[]>();
  while (hd.length) {
    const [d, id] = pop();
    if (done[id]) continue;
    done[id] = 1;
    const nx = fromSid(id);
    const u = startNode(ds, nx);
    if (targets.has(u)) continue; // wer an u ankommt, ist bereits am Ziel
    const len = ds.edges[nx.edge].len;
    // Vorgänger: Schritte, die an u ankommen und von denen aus `nx` eine erlaubte Weiterfahrt ist
    for (const eid of ds.adj[u]) {
      const e = ds.edges[eid];
      if (!navDrivable(e)) continue;
      const pre: Step = { edge: eid, forward: e.to === u };
      if (e.from === e.to || !canTraverse(e, pre.forward, 'car-dist')) continue;
      const pid = sid(pre);
      if (done[pid]) continue;
      let moves = movesCache.get(pid);
      if (!moves) movesCache.set(pid, (moves = movesFrom(ds, pre)));
      const allowed = moves.length ? moves.some((m) => m.edge === nx.edge && m.forward === nx.forward) : eid === nx.edge && nx.forward !== pre.forward && canTurnAround(ds, pre);
      if (!allowed) continue;
      const nd = d + len;
      if (nd < dist[pid]) {
        dist[pid] = nd;
        push(nd, pid);
      }
    }
  }
  return dist;
}

// ------------------------------------------------------------------------------------- Möglichkeiten

/**
 * Alle Weiterfahrten am Ende von `cur` (ohne Wenden), von links nach rechts sortiert. Erlaubte und
 * laut Kartendaten verbotene (mit `rule`) – der Nutzer darf Kartenregeln übergehen.
 */
export function optionsAt(ds: Dataset, cur: Step, dist?: Float64Array, targets?: Set<number>): NavOption[] {
  const inH = inHeading(ds, cur);
  const legal = movesFrom(ds, cur);
  const ok = new Set(legal.map(sid));
  const moves = [...legal, ...physicalMovesFrom(ds, cur).filter((m) => !ok.has(sid(m)))];
  return moves
    .map((step): NavOption => {
      const heading = outHeading(ds, step);
      const angle = norm(heading - inH);
      const e = ds.edges[step.edge];
      const rule = ok.has(sid(step)) ? undefined : ruleOf(ds, cur, step);
      return { step, heading, angle, turn: turnName(angle), name: ds.edgeName(e), value: dist ? e.len + bestRemaining(ds, step, dist, targets) : NaN, ...(rule ? { rule } : {}) };
    })
    .sort((a, b) => a.angle - b.angle);
}

/**
 * Möglichkeit „Wenden“ an der aktuellen Stelle – immer, außer auf getrennten Fahrbahnen von
 * Autobahn/Schnellstraße. Ist Wenden laut Kartendaten nicht erlaubt, trägt sie `rule`.
 */
export function turnAroundOption(ds: Dataset, cur: Step, dist?: Float64Array, targets?: Set<number>): NavOption | null {
  const e = ds.edges[cur.edge];
  if (separatedCarriageway(e)) return null;
  const step = reverse(cur);
  const rule = ruleOf(ds, cur, step);
  return { step, heading: outHeading(ds, step), angle: 180, turn: 'wenden', name: ds.edgeName(e), value: dist ? e.len + bestRemaining(ds, step, dist, targets) : NaN, ...(rule ? { rule } : {}) };
}

/**
 * Beste Restentfernung vom aktuellen Zustand aus. Steht man nach einer übergangenen Regel in einem
 * laut Karte verbotenen Zustand (gegen die Einbahnstraße), zählt die beste Fortsetzung ab hier.
 */
export function bestRemaining(ds: Dataset, cur: Step, dist: Float64Array, targets?: Set<number>): number {
  if (targets?.has(endNode(ds, cur))) return 0;
  const d = dist[sid(cur)];
  if (Number.isFinite(d)) return d;
  let best = Infinity;
  for (const m of [...movesFrom(ds, cur), ...physicalMovesFrom(ds, cur), reverse(cur)]) {
    const r = dist[sid(m)];
    if (Number.isFinite(r)) best = Math.min(best, ds.edges[m.edge].len + r);
  }
  return best;
}

/** Eine Möglichkeit ist nur die Gegenfahrbahn derselben Straße (getrennte Fahrbahnen) – kein Grund anzuhalten */
const isTwinCarriageway = (o: NavOption, opts: NavOption[]) => !!o.rule && !!o.name && opts.some((l) => !l.rule && l.name === o.name && Math.abs(norm(l.angle - o.angle)) < 45);

// ------------------------------------------------------------------------------------- Fahren

export type StopReason = 'entscheidung' | 'ziel' | 'sackgasse' | 'limit';

/**
 * Ab `first` fahren, bis eine Entscheidung nötig ist (≥ 2 Möglichkeiten), das Ziel erreicht ist
 * oder es nicht weitergeht. Kurven und Namenswechsel ohne Abzweig werden durchfahren.
 */
export function driveFrom(ds: Dataset, first: Step, targets: Set<number>, maxSteps = 400): { steps: Step[]; stop: StopReason } {
  const steps: Step[] = [first];
  const seen = new Set<number>([first.edge]);
  let cur = first;
  for (let i = 0; i < maxSteps; i++) {
    const v = endNode(ds, cur);
    if (targets.has(v)) return { steps, stop: 'ziel' };
    const opts = optionsAt(ds, cur);
    if (!opts.length) return { steps, stop: 'sackgasse' };
    const relevant = opts.filter((o) => !isTwinCarriageway(o, opts));
    if (relevant.length > 1) return { steps, stop: 'entscheidung' };
    const only = relevant[0];
    // Einzige Weiterfahrt verstößt gegen eine Kartenregel: der Nutzer entscheidet selbst –
    // außer man fährt ohnehin schon gegen die Einbahnstraße und es geht nur so weiter
    if (only.rule && !(only.rule === 'einbahn' && !canTraverse(ds.edges[cur.edge], cur.forward, 'car-dist'))) return { steps, stop: 'entscheidung' };
    const nx = only.step;
    if (seen.has(nx.edge)) return { steps, stop: 'entscheidung' }; // Schleife: lieber anhalten
    seen.add(nx.edge);
    steps.push(nx);
    cur = nx;
  }
  return { steps, stop: 'limit' };
}

/** Geradeaus-Möglichkeit an einer Kreuzung: kleiner Winkel, gleiche Straße bevorzugt */
export function straightOption(ds: Dataset, cur: Step): NavOption | null {
  const name = ds.edgeName(ds.edges[cur.edge]);
  const opts = optionsAt(ds, cur);
  let cand = opts.filter((o) => Math.abs(o.angle) < 35 || (o.name === name && name !== '' && Math.abs(o.angle) < 50));
  // erlaubte Weiterfahrt bevorzugen; die Gegenfahrbahn derselben Straße ist kein „geradeaus“
  if (cand.some((o) => !o.rule)) cand = cand.filter((o) => !isTwinCarriageway(o, opts));
  if (!cand.length) return null;
  cand.sort((a, b) => Number(!!a.rule) - Number(!!b.rule) || Number(b.name === name) - Number(a.name === name) || Math.abs(a.angle) - Math.abs(b.angle));
  // zwei fast gleich gerade (gleich erlaubte) Möglichkeiten ohne Namensbezug: nicht eindeutig
  if (cand.length > 1 && cand[0].name !== name && !cand[0].rule === !cand[1].rule && Math.abs(Math.abs(cand[0].angle) - Math.abs(cand[1].angle)) < 10) return null;
  return cand[0];
}

export type PlanResult = { ok: true; steps: Step[]; stop: StopReason; crossings: number } | { ok: false; reason: string };

/** Liegt am Knoten eine befahrbare Straße mit diesem Namen? */
function nodeHasStreet(ds: Dataset, v: number, name: string): boolean {
  return ds.adj[v].some((eid) => ds.edgeName(ds.edges[eid]) === name && navDrivable(ds.edges[eid]));
}

/**
 * „Geradeaus bis Straße X“: so lange geradeaus, bis eine Kreuzung mit X erreicht ist.
 * Prüft vorher, ob X so überhaupt erreichbar ist (sonst ok: false mit Begründung).
 */
export function planStraightUntil(ds: Dataset, cur: Step, name: string, targets: Set<number>, maxLen = 8000): PlanResult {
  const want = name.trim();
  if (!want) return { ok: false, reason: 'Bitte einen Straßennamen eingeben.' };
  if (!ds.byStreetName.has(want)) return { ok: false, reason: `„${want}“ ist keine bekannte Straße in Bielefeld.` };
  if (ds.edgeName(ds.edges[cur.edge]) === want) return { ok: false, reason: 'Du fährst bereits auf dieser Straße.' };
  const steps: Step[] = [];
  let c = cur;
  let len = 0;
  let crossings = 0;
  for (let guard = 0; guard < 80 && len < maxLen; guard++) {
    const s = straightOption(ds, c);
    if (!s) {
      return { ok: false, reason: crossings === 0 ? 'Hier geht es nicht eindeutig geradeaus weiter.' : `Nach ${crossings} Kreuzung${crossings === 1 ? '' : 'en'} geht es nicht mehr eindeutig geradeaus – ${theStreet(want)} kommt so nicht.` };
    }
    const seg = driveFrom(ds, s.step, targets);
    crossings++;
    for (const st of seg.steps) {
      steps.push(st);
      len += ds.edges[st.edge].len;
      if (nodeHasStreet(ds, endNode(ds, st), want)) return { ok: true, steps: steps.slice(), stop: targets.has(endNode(ds, st)) ? 'ziel' : 'entscheidung', crossings };
    }
    if (seg.stop === 'ziel') return { ok: false, reason: `Du erreichst vorher dein Ziel – ${theStreet(want)} kommt geradeaus nicht.` };
    if (seg.stop !== 'entscheidung') return { ok: false, reason: seg.stop === 'sackgasse' ? `Geradeaus endet die Straße vorher (Sackgasse) – ${theStreet(want)} kommt so nicht.` : `${cap(theStreet(want))} kommt geradeaus nicht in Reichweite.` };
    c = seg.steps[seg.steps.length - 1];
  }
  return { ok: false, reason: `${cap(theStreet(want))} kommt geradeaus in den nächsten ${Math.round(maxLen / 1000)} km nicht.` };
}

/**
 * „Über N Kreuzungen geradeaus“: an der aktuellen und den folgenden Entscheidungsstellen geradeaus
 * (insgesamt N), dann an der nächsten anhalten.
 */
export function planStraightCrossings(ds: Dataset, cur: Step, n: number, targets: Set<number>): PlanResult {
  const steps: Step[] = [];
  let c = cur;
  for (let i = 0; i < n; i++) {
    const s = straightOption(ds, c);
    if (!s) return { ok: false, reason: i === 0 ? 'Hier geht es nicht eindeutig geradeaus weiter.' : `An der ${i + 1}. Kreuzung geht es nicht mehr eindeutig geradeaus.` };
    const seg = driveFrom(ds, s.step, targets);
    steps.push(...seg.steps);
    c = seg.steps[seg.steps.length - 1];
    if (seg.stop !== 'entscheidung') return { ok: true, steps, stop: seg.stop, crossings: i + 1 };
  }
  return { ok: true, steps, stop: 'entscheidung', crossings: n };
}

// ------------------------------------------------------------------------------------- Aufgabe

export function pathLength(ds: Dataset, steps: Step[]): number {
  return steps.reduce((a, s) => a + ds.edges[s.edge].len, 0);
}

export interface NavLevel {
  min: number;
  max: number;
}
export const NAV_LEVELS: Record<'nah' | 'mittel' | 'weit', NavLevel> = {
  nah: { min: 700, max: 1600 },
  mittel: { min: 1500, max: 3200 },
  weit: { min: 3000, max: 6500 },
};

/** höchstens so weit fährt der Pfeil vom Start bis zur ersten Entscheidung (Meter), wenn es andere Startorte gibt */
export const MAX_LEAD = 350;

/**
 * Neue Aufgabe: Startpunkt (zufällig im Gebiet oder fest) und eine Zielstraße in passender
 * Fahrentfernung, die nicht schon an der Startstraße liegt.
 */
export function generateNavTask(ds: Dataset, opts: { area?: AreaFilter | null; level?: NavLevel; rng?: () => number; fixedStart?: () => SimStart | null; avoidTargets?: string[] }): NavTask | null {
  const rng = opts.rng ?? Math.random;
  const level = opts.level ?? NAV_LEVELS.mittel;
  const area = opts.area ?? null;
  for (let attempt = 0; attempt < 12; attempt++) {
    const st = opts.fixedStart ? opts.fixedStart() : pickSimStart(ds, { area, rng });
    if (!st) return null;
    const first: Step = { edge: st.edge.id, forward: st.forward };
    if (!navDrivable(st.edge) || !canTraverse(st.edge, st.forward, 'car-dist')) continue;
    // Die erste Entscheidung soll nah am Startpunkt liegen – sonst steht der Pfeil weit weg vom genannten Start
    if (attempt < 9 && pathLength(ds, driveFrom(ds, first, new Set()).steps) > MAX_LEAD) continue;
    // Vorwärts-Suche (Knotenebene) ab dem Ende der Startkante
    const s0 = endNode(ds, first);
    const dist = new Map<number, number>([[s0, st.edge.len]]);
    const queue: [number, number][] = [[st.edge.len, s0]];
    while (queue.length) {
      queue.sort((a, b) => b[0] - a[0]);
      const [d, u] = queue.pop()!;
      if (d > (dist.get(u) ?? Infinity) || d > level.max * 1.2) continue;
      for (const eid of ds.adj[u]) {
        const e = ds.edges[eid];
        if (!navDrivable(e) || !canTraverse(e, e.from === u, 'car-dist')) continue;
        const v = e.from === u ? e.to : e.from;
        const nd = d + e.len;
        if (nd < (dist.get(v) ?? Infinity)) {
          dist.set(v, nd);
          queue.push([nd, v]);
        }
      }
    }
    const startStreet = st.edge.street;
    const avoid = new Set(opts.avoidTargets ?? []);
    const cands: { idx: number; d: number }[] = [];
    for (const s of ds.streets) {
      if (s.idx === startStreet || s.name === ds.streets[startStreet]?.name || avoid.has(s.id)) continue;
      if (area && !s.e.some((eid) => area.hasEdge(ds.edges[eid]))) continue;
      if (s.len < 120) continue;
      let best = Infinity;
      for (const eid of s.e) {
        const e = ds.edges[eid];
        if (!navDrivable(e)) continue;
        best = Math.min(best, dist.get(e.from) ?? Infinity, dist.get(e.to) ?? Infinity);
      }
      if (best >= level.min && best <= level.max) cands.push({ idx: s.idx, d: best });
    }
    if (!cands.length) continue;
    // gleichnamige Straßen anderswo machen das Ziel mehrdeutig – nur eindeutige Namen
    const unique = cands.filter((c) => (ds.byStreetName.get(ds.streets[c.idx].name)?.length ?? 1) === 1);
    const pool = (unique.length ? unique : cands).slice();
    // genaue Strecke (Abbiegeregeln, kein Wenden) – Kandidaten, die so nicht passen, verwerfen
    for (let k = 0; k < 4 && pool.length; k++) {
      const i = Math.floor(rng() * pool.length);
      const pick = pool[i];
      pool.splice(i, 1);
      const optimal = st.edge.len + distanceToTarget(ds, pick.idx)[sid(first)];
      if (!Number.isFinite(optimal) || optimal > level.max * 1.4) continue;
      // Ziel ohne eine einzige Entscheidung erreichbar: keine Aufgabe
      if (driveFrom(ds, first, targetNodes(ds, pick.idx)).stop === 'ziel') continue;
      return { start: first, startStreet: ds.edgeName(st.edge) || 'unbenannte Straße', target: pick.idx, targetName: ds.streets[pick.idx].name, optimal };
    }
  }
  return null;
}

// ------------------------------------------------------------------------------------- Zustand

/** Knoten, an dem die Fahrt beginnt (nicht die erste Entscheidungsstelle) */
export const startNodeOfTask = (ds: Dataset, task: NavTask) => startNode(ds, task.start);
/** Strecke vom Start bis zur ersten Entscheidung (wird ohne Zutun gefahren) */
export const leadSteps = (state: NavState): Step[] => state.path.slice(0, state.history[0]?.pathLen ?? state.path.length);

/** Zustand an der ersten Entscheidungsstelle: Bis dorthin gibt es nichts zu entscheiden (Anzeige: `leadSteps`) */
export function initialNavState(ds: Dataset, task: NavTask, targets: Set<number>): NavState {
  const r = driveFrom(ds, task.start, targets);
  return { cur: r.steps[r.steps.length - 1], path: r.steps, len: pathLength(ds, r.steps), decisions: [], undone: [], history: [], helps: 0, undos: 0, status: r.stop === 'ziel' ? 'ziel' : 'fahrt' };
}

/** Toleranz für „richtig“: kleine Umwege (z. B. gleichwertige Parallelstraßen) zählen nicht als Fehler */
export const detourTolerance = (best: number) => Math.max(60, Math.min(400, best * 0.08));

/**
 * Eine Aktion ausführen (Abbiegen, Geradeaus-bis, Wenden …): Schritte anhängen, Entscheidung
 * bewerten und Rückgängig-Stand merken. Liefert den neuen Zustand und die neuen Schritte (Animation).
 */
export function applyMove(
  ds: Dataset,
  state: NavState,
  move: { steps: Step[]; kind: NavDecision['kind']; label: string },
  dist: Float64Array,
  targets: Set<number>,
): { state: NavState; added: Step[]; decision: NavDecision } {
  const node = endNode(ds, state.cur);
  const before = bestRemaining(ds, state.cur, dist, targets);
  const all = optionsAt(ds, state.cur, dist, targets);
  const ta = turnAroundOption(ds, state.cur, dist, targets);
  // Empfehlung nur unter erlaubten Möglichkeiten (Wenden nur, wenn es sonst nicht weitergeht)
  const legal = all.filter((o) => !o.rule);
  const pool = legal.length ? legal : ta && !ta.rule ? [ta] : [...all, ...(ta ? [ta] : [])];
  const bestOpt = pool.sort((a, b) => a.value - b.value)[0];
  const added = move.steps;
  const last = added[added.length - 1];
  const driven = pathLength(ds, added);
  const after = bestRemaining(ds, last, dist, targets);
  const detour = Number.isFinite(before) ? Math.max(0, driven + after - before) : 0;
  const ok = Number.isFinite(after) && detour <= detourTolerance(before);
  const rule = moveRule(ds, state.cur, added);
  const decision: NavDecision = { node, kind: move.kind, label: move.label, ok, detour: Number.isFinite(detour) ? Math.round(detour) : 99999, best: bestOpt ? optionLabel(bestOpt) : '', ...(rule ? { rule } : {}) };
  const reached = targets.has(endNode(ds, last));
  return {
    state: {
      ...state,
      cur: last,
      path: [...state.path, ...added],
      len: state.len + driven,
      decisions: [...state.decisions, decision],
      history: [...state.history, { cur: state.cur, pathLen: state.path.length, len: state.len, decisions: state.decisions.length }],
      status: reached ? 'ziel' : state.status,
    },
    added,
    decision,
  };
}

/** Letzte Entscheidung zurücknehmen: Position, Richtung und Strecke wie vorher; Entscheidung zählt nicht mehr */
export function undoMove(state: NavState, count = 1): NavState {
  if (!state.history.length || count < 1) return state;
  const k = Math.min(count, state.history.length);
  const snap = state.history[state.history.length - k];
  return {
    ...state,
    cur: snap.cur,
    path: state.path.slice(0, snap.pathLen),
    len: snap.len,
    decisions: state.decisions.slice(0, snap.decisions),
    undone: [...state.undone, ...state.decisions.slice(snap.decisions)],
    history: state.history.slice(0, state.history.length - k),
    undos: state.undos + 1,
    status: 'fahrt',
  };
}

/** Wie viele Schritte zurück bis zur vorherigen Straße (anderer Name)? null = keine */
export function stepsBackToPreviousStreet(ds: Dataset, state: NavState): { count: number; name: string } | null {
  const curName = ds.edgeName(ds.edges[state.cur.edge]);
  for (let k = 1; k <= state.history.length; k++) {
    const snap = state.history[state.history.length - k];
    const n = ds.edgeName(ds.edges[snap.cur.edge]);
    if (n && n !== curName) return { count: k, name: n };
  }
  return null;
}

const ARROWS: Record<NavTurn, string> = { 'scharf links': '↙', links: '←', 'halb links': '↖', geradeaus: '↑', 'halb rechts': '↗', rechts: '→', 'scharf rechts': '↘', wenden: '↶' };
export const turnArrow = (t: NavTurn) => ARROWS[t];
export function optionLabel(o: NavOption, withName = true): string {
  const base = o.turn === 'wenden' ? 'wenden' : o.turn;
  return withName && o.name && o.turn !== 'wenden' ? `${base} (${o.name})` : base;
}

/** Eindeutige Beschriftungen, wenn zwei Möglichkeiten dieselbe Richtung haben */
export function optionLabels(opts: NavOption[], withNames: boolean): string[] {
  const base = opts.map((o) => o.turn as string);
  const res = opts.map((o, i) => (withNames && o.name ? `${base[i]} · ${o.name}` : base[i]));
  const count = new Map<string, number>();
  res.forEach((r) => count.set(r, (count.get(r) ?? 0) + 1));
  const seen = new Map<string, number>();
  return res.map((r) => {
    if ((count.get(r) ?? 0) < 2) return r;
    const k = (seen.get(r) ?? 0) + 1;
    seen.set(r, k);
    return `${r} (${k === 1 ? 'flacher' : 'schärfer'})`;
  });
}

export interface NavSummary {
  reached: boolean;
  decisions: number;
  correct: number;
  wrong: number;
  undone: number;
  helps: number;
  /** aufgedeckte Orientierungshinweise */
  clues: number;
  undos: number;
  len: number;
  optimal: number;
  score: number;
  /** Entscheidungen, mit denen eine Kartenregel übergangen wurde (zählen nicht als Fehler) */
  overrides: number;
}

export function navSummary(task: NavTask, s: NavState): NavSummary {
  const correct = s.decisions.filter((d) => d.ok).length;
  const reached = s.status === 'ziel';
  const eff = reached ? Math.min(1, task.optimal / Math.max(task.optimal, s.len)) : 0;
  // Orientierungshinweise nennen nie die Richtung an der Kreuzung – sie zählen nur wenig
  const clues = s.clues ?? 0;
  const penalty = Math.min(0.5, s.helps * 0.1 + s.undos * 0.05 + clues * 0.03);
  return {
    reached,
    decisions: s.decisions.length,
    correct,
    wrong: s.decisions.length - correct,
    undone: s.undone.length,
    helps: s.helps,
    clues,
    undos: s.undos,
    len: Math.round(s.len),
    optimal: Math.round(task.optimal),
    score: Math.round(eff * (1 - penalty) * 1000) / 1000,
    overrides: s.decisions.filter((d) => d.rule).length,
  };
}

/** Luftlinie und Richtung zur nächstgelegenen Stelle der Zielstraße (für den Tipp „Richtung zum Ziel“) */
export function directionToTarget(ds: Dataset, from: LngLat, target: number): { dist: number; bearing: number } {
  const p = ds.distanceToStreet(from, ds.streets[target]).point;
  return { dist: haversine(from, p), bearing: bearing(from, p) };
}

/** Kürzester erlaubter Weg ab einem Fahrzustand bis zur Zielstraße (zum Vergleich nach dem Ende) */
export function idealPath(ds: Dataset, from: Step, dist: Float64Array, targets: Set<number>, max = 600): Step[] {
  const steps: Step[] = [];
  let cur = from;
  for (let i = 0; i < max && !targets.has(endNode(ds, cur)); i++) {
    const moves = movesFrom(ds, cur);
    const cand = moves.length ? moves : canTurnAround(ds, cur) ? [reverse(cur)] : [];
    let best: Step | null = null;
    let bv = Infinity;
    for (const m of cand) {
      const v = ds.edges[m.edge].len + dist[sid(m)];
      if (v < bv) {
        bv = v;
        best = m;
      }
    }
    if (!best || !Number.isFinite(bv)) break;
    steps.push(best);
    cur = best;
  }
  return steps;
}

export interface NavTotals {
  runs: number;
  reached: number;
  decisions: number;
  correct: number;
  wrong: number;
  helps: number;
  undos: number;
  len: number;
}

/** Gesamtstatistik aus den gespeicherten Versuchen (keine eigene Ablage nötig) */
export function navTotals(attempts: { itemId: string; detail?: Record<string, unknown> }[]): NavTotals {
  const t: NavTotals = { runs: 0, reached: 0, decisions: 0, correct: 0, wrong: 0, helps: 0, undos: 0, len: 0 };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  for (const a of attempts) {
    if (!a.itemId.startsWith('route:nav:') || !a.detail) continue;
    const d = a.detail;
    t.runs++;
    if (d.reached) t.reached++;
    t.decisions += num(d.decisions);
    t.correct += num(d.correct);
    t.wrong += num(d.wrong);
    t.helps += num(d.helps) + num(d.clues);
    t.undos += num(d.undos);
    t.len += num(d.len);
  }
  return t;
}
