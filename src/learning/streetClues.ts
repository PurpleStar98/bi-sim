/**
 * Orientierungshilfen zu einer (unbekannten) Straße: räumliche Hinweise, die man einzeln aufdeckt.
 *
 * Alles wird aus dem Straßennetz abgeleitet (Geometrie, Knoten, Straßennamen, Stadtbezirke) plus einer Liste
 * markanter Orte aus OpenStreetMap. Lässt sich etwas nicht eindeutig bestimmen, entfällt der Hinweis – es wird
 * nichts geschätzt oder ergänzt.
 *
 * Kreuzen, Einmünden, Enden: Benachbarte Knoten derselben Stelle (getrennte Fahrbahnen, kleine Versätze) werden zu
 * einer „Anschlussstelle“ zusammengefasst. Entscheidend ist, in welche Richtungen die Straßen dort weiterführen:
 *  - liegt die andere Straße auf beiden Seiten                          → kreuzt
 *  - liegt sie nur auf einer Seite, und die gesuchte läuft durch        → mündet ein
 *  - führt die gesuchte Straße dort nur noch in eine Richtung weiter    → beginnt/endet dort
 */
import { FLAG_CAR, type Dataset, type Street } from '../data/dataset';
import { accStreet, atStreet, datStreet, onStreet, theStreet } from '../data/grammar';
import { landmarkLabel, type Landmark } from '../data/landmarks';
import { bearing, haversine, pointAlong, type LngLat } from '../geo/geo';
import { angleDelta, axisName, compassName8 } from '../geo/heading';
import { streetDistance } from '../tasks/neighborhood';
import { trafficFacts } from './streetOfDay';
import { cityRelation, type Tip } from './tips';

/** Abzug je aufgedecktem Hinweis (klein: der Hinweis nennt nie die Lage selbst) */
export const CLUE_COST = 0.03;

export interface StreetClue extends Tip {
  /** genannte Bezugsstraßen (Index in ds.streets) */
  refs: number[];
}

export interface Junction {
  nodes: number[];
  p: LngLat;
  /** Richtungen, in die die Straße von hier weiterführt */
  own: number[];
  /** andere benannte Straßen mit ihren Richtungen */
  others: { street: number; name: string; dirs: number[] }[];
  /** führt hier irgendeine andere befahrbare Straße weiter (auch ohne Namen)? */
  onward: boolean;
}

export interface StreetNet {
  junctions: Junction[];
  crossing: Street[];
  joining: Street[];
  /** Enden der Straße: angrenzende Straßen (leer: Sackgasse oder nur ein unbenannter Weg, siehe `dead`) */
  ends: { p: LngLat; streets: Street[]; dead: boolean }[];
}

const MERGE = 35;
const isRoad = (cls: string) => cls !== 'service' && cls !== 'track' && cls !== 'path' && cls !== 'footway' && cls !== 'cycleway' && cls !== 'steps';

/** Richtungen der Kanten, die eine Anschlussstelle verlassen (nahezu gleiche nur einmal) */
function dirsFrom(ds: Dataset, p: LngLat, nodes: Set<number>, edges: number[]): number[] {
  const out: number[] = [];
  for (const id of edges) {
    const e = ds.edges[id];
    const ends: boolean[] = [];
    if (nodes.has(e.from) && !nodes.has(e.to)) ends.push(true);
    if (nodes.has(e.to) && !nodes.has(e.from)) ends.push(false);
    for (const fwd of ends) {
      const c = fwd ? e.coords : e.coords.slice().reverse();
      const b = bearing(p, pointAlong(c, Math.min(60, Math.max(1, e.len))));
      if (!out.some((x) => Math.abs(angleDelta(x, b)) < 30)) out.push(b);
    }
  }
  return out;
}

/** Trennen die Richtungen `a` die Richtungen `b` (liegen b auf beiden Seiten von a)? */
export function onBothSides(a: number[], b: number[]): boolean {
  if (a.length < 2 || b.length < 2) return false;
  // die beiden am weitesten auseinanderliegenden Richtungen der Straße bilden ihre Linie
  let line: [number, number] = [a[0], a[1]];
  for (const x of a) for (const y of a) if (Math.abs(angleDelta(x, y)) > Math.abs(angleDelta(line[0], line[1]))) line = [x, y];
  const span = (line[1] - line[0] + 360) % 360;
  const side = b.map((d) => {
    const t = (d - line[0] + 360) % 360;
    if (Math.min(t, 360 - t) < 20 || Math.abs(t - span) < 20) return 0; // verläuft auf derselben Linie
    return t < span ? 1 : -1;
  });
  return side.includes(1) && side.includes(-1);
}

