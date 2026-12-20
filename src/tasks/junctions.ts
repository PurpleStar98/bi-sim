/**
 * Kreuzungen und Einmündungen entlang einer Strecke erkennen.
 *
 * Grundlage für Fahranweisungen wie „Nimm die zweite Straße rechts“ oder „Du überquerst eine
 * Kreuzung und biegst an der darauffolgenden links ab“. Gezählt werden nur echte Abzweige
 * (mit dem Auto befahrbare Straßen, keine Zufahrten/Parkplatzwege). Kurven ohne Abzweig zählen
 * nicht; dicht beieinanderliegende Knoten (getrennte Fahrbahnen, Abbiegespuren) werden zu einer
 * Kreuzung zusammengefasst.
 */
import type { Dataset, Edge } from '../data/dataset';
import { FLAG_CAR, FLAG_ROUNDABOUT } from '../data/dataset';
import { bearing, pointAlong, type LngLat } from '../geo/geo';
import type { Step } from '../routing/graph';
import { inStreet } from '../data/grammar';

/** Knoten, die näher als dieser Abstand (Meter entlang der Strecke) beieinanderliegen, bilden eine Kreuzung */
export const CLUSTER_M = 35;

export type Side = 'links' | 'rechts';
export interface Branch {
  edge: number;
  side: Side;
  /** Winkel relativ zur Fahrtrichtung beim Ankommen (− links, + rechts) */
  angle: number;
  name: string;
}
export interface Junction {
  /** Knoten (bei getrennten Fahrbahnen mehrere) */
  nodes: number[];
  /** Strecke seit Start bis zum (ersten) Knoten, Meter */
  pos: number;
  left: boolean;
  right: boolean;
  branches: Branch[];
}
export type JunctionKind = 'kreuzung' | 'einmuendung' | 'ende' | 'abzweig';

const endNode = (ds: Dataset, s: Step) => (s.forward ? ds.edges[s.edge].to : ds.edges[s.edge].from);
const coordsOf = (ds: Dataset, s: Step): LngLat[] => (s.forward ? ds.edges[s.edge].coords : ds.edges[s.edge].coords.slice().reverse());
/** Richtung beim Verlassen des Knotens (über die ersten Meter, robust gegen Knicke) */
function outBearing(ds: Dataset, s: Step, d = 20): number {
  const c = coordsOf(ds, s);
  return bearing(c[0], pointAlong(c, Math.min(d, Math.max(1, ds.edges[s.edge].len))));
}
/** Richtung beim Ankommen am Knoten */
function inBearing(ds: Dataset, s: Step, d = 20): number {
  const c = coordsOf(ds, s);
  const len = ds.edges[s.edge].len;
  return bearing(pointAlong(c, Math.max(0, len - d)), c[c.length - 1]);
}
const norm = (a: number) => ((a + 540) % 360) - 180;
const isLink = (e: Edge) => e.cls.endsWith('_link');

/**
 * Ist eine abzweigende Kante eine „Straße“ im Sinne einer Fahranweisung?
 * Ausgeschlossen: Fuß-/Radwege, Zufahrten (service), unbenannte kurze Stummel.
 */
export function isRelevantBranch(ds: Dataset, e: Edge): boolean {
  if ((e.flags & FLAG_CAR) === 0) return false;
  if (e.cls === 'service' || e.cls === 'pedestrian') return false;
  if (!ds.edgeName(e) && e.len < 60 && !isLink(e)) return false;
  return true;
}

/**
 * Abzweige an Knoten v, wenn man über `inc` ankommt und über `out` weiterfährt (`out` = null:
 * Seite relativ zur Ankunftsrichtung). Die Seite wird topologisch bestimmt: rechts liegt alles,
 * was im Uhrzeigersinn zwischen Weiterfahrt und Herkunft liegt.
 */
export function branchesAt(ds: Dataset, v: number, inc: Step, out: Step | null): Branch[] {
  const inB = inBearing(ds, inc);
  const back = (inB + 180) % 360;
  const outB = out ? outBearing(ds, out) : inB;
  const span = (back - outB + 360) % 360; // rechte Seite: 0 < a < span
  const incE = ds.edges[inc.edge];
  const outE = out ? ds.edges[out.edge] : null;
  const res: Branch[] = [];
  for (const eid of ds.adj[v]) {
    if (eid === inc.edge || (out && eid === out.edge)) continue;
    const e = ds.edges[eid];
    if (!isRelevantBranch(ds, e)) continue;
    if (e.flags & FLAG_ROUNDABOUT && incE.flags & FLAG_ROUNDABOUT) continue; // Kreisverkehr selbst
    const st: Step = { edge: eid, forward: e.from === v };
    if (st.forward === false && e.from === e.to) continue;
    const b = outBearing(ds, st);
    // getrennte Fahrbahn derselben Straße (fast parallel zur Herkunft/Weiterfahrt) ist kein Abzweig
    const sameStreet = e.street >= 0 && (e.street === incE.street || e.street === outE?.street);
    if (sameStreet && (Math.abs(norm(b - back)) < 35 || Math.abs(norm(b - outB)) < 35)) continue;
    const a = (b - outB + 360) % 360;
    if (a < 3 || a > 357 || Math.abs(a - span) < 3) continue; // deckungsgleich mit eigener Strecke
    res.push({ edge: eid, side: out ? (a < span ? 'rechts' : 'links') : norm(b - inB) > 0 ? 'rechts' : 'links', angle: norm(b - inB), name: ds.edgeName(e) });
  }
  return res;
}

export interface ManeuverJunctions {
  /** Kreuzungen/Einmündungen, an denen man seit dem letzten Manöver vorbeigefahren ist */
  passed: Junction[];
  /** Kreuzung des Manövers selbst */
  at: Junction & { kind: JunctionKind; straight: boolean };
  /** Strecke seit dem letzten Manöver bis hier */
  dist: number;
  /** Kreisverkehr: Einfahrt (ggf. mit Nummer der Ausfahrt, wenn diese kein eigenes Manöver ist) bzw. Ausfahrt Nr. n */
  roundabout?: { role: 'enter'; exit?: number } | { role: 'exit'; exit: number };
}
export interface TrackJunctions {
  maneuvers: ManeuverJunctions[];
  /** Kreuzungen nach dem letzten Manöver bis zum Ziel */
  tail: Junction[];
}

/** Index des Schritts, mit dem ein Manöver beginnt (Fallback für ältere gespeicherte Strecken ohne `step`) */
function maneuverSteps(ds: Dataset, start: Step, steps: Step[], nodes: number[], given?: (number | undefined)[]): number[] {
  const res: number[] = [];
  let k = 0;
  let cur = start;
  for (let mi = 0; mi < nodes.length; mi++) {
    const g = given?.[mi];
    if (g !== undefined && g >= k && g < steps.length) {
      res.push(g);
      k = g + 1;
      cur = steps[g];
      continue;
    }
    while (k < steps.length && endNode(ds, cur) !== nodes[mi]) cur = steps[k++];
    res.push(k);
    if (k < steps.length) cur = steps[k++];
  }
  return res;
}

/** Ausfahrten im Kreisverkehr ab Schritt k zählen, bis er verlassen wird */
function roundaboutExit(ds: Dataset, steps: Step[], k: number, cur: Step): { exit: number; leaveAt: number } | null {
  let exits = 0;
  let c = cur;
  for (let i = k; i < steps.length; i++) {
    const nx = steps[i];
    const v = endNode(ds, c);
    const cRb = (ds.edges[c.edge].flags & FLAG_ROUNDABOUT) !== 0;
    const nRb = (ds.edges[nx.edge].flags & FLAG_ROUNDABOUT) !== 0;
    if (cRb && !nRb) return { exit: exits + 1, leaveAt: i };
    if (cRb && nRb && branchesAt(ds, v, c, nx).length) exits++;
    c = nx;
  }
  return null;
}

const both = (j: Junction) => j.left && j.right;

/**
 * Analysiert eine Strecke (Startschritt + Schritte) und liefert pro Manöver die passierten
 * Kreuzungen sowie die Art der Kreuzung, an der abgebogen wird.
 * `maneuverNodes[i]` = Knoten des i-ten Manövers, `maneuverStep[i]` = Index des Schritts danach.
 */