const cache = new WeakMap<Dataset, Map<number, StreetNet>>();

/** Anschlüsse einer Straße: kreuzende und einmündende Straßen, Enden */
export function streetNet(ds: Dataset, s: Street): StreetNet {
  let c = cache.get(ds);
  if (!c) cache.set(ds, (c = new Map()));
  const hit = c.get(s.idx);
  if (hit) return hit;

  const nodeIds = [...new Set(s.e.flatMap((i) => [ds.edges[i].from, ds.edges[i].to]))];
  // nahe Knoten derselben Stelle zusammenfassen, wenn dort jeweils andere Straßen anliegen (Fahrbahnen, Versatz)
  const interesting = nodeIds.filter((n) => ds.adj[n].some((e) => ds.edges[e].street !== s.idx) || ds.adj[n].filter((e) => ds.edges[e].street === s.idx).length === 1);
  const group = new Map<number, number[]>();
  const taken = new Set<number>();
  for (const n of interesting) {
    if (taken.has(n)) continue;
    const g = [n];
    taken.add(n);
    for (let i = 0; i < g.length; i++)
      for (const m of interesting)
        if (!taken.has(m) && haversine(ds.nodes[g[i]], ds.nodes[m]) <= MERGE && haversine(ds.nodes[g[0]], ds.nodes[m]) <= 2 * MERGE && shareStreet(ds, g[i], m, s.idx)) {
          taken.add(m);
          g.push(m);
        }
    group.set(n, g);
  }
  const junctions: Junction[] = [];
  for (const nodes of group.values()) {
    const set = new Set(nodes);
    const p: LngLat = [nodes.reduce((a, n) => a + ds.nodes[n][0], 0) / nodes.length, nodes.reduce((a, n) => a + ds.nodes[n][1], 0) / nodes.length];
    const inc = [...new Set(nodes.flatMap((n) => ds.adj[n]))];
    const own = dirsFrom(ds, p, set, inc.filter((e) => ds.edges[e].street === s.idx));
    const names = new Map<string, { street: number; edges: number[] }>();
    for (const id of inc) {
      const e = ds.edges[id];
      if (e.street < 0 || e.street === s.idx || ds.streets[e.street].name === s.name) continue;
      const k = ds.streets[e.street].name;
      const o = names.get(k) ?? { street: e.street, edges: [] };
      o.edges.push(id);
      names.set(k, o);
    }
    const others = [...names].map(([name, o]) => ({ street: o.street, name, dirs: dirsFrom(ds, p, set, o.edges) })).filter((o) => o.dirs.length);
    const onward = inc.some((id) => ds.edges[id].street !== s.idx && (ds.edges[id].flags & FLAG_CAR) !== 0 && isRoad(ds.edges[id].cls));
    if (own.length) junctions.push({ nodes, p, own, others, onward });
  }

  const cross = new Map<string, Street>();
  const join = new Map<string, Street>();
  const ends: StreetNet['ends'] = [];
  for (const j of junctions) {
    const end = j.own.length === 1;
    // kurzer Stummel (Wendestelle, Hofeinfahrt) am Rand einer längeren Straße: kein eigenes Ende
    if (end && !j.others.length && s.len > 300 && j.nodes.every((n) => ds.adj[n].every((e) => ds.edges[e].street !== s.idx || ds.edges[e].len < 50))) continue;
    if (end) ends.push({ p: j.p, streets: j.others.map((o) => ds.streets[o.street]), dead: !j.others.length && !j.onward });
    else
      for (const o of j.others) {
        if (onBothSides(j.own, o.dirs)) cross.set(o.name, ds.streets[o.street]);
        else if (o.dirs.length === 1) join.set(o.name, ds.streets[o.street]);
      }
  }
  const endNames = new Set(ends.flatMap((e) => e.streets.map((x) => x.name)));
  for (const k of cross.keys()) join.delete(k);
  for (const k of endNames) join.delete(k);
  const net: StreetNet = { junctions, crossing: [...cross.values()], joining: [...join.values()], ends };
  c.set(s.idx, net);
  return net;
}