export function analyseManeuvers(ds: Dataset, start: Step, steps: Step[], maneuverNodes: number[], maneuverStep?: (number | undefined)[]): TrackJunctions {
  const idx = maneuverSteps(ds, start, steps, maneuverNodes, maneuverStep);
  const idxSet = new Set(idx);
  const out: ManeuverJunctions[] = [];
  let cur = start;
  let pos = ds.edges[start.edge].len;
  let lastPos = 0;
  let passed: Junction[] = [];
  let mi = 0;
  let rbExits = 0;
  const countable = (js: Junction[]) => js.filter((j) => !j.branches.every((b) => isLink(ds.edges[b.edge])));
  for (let k = 0; k < steps.length; k++) {
    const next = steps[k];
    const v = endNode(ds, cur);
    const curRb = (ds.edges[cur.edge].flags & FLAG_ROUNDABOUT) !== 0;
    const nextRb = (ds.edges[next.edge].flags & FLAG_ROUNDABOUT) !== 0;
    const br = branchesAt(ds, v, cur, next);
    if (!curRb && nextRb) rbExits = 0;
    if (mi < idx.length && idx[mi] === k) {
      // Manöver: unmittelbar davor passierte Knoten gehören zur selben Kreuzung
      let at: Junction = { nodes: [v], pos, left: false, right: false, branches: curRb ? [] : br };
      const last = passed[passed.length - 1];
      if (last && pos - last.pos < CLUSTER_M) {
        passed.pop();
        at = { ...at, nodes: [...last.nodes, v], pos: last.pos, branches: [...last.branches, ...at.branches] };
      }
      // Die geradeaus weiterführende Straße ist kein seitlicher Abzweig (sonst wird jede Einmündung zur „Kreuzung“)
      const side = at.branches.filter((b) => !(br.includes(b) && Math.abs(b.angle) < 35));
      at.left = side.some((b) => b.side === 'links');
      at.right = side.some((b) => b.side === 'rechts');
      const ang = norm(outBearing(ds, next) - inBearing(ds, cur));
      const turnSide: Side | null = Math.abs(ang) < 25 ? null : ang > 0 ? 'rechts' : 'links';
      // Geht es an dieser Kreuzung auch geradeaus weiter?
      const straight = turnSide === null || br.some((b) => Math.abs(b.angle) < 35);
      const opposite = turnSide === 'rechts' ? at.left : turnSide === 'links' ? at.right : false;
      let kind: JunctionKind;
      if (turnSide === null) kind = both(at) ? 'kreuzung' : 'einmuendung';
      else if (straight && opposite) kind = 'kreuzung';
      else if (straight) kind = 'einmuendung';
      else if (opposite) kind = 'ende';
      else kind = 'abzweig';
      let roundabout: ManeuverJunctions['roundabout'];
      if (!curRb && nextRb) {
        const ex = roundaboutExit(ds, steps, k + 1, next);
        roundabout = { role: 'enter', exit: ex && !idxSet.has(ex.leaveAt) ? ex.exit : undefined };
      } else if (curRb && !nextRb) roundabout = { role: 'exit', exit: rbExits + 1 };
      out.push({ passed: countable(passed), at: { ...at, kind, straight }, dist: pos - lastPos, roundabout });
      passed = [];
      lastPos = pos;
      mi++;
    } else if (curRb) {
      // im Kreisverkehr: Ausfahrten zählen, keine Kreuzungen
      if (nextRb && br.length) rbExits++;
    } else if (br.length && !nextRb) {
      const last = passed[passed.length - 1];
      if (last && pos - last.pos < CLUSTER_M) {
        last.nodes.push(v);
        last.branches.push(...br);
      } else passed.push({ nodes: [v], pos, left: false, right: false, branches: br });
      const j = passed[passed.length - 1];
      j.left = j.branches.some((b) => b.side === 'links');
      j.right = j.branches.some((b) => b.side === 'rechts');
    }
    pos += ds.edges[next.edge].len;
    cur = next;
  }
  return { maneuvers: out, tail: countable(passed) };
}