/** Liegt an beiden Knoten dieselbe andere Straße an (oder verbindet sie die gesuchte Straße direkt)? */
function shareStreet(ds: Dataset, a: number, b: number, own: number): boolean {
  const names = (n: number) => new Set(ds.adj[n].map((e) => ds.edges[e]).filter((e) => e.street >= 0 && e.street !== own).map((e) => ds.streets[e.street].name));
  const na = names(a);
  for (const n of names(b)) if (na.has(n)) return true;
  return false;
}

// ------------------------------------------------------------------------------------------------ Texte

const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} und ${xs[xs.length - 1]}`);
const ADJ: Record<string, string> = { Norden: 'nördlich', Nordosten: 'nordöstlich', Osten: 'östlich', Südosten: 'südöstlich', Süden: 'südlich', Südwesten: 'südwestlich', Westen: 'westlich', Nordwesten: 'nordwestlich' };
export const adjOf = (deg: number) => ADJ[compassName8(deg)];
const about = (m: number) => (m < 1000 ? `ca. ${Math.max(50, Math.round(m / 50) * 50)} m` : `ca. ${(Math.round(m / 100) / 10).toString().replace('.', ',')} km`);

/** Länge der Straße – parallele Richtungsfahrbahnen nur einmal gezählt */
export const realLength = (ds: Dataset, s: Street) => Math.max(0, s.len - trafficFacts(ds, s, 0).overlap);

/** Punkte entlang der Straße (gleichmäßig über ihre Abschnitte verteilt) */
function samplePoints(ds: Dataset, s: Street, n = 7): LngLat[] {
  const out: LngLat[] = [];
  for (let k = 0; k < n; k++) {
    let d = (s.len * (k + 0.5)) / n;
    for (const i of s.e) {
      const e = ds.edges[i];
      if (d <= e.len) {
        out.push(pointAlong(e.coords, d));
        break;
      }
      d -= e.len;
    }
  }
  return out;
}

/** Mittlerer Punkt auf der Straße selbst (nicht der Schwerpunkt, der abseits liegen kann) */
function midPoint(ds: Dataset, s: Street): LngLat {
  return ds.distanceToStreet(s.c, s).point;
}

/**
 * Zwei Hauptstraßen, zwischen denen die Straße liegt: auf entgegengesetzten Seiten, ohne sie zu berühren – und zwar
 * auf ihrer ganzen Länge (geprüft an mehreren Stellen). Bei langen Straßen gibt es keine eindeutige Aussage.
 */
export function betweenMainRoads(ds: Dataset, s: Street): [Street, Street] | null {
  if (realLength(ds, s) > 1800) return null;
  const p = midPoint(ds, s);
  const samples = samplePoints(ds, s);
  const touch = new Set(streetNet(ds, s).junctions.flatMap((j) => j.others.map((o) => o.name)));
  const near: { s: Street; dist: number; b: number }[] = [];
  for (const m of ds.streets) {
    if (m.rank > 3 || m.idx === s.idx || m.name === s.name || touch.has(m.name) || m.len < 400) continue;
    if (p[0] < m.bbox[0] - 0.025 || p[0] > m.bbox[2] + 0.025 || p[1] < m.bbox[1] - 0.016 || p[1] > m.bbox[3] + 0.016) continue;
    const n = ds.distanceToStreet(p, m);
    if (n.dist > 40 && n.dist <= 1500) near.push({ s: m, dist: n.dist, b: bearing(p, n.point) });
  }
  let best: { pair: [Street, Street]; v: number } | null = null;
  for (let i = 0; i < near.length; i++)
    for (let k = i + 1; k < near.length; k++) {
      const [a, b] = [near[i], near[k]];
      if (a.s.name === b.s.name || Math.abs(angleDelta(a.b, b.b)) < 140) continue;
      const v = a.dist + b.dist + (a.s.rank + b.s.rank) * 60;
      if (best && v >= best.v) continue;
      const everywhere = samples.every((q) => {
        const [x, y] = [ds.distanceToStreet(q, a.s), ds.distanceToStreet(q, b.s)];
        return x.dist > 20 && y.dist > 20 && Math.abs(angleDelta(bearing(q, x.point), bearing(q, y.point))) >= 110;
      });
      if (everywhere) best = { pair: [a.s, b.s], v };
    }
  return best?.pair ?? null;
}

/** Bekannte bzw. wichtige Kreuzung in der Nähe, an der die Straße selbst nicht liegt */
function nearJunction(ds: Dataset, s: Street, known: Set<number>): { label: [string, string]; streets: number[]; dist: number; dir: number } | null {
  const p = midPoint(ds, s);
  let best: { it: (typeof ds.intersections)[number]; d: number; v: number } | null = null;
  for (const it of ds.intersections) {
    const q = ds.nodes[it.n];
    if (Math.abs(q[1] - p[1]) > 0.014 || Math.abs(q[0] - p[0]) > 0.022 || it.s.includes(s.idx)) continue;
    const top = it.s.slice().sort((a, b) => ds.streets[a].rank - ds.streets[b].rank).slice(0, 2);
    if (top.length < 2 || top.some((x) => ds.streets[x].name === s.name) || ds.streets[top[0]].name === ds.streets[top[1]].name) continue;
    const isKnown = top.every((x) => known.has(x));
    if (!isKnown && top.some((x) => ds.streets[x].rank > 3)) continue;
    const d = haversine(p, q);
    if (d < 150 || d > 1500) continue;
    const v = d - (isKnown ? 500 : 0);
    if (!best || v < best.v) best = { it, d, v };
  }
  if (!best) return null;
  const top = best.it.s.slice().sort((a, b) => ds.streets[a].rank - ds.streets[b].rank).slice(0, 2);
  return { label: [ds.streets[top[0]].name, ds.streets[top[1]].name], streets: top, dist: best.d, dir: bearing(ds.nodes[best.it.n], p) };
}

/** Nachbarstraßen in unmittelbarer Nähe (höchstens 150 m, ohne direkte Verbindung); parallele zuerst */
export function neighborsOf(ds: Dataset, s: Street, max = 3, radius = 150): { street: Street; dist: number; parallel: boolean }[] {
  const touch = new Set(streetNet(ds, s).junctions.flatMap((j) => j.others.map((o) => o.name)));
  const cand = new Set<number>();
  const pts = s.e.flatMap((i) => ds.edges[i].coords);
  const step = Math.max(1, Math.floor(pts.length / 40));
  for (let i = 0; i < pts.length; i += step) for (const n of ds.edgesNear(pts[i], radius)) if (n.edge.street >= 0 && n.edge.street !== s.idx) cand.add(n.edge.street);
  const out: { street: Street; dist: number; parallel: boolean }[] = [];
  const seen = new Set([s.name]);
  for (const i of cand) {
    const x = ds.streets[i];
    if (seen.has(x.name) || touch.has(x.name) || x.len < 80) continue;
    const dist = streetDistance(ds, s, x, radius);
    if (!(dist <= radius)) continue;
    seen.add(x.name);
    const ang = Math.min(Math.abs(s.ax - x.ax), 180 - Math.abs(s.ax - x.ax));
    out.push({ street: x, dist, parallel: ang <= 20 && s.str >= 0.75 && x.str >= 0.75 && x.len >= 0.3 * s.len });
  }
  return out.sort((a, b) => Number(b.parallel) - Number(a.parallel) || a.street.rank - b.street.rank || a.dist - b.dist).slice(0, max);
}

/** Durchgangsstraße, Verbindungsstraße oder Sackgasse? */
export function streetKind(ds: Dataset, s: Street): string {
  const net = streetNet(ds, s);
  const len = about(realLength(ds, s));
  const attached = net.junctions.filter((j) => j.others.length || j.onward).length;
  const dead = net.ends.filter((e) => e.dead).length;
  if (s.rank >= 4 && attached <= 1 && dead) return `Es ist eine Sackgasse (${len} lang) – mit dem Auto nur von einer Stelle aus erreichbar.`;
  const kind = s.rank === 1 ? 'eine Hauptverkehrsstraße' : s.rank === 2 ? 'eine wichtige Verbindungsstraße' : s.rank === 3 ? 'eine Verbindungsstraße' : null;
  if (kind) return `Es ist ${kind} (${len} lang).`;
  if (dead) return `Es ist eine Nebenstraße (${len} lang); ${dead === 1 ? 'ein Ende ist eine Sackgasse' : `${dead} Enden sind Sackgassen`}.`;
  if (attached >= 2 && net.ends.length === 2) return `Es ist eine Nebenstraße (${len} lang) und eine Durchgangsstraße: Sie ist an beiden Enden angebunden.`;
  if (attached >= 2) return `Es ist eine Nebenstraße (${len} lang) mit mehreren Anschlüssen ans Straßennetz.`;
  return `Es ist eine Nebenstraße (${len} lang).`;
}

/** Verlauf in Worten */
export function streetCourse(s: Street): string | null {
  if (s.str < 0.35) return 'Ihr Verlauf ist kurvig – keine durchgehende Hauptrichtung.';
  const ax = axisName(s.ax);
  return s.str >= 0.75 ? `Sie verläuft überwiegend gerade, in Richtung ${ax}.` : `Sie verläuft grob in Richtung ${ax}, mit Kurven.`;
}

/** Wo beginnt/endet sie? Nur bei genau zwei Enden eindeutig */
export function streetEnds(ds: Dataset, s: Street): { text: string; refs: number[] } | null {
  const { ends } = streetNet(ds, s);
  if (ends.length !== 2) return null;
  const pick = (e: StreetNet['ends'][number]) => e.streets.slice().sort((a, b) => a.rank - b.rank || b.len - a.len)[0];
  const [a, b] = [pick(ends[0]), pick(ends[1])];
  if (a && b) return a.name === b.name ? { text: `Sie beginnt und endet ${atStreet(a.name)}.`, refs: [a.idx] } : { text: `Sie verbindet ${accStreet(a.name)} mit ${datStreet(b.name)}.`, refs: [a.idx, b.idx] };
  const one = a ?? b;
  const other = a ? ends[1] : ends[0];
  if (!one) return null;
  return { text: other.dead ? `Sie beginnt ${atStreet(one.name)} und endet als Sackgasse.` : `Ein Ende liegt ${atStreet(one.name)}.`, refs: [one.idx] };
}

/**
 * Alle belegbaren Hinweise zu einer Straße, vom groben Überblick bis zur genauen Einbindung ins Netz.
 * `known` = Straßen, die der Nutzer sicher kennt: Sie werden als Bezug bevorzugt.
 */
export function streetClues(ds: Dataset, s: Street, opts: { known?: Set<number>; landmarks?: Landmark[]; from?: LngLat | null } = {}): StreetClue[] {
  const known = opts.known ?? new Set<number>();
  const net = streetNet(ds, s);
  const out: StreetClue[] = [];
  const add = (id: string, title: string, text: string | null | undefined, refs: number[] = []) => {
    if (text) out.push({ id: `lage-${id}`, kind: id === 'bezirk' ? 'kontext' : 'netz', title, text, cost: CLUE_COST, refs });
  };
  /** bekannte Straßen zuerst, dann nach Bedeutung */
  const order = (xs: Street[]) => xs.slice().sort((a, b) => Number(known.has(b.idx)) - Number(known.has(a.idx)) || a.rank - b.rank || b.len - a.len);
  const p = midPoint(ds, s);

  const len = realLength(ds, s);
  const long = len > 2500;
  const ds3 = s.d.filter((x) => x.s >= 0.15).map((x) => x.n);
  const where = ds3.length > 1 ? `in den Stadtbezirken ${list(ds3)}` : s.d[0] ? `im Stadtbezirk ${s.d[0].n}` : null;
  const rel = cityRelation(p);
  add('bezirk', 'Lage', [where ? `Sie liegt ${where}` : '', rel ? (where ? (long ? `ihre Mitte ${rel}` : rel) : `Sie liegt ${rel}`) : ''].filter(Boolean).join(', ') + (where || rel ? '.' : ''));
  add('art', 'Art der Straße', streetKind(ds, s));
  add('verlauf', 'Verlauf', streetCourse(s));

  const main = betweenMainRoads(ds, s);
  if (main) add('zwischen', 'Zwischen', `Sie liegt zwischen ${datStreet(main[0].name)} und ${datStreet(main[1].name)}.`, main.map((x) => x.idx));

  const lm = nearLandmark(ds, s, opts.landmarks ?? []);
  if (lm) add('punkt', 'Markanter Punkt', lm);

  // bei langen Straßen wäre die Lage zu einer einzelnen Kreuzung irreführend
  const jn = long ? null : nearJunction(ds, s, known);
  if (jn) add('kreuzung', 'Bekannte Kreuzung', `${len > 800 ? 'Ihre Mitte' : 'Sie'} liegt ${about(jn.dist)} ${adjOf(jn.dir)} der Kreuzung ${jn.label[0]} / ${jn.label[1]}.`, jn.streets);

  const nb = neighborsOf(ds, s);
  if (nb.length) {
    const par = nb.filter((n) => n.parallel);
    const names = (l: typeof nb) => list(l.map((n) => theStreet(n.street.name)));
    add('nachbarn', 'Nachbarstraßen', par.length ? `Parallel dazu ${par.length > 1 ? 'verlaufen' : 'verläuft'} ${names(par)}.${nb.length > par.length ? ` Ebenfalls ganz nah: ${list(nb.filter((n) => !n.parallel).map((n) => n.street.name))}.` : ''}` : `Ganz in der Nähe (höchstens 150 m): ${list(nb.map((n) => n.street.name))}.`, nb.map((n) => n.street.idx));
  }

  const cr = order(net.crossing).slice(0, 3);
  if (cr.length) add('kreuzt', 'Kreuzende Straßen', `Sie kreuzt ${list(cr.map((x) => accStreet(x.name)))}${net.crossing.length > cr.length ? ` (und ${net.crossing.length - cr.length} weitere)` : ''}.`, cr.map((x) => x.idx));
  const jo = order(net.joining).slice(0, 3);
  if (jo.length) add('muendet', 'Einmündende Straßen', `In sie ${jo.length > 1 ? 'münden' : 'mündet'} ${list(jo.map((x) => theStreet(x.name)))}${net.joining.length > jo.length ? ` (und ${net.joining.length - jo.length} weitere)` : ''}.`, jo.map((x) => x.idx));

  const en = streetEnds(ds, s);
  if (en) add('enden', 'Anfang und Ende', en.text, en.refs);

  if (opts.from) {
    const near = ds.distanceToStreet(opts.from, s);
    if (near.dist > 80) add('von-hier', 'Von dir aus', `Von deiner Position aus liegt sie ${about(near.dist)} Luftlinie in Richtung ${compassName8(bearing(opts.from, near.point))}.`);
  }
  return out;
}

/** Nächster markanter Punkt: höchstens 600 m von der Straße entfernt */
function nearLandmark(ds: Dataset, s: Street, lms: Landmark[]): string | null {
  let best: { l: Landmark; d: number; q: LngLat } | null = null;
  for (const l of lms) {
    if (Math.abs(l.p[1] - s.c[1]) > 0.05 || Math.abs(l.p[0] - s.c[0]) > 0.08) continue;
    const n = ds.distanceToStreet(l.p, s);
    if (n.dist <= 600 + (l.r ?? 0) && (!best || n.dist - (l.r ?? 0) < best.d - (best.l.r ?? 0))) best = { l, d: n.dist, q: n.point };
  }
  if (!best) return null;
  const name = landmarkLabel(best.l);
  if (best.d < 80 || best.d < (best.l.r ?? 0)) return `In unmittelbarer Nähe: ${name}.`;
  return `Orientierungspunkt: ${name}. Die Straße liegt ${best.l.r ? '' : `${about(best.d)} `}${adjOf(bearing(best.l.p, best.q))} davon.`;
}

/** Startpunkt in Worten: „an der Kreuzung A / B“, sonst „auf der A, nahe B“ */
export function placeText(ds: Dataset, node: number, street: string): string {
  const it = ds.intersections.find((i) => i.n === node);
  if (it) {
    const other = it.s.map((i) => ds.streets[i].name).filter((n) => n !== street);
    if (street && other.length) return `${onStreet(street)}, Ecke ${other.slice(0, 2).join(' / ')}`;
    return `an der Kreuzung ${ds.intersectionLabel(it)}`;
  }
  const name = street || ds.adj[node].map((e) => ds.edgeName(ds.edges[e])).find((n) => n);
  return name ? onStreet(name) : 'an einer unbenannten Straße';
}