const ORD = ['erste', 'zweite', 'dritte', 'vierte', 'fünfte', 'sechste', 'siebte', 'achte', 'neunte', 'zehnte'];
export const ordinal = (n: number) => ORD[n - 1] ?? `${n}.`;
const NUM = ['keine', 'eine', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn'];
export const countWord = (n: number) => NUM[n] ?? String(n);
/** „an der nächsten“ / „an der dritten“ */
const atOrd = (n: number) => (n === 1 ? 'nächsten' : `${ordinal(n)}n`);

/** „eine Kreuzung und zwei Einmündungen“ */
export function describeJunctions(js: Junction[]): string {
  const k = js.filter(both).length;
  const e = js.length - k;
  const parts: string[] = [];
  if (k) parts.push(`${countWord(k)} ${k === 1 ? 'Kreuzung' : 'Kreuzungen'}`);
  if (e) parts.push(`${countWord(e)} ${e === 1 ? 'Einmündung' : 'Einmündungen'}`);
  return parts.join(' und ');
}

export function fmtDist(m: number) {
  if (m < 100) return `${Math.round(m / 10) * 10} m`;
  if (m < 1000) return `${Math.round(m / 50) * 50} m`;
  return `${(Math.round(m / 100) / 10).toString().replace('.', ',')} km`;
}

export type TurnWord = 'geradeaus' | 'halb rechts' | 'rechts' | 'halb links' | 'links';

/**
 * Fahranweisung über Kreuzungen/Einmündungen statt Meter, z. B.
 * „Du überquerst eine Kreuzung und biegst an der darauffolgenden rechts ab.“
 * Meter werden nur bei langen Abschnitten ergänzt.
 */
export function junctionInstruction(turn: TurnWord, j: ManeuverJunctions, toStreet?: string): string {
  const into = toStreet ? (turn === 'geradeaus' ? `; die Straße heißt dann ${toStreet}` : ` ${inStreet(toStreet)}`) : '';
  const passed = j.passed;
  const supplement = (n: number) => (j.dist >= 600 || n >= 4 ? ` (nach ca. ${fmtDist(j.dist)})` : '');
  if (j.roundabout?.role === 'exit') return `Im Kreisverkehr nimmst du die ${ordinal(j.roundabout.exit)} Ausfahrt${toStreet ? ` ${inStreet(toStreet)}` : ''}.`;
  if (j.roundabout?.role === 'enter') {
    const lead = passed.length ? `Du passierst ${describeJunctions(passed)} und fährst` : 'Du fährst';
    const exit = j.roundabout.exit ? ` und nimmst dort die ${ordinal(j.roundabout.exit)} Ausfahrt` : '';
    return `${lead} in den Kreisverkehr${exit}${supplement(passed.length + 1)}.`;
  }
  const at = j.at;
  const atWord = at.kind === 'kreuzung' ? 'Kreuzung' : 'Einmündung';
  const noBranch = !at.branches.length;
  // Kein Abzweig am Manöverpunkt: nur Namenswechsel bzw. Straßenverlauf (keine Kreuzung zu zählen)
  if (noBranch && (turn === 'geradeaus' || at.kind === 'abzweig')) {
    const lead = passed.length ? `Du passierst ${describeJunctions(passed)}. ` : '';
    const d = fmtDist(j.dist);
    if (turn === 'geradeaus') return `${lead}Du fährst geradeaus weiter${toStreet ? ` – nach ca. ${d} heißt die Straße ${toStreet}` : ` (ca. ${d})`}.`;
    return `${lead}Nach ca. ${d} folgst du dem Straßenverlauf ${turn}${toStreet ? `; die Straße heißt dann ${toStreet}` : ''}.`;
  }
  if (turn === 'geradeaus') {
    if (!passed.length) return `An der nächsten ${atWord} fährst du geradeaus weiter${into}${supplement(1)}.`;
    return `Du passierst ${describeJunctions(passed)}; an der darauffolgenden ${atWord} fährst du geradeaus weiter${into}${supplement(passed.length + 1)}.`;
  }
  const side: Side = turn.endsWith('rechts') ? 'rechts' : 'links';
  const verb = `biegst du ${turn} ab`;
  const onSide = passed.filter((p) => (side === 'rechts' ? p.right : p.left));
  const n = onSide.length + 1;
  if (at.kind === 'ende') {
    if (!passed.length) return `Am Ende der Straße ${verb}${into}${supplement(1)}.`;
    return `Du fährst bis zum Ende der Straße (vorbei an ${describeJunctionsDat(passed)}) und biegst dort ${turn} ab${into}${supplement(passed.length + 1)}.`;
  }
  if (at.kind === 'kreuzung' && passed.every(both) && passed.length <= 3) {
    const k = passed.length;
    if (k === 0) return `An der nächsten Kreuzung ${verb}${into}${supplement(1)}.`;
    if (k === 1) return `Du überquerst eine Kreuzung und biegst an der darauffolgenden ${turn} ab${into}${supplement(2)}.`;
    return `Du überquerst ${countWord(k)} Kreuzungen und biegst an der ${ordinal(k + 1)}n ${turn} ab${into}${supplement(k + 1)}.`;
  }
  // nur Einmündungen auf derselben Seite: „an der zweiten Einmündung links“
  if (at.kind === 'einmuendung' && passed.every((p) => !both(p) && (side === 'rechts' ? p.right : p.left)) && n <= 4) {
    return `Du biegst an der ${atOrd(n)} Einmündung ${turn} ab${into}${supplement(n)}.`;
  }
  return `Nimm die ${ordinal(n)} Straße ${turn}${into}${supplement(n)}.`;
}

/** Dativ: „vorbei an einer Kreuzung und zwei Einmündungen“ */
function describeJunctionsDat(js: Junction[]): string {
  return describeJunctions(js).replace(/^eine /, 'einer ').replace(/ und eine /, ' und einer ');
}
