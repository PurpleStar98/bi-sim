/**
 * Aufgaben zum Straßennetz (Kreuzungs- und Zusammenhangstraining).
 * Jede Aufgabe wird ausschließlich aus den OSM-Daten erzeugt und nur dann gestellt,
 * wenn die richtige Antwort anhand der Daten eindeutig ist.
 */
import type { Dataset, Intersection, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { haversine, sliceLine, type LngLat } from '../geo/geo';
import { shuffle } from '../learning/quiz';
import { CLOSENESS, confusableNeighbors, relationText, type Neighbor } from './neighborhood';
import { fromStreet, onStreet, toStreet } from '../data/grammar';

export type TaskType = 'kreuzung-benennen' | 'kreuzung-namen' | 'kreuzung-finden' | 'kreuzt' | 'richtung' | 'lage' | 'parallel' | 'verbindet' | 'nahe' | 'zwischen' | 'verbindung' | 'hinaus' | 'umfeld' | 'bereich' | 'achse' | 'nachbar';

export const TASK_LABEL: Record<TaskType, string> = {
  'kreuzung-benennen': 'Kreuzung im Luftbild benennen',
  'kreuzung-namen': 'Welche Straßen treffen sich hier?',
  'kreuzung-finden': 'Kreuzung auf der Karte finden',
  kreuzt: 'Welche Straße kreuzt?',
  richtung: 'Verlaufsrichtung',
  lage: 'Lage zueinander',
  parallel: 'Parallele Straße',
  verbindet: 'Verbindung zwischen Stadtbezirken',
  nahe: 'Straßen in der Nähe (Mehrfachauswahl)',
  zwischen: 'Querstraße zwischen zwei Kreuzungen',
  verbindung: 'Verbindende Straße zwischen zwei Straßen',
  hinaus: 'Aus dem Bezirk hinaus',
  umfeld: 'Umfeld einer Kreuzung (Mehrfachauswahl)',
  bereich: 'Straßen eines Bezirks (Mehrfachauswahl)',
  achse: 'Hauptachsen Richtung Bezirk',
  nachbar: 'Nachbarstraßen unterscheiden',
};

export interface Option {
  label: string;
  correct: boolean;
  streets?: number[];
}

interface BaseTask {
  key: string; // Lernobjekt-ID
  kind: 'intersection' | 'relation';
  type: TaskType;
  question: string;
  hint?: string;
  focusStreets: number[]; // werden während der Frage hervorgehoben
  focusPoint?: LngLat;
  focusBbox?: [number, number, number, number];
  revealStreets: number[];
  explain: string;
  label: string; // Bezeichnung des Lernobjekts
  district?: string;
  /** Straßen, um die es geht (für Heatmap/Lernstand) */
  subject?: number[];
}
export interface ChoiceTask extends BaseTask {
  mode: 'choice';
  options: Option[];
}
export interface TapTask extends BaseTask {
  mode: 'tap';
  targets: LngLat[]; // jede dieser Stellen gilt als richtig
}
export interface NameTask extends BaseTask {
  mode: 'name';
  names: string[]; // gesuchte Straßennamen
  highlight?: LngLat[]; // markierter Straßenarm (Variante "eine Straße")
}
/** Mehrfachauswahl: alle zutreffenden Optionen markieren */
export interface MultiTask extends BaseTask {
  mode: 'multi';
  options: Option[];
}
export type NetworkTask = ChoiceTask | TapTask | NameTask | MultiTask;

/** Fehlerart je Aufgabentyp (für die Fehleranalyse) */
export function errorTypeFor(t: TaskType): string {
  if (t.startsWith('kreuzung')) return 'kreuzung-nicht-erkannt';
  if (t === 'richtung') return 'richtung-falsch';
  if (t === 'nachbar') return 'nachbarstrasse';
  return 'zusammenhang';
}

/** Bewertung Mehrfachauswahl: (richtig markiert − falsch markiert) / Anzahl richtiger Optionen */
export function scoreMulti(options: Option[], chosen: Set<number>): number {
  const nCorrect = options.filter((o) => o.correct).length;
  let tp = 0;
  let fp = 0;
  options.forEach((o, i) => {
    if (chosen.has(i)) {
      if (o.correct) tp++;
      else fp++;
    }
  });
  return nCorrect ? Math.max(0, (tp - fp) / nCorrect) : 0;
}

const DIRS = [
  { b: 0, label: 'Nord – Süd' },
  { b: 45, label: 'Nordost – Südwest' },
  { b: 90, label: 'Ost – West' },
  { b: 135, label: 'Nordwest – Südost' },
];

export class TaskFactory {
  private touches = new Map<number, Set<number>>();
  /**
   * Gewähltes Trainingsgebiet: Aufgaben UND alle Antwortoptionen stammen nur aus diesem Gebiet.
   * Bewusste Ausnahme: Aufgaben zu Bezirksverbindungen nennen auch Nachbarbezirke außerhalb des Gebiets
   * (das ist ihr Inhalt) – die Antwortstraßen selbst liegen trotzdem im Gebiet.
   */
  private scope: AreaFilter | null = null;
  setScope(area: AreaFilter | null | undefined) {
    this.scope = area ?? null;
    return this;
  }
  private inScope = (s: Street) => !this.scope || this.scope.hasStreet(s);
  private nodeInScope = (n: number) => !this.scope || this.scope.hasNode(n);
  /** Liegt die ganze Aufgabe (Gegenstand und alle Antwortoptionen) im Gebiet? */
  taskInScope(t: NetworkTask): boolean {
    if (!this.scope) return true;
    const ds = this.ds;
    if (t.key.startsWith('intersection:')) {
      const it = ds.intersections.find((x) => x.id === t.key.slice('intersection:'.length));
      if (!it || !this.nodeInScope(it.n)) return false;
      // Optionen sind hier andere Kreuzungen: deren Knoten müssen im Gebiet liegen
      return true;
    }
    const subj = t.subject ?? t.revealStreets.slice(0, 1);
    if (!subj.some((i) => this.inScope(ds.streets[i]))) return false;
    if ('options' in t) return t.options.every((o) => (o.streets ?? []).some((i) => this.inScope(ds.streets[i])));
    return true;
  }
  constructor(readonly ds: Dataset, readonly rng: () => number = Math.random) {
    for (const it of ds.intersections)
      for (const a of it.s)
        for (const b of it.s)
          if (a !== b) {
            if (!this.touches.has(a)) this.touches.set(a, new Set());
            this.touches.get(a)!.add(b);
          }
  }

  private pick<T>(a: T[]): T | undefined {
    return a.length ? a[Math.floor(this.rng() * a.length)] : undefined;
  }
  /** Namen, die nur einmal vorkommen (sonst wäre eine Antwortoption mehrdeutig) */
  private uniqueName(s: Street) {
    return !s.dup;
  }
  private center(s: Street): LngLat {
    return s.c;
  }
  private near(s: Street, maxDist: number, filter: (x: Street) => boolean) {
    return this.ds.streets.filter((x) => x.idx !== s.idx && x.name !== s.name && this.inScope(x) && haversine(this.center(x), this.center(s)) <= maxDist && filter(x));
  }
  /** Bezirke des Gebiets (bei gezeichneten Gebieten: Bezirke, in denen Straßen des Gebiets liegen) */
  private districtsOf(area: AreaFilter | null | undefined): string[] {
    const a = area ?? this.scope;
    if (!a) return this.ds.meta.districts;
    if (a.districts.length) return a.districts;
    return [...new Set(this.ds.streets.filter((s) => a.hasStreet(s) && s.d[0]).map((s) => s.d[0].n))];
  }
  private touchesStreet(a: number, b: number) {
    return this.touches.get(a)?.has(b) ?? false;
  }
  private options(correct: Street[], wrongIn: Street[], n = 4): Option[] | null {
    if (!correct[0] || !this.inScope(correct[0])) return null;
    const wrong = wrongIn.filter(this.inScope);
    const wrongNames = [...new Set(wrong.map((s) => s.name))].filter((nm) => !correct.some((c) => c.name === nm));
    if (wrongNames.length < n - 1) return null;
    const ws = shuffle(wrongNames, this.rng).slice(0, n - 1);
    const c = correct[0];
    return shuffle(
      [{ label: c.name, correct: true, streets: [c.idx] }, ...ws.map((nm) => ({ label: nm, correct: false, streets: wrong.filter((w) => w.name === nm).map((w) => w.idx) }))],
      this.rng,
    );
  }

  kreuzungNamen(it: Intersection): ChoiceTask | null {
    const ds = this.ds;
    const p = ds.nodes[it.n];
    const correctLabel = ds.intersectionLabel(it);
    const others = ds.intersections.filter((o) => o !== it && this.nodeInScope(o.n) && haversine(ds.nodes[o.n], p) < 1500 && ds.intersectionLabel(o) !== correctLabel);
    // bevorzugt Kreuzungen, die eine Straße gemeinsam haben (verwechselbar)
    const similar = shuffle(others.filter((o) => o.s.some((x) => it.s.includes(x))), this.rng);
    const rest = shuffle(others, this.rng);
    const labels: string[] = [];
    const optStreets: number[][] = [];
    for (const o of [...similar, ...rest]) {
      const l = ds.intersectionLabel(o);
      if (labels.includes(l) || sameSet(o.s.map((i) => ds.streets[i].name), it.s.map((i) => ds.streets[i].name))) continue;
      labels.push(l);
      optStreets.push(o.s);
      if (labels.length === 3) break;
    }
    if (labels.length < 3) return null;
    const options = shuffle([{ label: correctLabel, correct: true, streets: it.s }, ...labels.map((l, i) => ({ label: l, correct: false, streets: optStreets[i] }))], this.rng);
    return {
      mode: 'choice', key: `intersection:${it.id}`, kind: 'intersection', type: 'kreuzung-namen',
      question: 'Welche Straßen treffen an der markierten Stelle aufeinander?',
      focusStreets: [], focusPoint: p, revealStreets: it.s, options,
      explain: `Hier treffen sich ${correctLabel}.`, label: correctLabel, district: it.d,
    };
  }

  /** Luftbild einer Kreuzung: eine markierte Straße oder alle Straßen benennen */
  kreuzungBenennen(it: Intersection, variant?: 'eine' | 'alle'): NameTask | null {
    const ds = this.ds;
    const names = [...new Set(it.s.map((i) => ds.streets[i].name))];
    if (names.length < 2 || names.length > 4) return null;
    const v = variant ?? (this.rng() < 0.5 ? 'eine' : 'alle');
    const base = {
      mode: 'name' as const, key: `intersection:${it.id}`, kind: 'intersection' as const, type: 'kreuzung-benennen' as const,
      focusStreets: [], focusPoint: ds.nodes[it.n], revealStreets: it.s, label: ds.intersectionLabel(it), district: it.d,
    };
    if (v === 'alle') {
      return { ...base, names, question: `Wie heißen die ${names.length} Straßen an dieser Kreuzung?`, hint: 'Luftbild, nah herangezoomt. Gib alle Namen ein – Reihenfolge egal, kleine Tippfehler werden toleriert.', explain: `Hier treffen sich ${names.join(', ')}.` };
    }
    // eine Straße: deren Arm (die ersten ~70 m ab der Kreuzung) wird markiert
    const sIdx = it.s[Math.floor(this.rng() * it.s.length)];
    const arm = ds.adj[it.n].map((e) => ds.edges[e]).find((e) => e.street === sIdx);
    if (!arm) return null;
    const line = arm.from === it.n ? arm.coords : arm.coords.slice().reverse();
    const highlight = sliceLine(line, 0, Math.min(70, arm.len));
    const name = ds.streets[sIdx].name;
    return { ...base, names: [name], highlight, question: 'Wie heißt die markierte Straße?', hint: 'Die Straße ist orange markiert. Kleine Tippfehler werden toleriert.', explain: `Markiert war ${name}. Hier treffen sich ${names.join(', ')}.` };
  }

  kreuzungFinden(it: Intersection): TapTask | null {
    const ds = this.ds;
    if (it.s.length < 2) return null;
    const [a, b] = it.s;
    const sa = ds.streets[a];
    const sb = ds.streets[b];
    // Alle Stellen, an denen sich diese beiden Straßen treffen, gelten als richtig
    const targets = (ds.intersectionsByStreet.get(a) ?? []).filter((x) => x.s.includes(b)).map((x) => ds.nodes[x.n]);
    const label = `${ds.streetLabel(sa)} / ${ds.streetLabel(sb)}`;
    return {
      mode: 'tap', key: `intersection:${it.id}`, kind: 'intersection', type: 'kreuzung-finden',
      question: `Wo treffen sich ${ds.streetLabel(sa)} und ${ds.streetLabel(sb)}?`,
      hint: 'Tippe auf die Kreuzung.',
      focusStreets: [], revealStreets: [a, b], targets,
      explain: targets.length > 1 ? `Die beiden Straßen treffen sich an ${targets.length} Stellen – jede zählt.` : 'Die Kreuzung ist markiert.',
      label, district: it.d,
    };
  }

  kreuzt(s: Street): ChoiceTask | null {
    const ds = this.ds;
    const crossing = [...(this.touches.get(s.idx) ?? [])].map((i) => ds.streets[i]).filter((x) => x.name !== s.name && this.uniqueName(x));
    const c = this.pick(crossing);
    if (!c) return null;
    const wrong = this.near(s, 1300, (x) => this.uniqueName(x) && !this.touchesStreet(s.idx, x.idx) && x.len > 120);
    const options = this.options([c], wrong);
    if (!options) return null;
    return {
      mode: 'choice', key: `relation:kreuzt:${s.id}`, kind: 'relation', type: 'kreuzt',
      question: `Welche dieser Straßen kreuzt die ${ds.streetLabel(s)} oder mündet in sie?`,
      hint: 'Die gesuchte Straße ist hervorgehoben.',
      focusStreets: [s.idx], revealStreets: [s.idx, ...options.flatMap((o) => o.streets ?? [])], options,
      explain: `${c.name} trifft direkt auf ${s.name}. Die anderen Straßen haben laut Daten keine Verbindung zu ihr.`,
      label: `Straßen an ${ds.streetLabel(s)}`, district: s.d[0]?.n,
    };
  }

  richtung(s: Street): ChoiceTask | null {
    if (s.str < 0.85 || s.len < 400) return null;
    const dir = DIRS.find((d) => Math.min(Math.abs(s.ax - d.b), 180 - Math.abs(s.ax - d.b)) <= 12);
    if (!dir) return null;
    return {
      mode: 'choice', key: `relation:richtung:${s.id}`, kind: 'relation', type: 'richtung',
      question: `In welche Richtung verläuft die ${this.ds.streetLabel(s)} überwiegend?`,
      focusStreets: [], revealStreets: [s.idx],
      options: DIRS.map((d) => ({ label: d.label, correct: d === dir })),
      explain: `Die Hauptachse der Straße liegt bei etwa ${Math.round(s.ax)}° (0° = Nord).`,
      label: `Richtung ${s.name}`, district: s.d[0]?.n,
    };
  }

  lage(s: Street, forcedDir?: string): ChoiceTask | null {
    const ds = this.ds;
    const m = 0.0015; // ~ 100–165 m Mindestabstand, damit "nördlich" eindeutig ist
    const all = ['nördlich', 'südlich', 'östlich', 'westlich'];
    const dirs = forcedDir && all.includes(forcedDir) ? [forcedDir] : shuffle(all, this.rng);
    for (const dir of dirs) {
      const lonOverlap = (x: Street) => x.bbox[0] < s.bbox[2] && x.bbox[2] > s.bbox[0];
      const latOverlap = (x: Street) => x.bbox[1] < s.bbox[3] && x.bbox[3] > s.bbox[1];
      const test: Record<string, (x: Street) => boolean> = {
        nördlich: (x) => lonOverlap(x) && x.bbox[1] > s.bbox[3] + m,
        südlich: (x) => lonOverlap(x) && x.bbox[3] < s.bbox[1] - m,
        östlich: (x) => latOverlap(x) && x.bbox[0] > s.bbox[2] + m,
        westlich: (x) => latOverlap(x) && x.bbox[2] < s.bbox[0] - m,
      };
      const opposite: Record<string, string> = { nördlich: 'südlich', südlich: 'nördlich', östlich: 'westlich', westlich: 'östlich' };
      const pool = this.near(s, 1800, (x) => this.uniqueName(x) && x.len > 150);
      const yes = pool.filter(test[dir]);
      const no = pool.filter(test[opposite[dir]]);
      const c = this.pick(yes);
      if (!c) continue;
      const options = this.options([c], no);
      if (!options) continue;
      return {
        mode: 'choice', key: `relation:lage:${s.id}:${dir}`, kind: 'relation', type: 'lage',
        question: `Welche dieser Straßen liegt vollständig ${dir} der ${ds.streetLabel(s)}?`,
        focusStreets: [], revealStreets: [s.idx, ...options.flatMap((o) => o.streets ?? [])], options,
        explain: `${c.name} liegt ${dir}, die anderen Straßen liegen ${opposite[dir]} der ${s.name}.`,
        label: `Lage um ${s.name}`, district: s.d[0]?.n,
      };
    }
    return null;
  }

  parallel(s: Street): ChoiceTask | null {
    if (s.str < 0.85 || s.len < 300) return null;
    const ad = (x: Street) => Math.min(Math.abs(x.ax - s.ax), 180 - Math.abs(x.ax - s.ax));
    const par = this.near(s, 700, (x) => this.uniqueName(x) && x.str >= 0.85 && x.len >= 250 && ad(x) <= 12 && !this.touchesStreet(s.idx, x.idx));
    const c = this.pick(par);
    if (!c) return null;
    const crossing = [...(this.touches.get(s.idx) ?? [])].map((i) => this.ds.streets[i]).filter((x) => this.uniqueName(x) && ad(x) >= 50 && x.name !== s.name);
    const options = this.options([c], crossing);
    if (!options) return null;
    return {
      mode: 'choice', key: `relation:parallel:${s.id}`, kind: 'relation', type: 'parallel',
      question: `Welche Straße verläuft parallel zur ${this.ds.streetLabel(s)}?`,
      focusStreets: [s.idx], revealStreets: [s.idx, ...options.flatMap((o) => o.streets ?? [])], options,
      explain: `${c.name} verläuft in gleicher Richtung neben ${s.name}; die anderen Straßen kreuzen sie.`,
      label: `Parallel zu ${s.name}`, district: s.d[0]?.n,
    };
  }

  verbindet(area?: AreaFilter | null, forced?: Street): ChoiceTask | null {
    const ds = this.ds;
    const ok = (s: Street) => s.d.length >= 2 && s.d[1].s >= 0.15 && this.uniqueName(s);
    const multi = ds.streets.filter((s) => ok(s) && (!area || area.hasStreet(s)));
    const c = forced ? (ok(forced) ? forced : undefined) : this.pick(multi);
    if (!c) return null;
    const [A, B] = [c.d[0].n, c.d[1].n];
    const wrong = ds.streets.filter((s) => s.d.length === 1 && (s.d[0].n === A || s.d[0].n === B) && s.len > 500 && s.rank <= 4 && this.uniqueName(s));
    const options = this.options([c], wrong);
    if (!options) return null;
    return {
      mode: 'choice', key: `relation:verbindet:${c.id}`, kind: 'relation', type: 'verbindet',
      question: `Welche Straße verbindet die Stadtbezirke ${A} und ${B}?`,
      focusStreets: [], revealStreets: options.flatMap((o) => o.streets ?? []), options,
      explain: `${c.name} verläuft zu ${Math.round(c.d[0].s * 100)} % in ${A} und zu ${Math.round(c.d[1].s * 100)} % in ${B}. Die anderen liegen jeweils nur in einem Bezirk.`,
      label: `Verbindung ${A} – ${B}`, district: A,
    };
  }

  /** Erzeugt eine gemischte Aufgabenfolge. */

  // ------------------------------------------------------------ Netzverständnis (v0.3)

  /** Straßen, deren Geometrie höchstens r Meter von s entfernt ist */
  private streetsWithin(s: Street, r: number): Set<number> {
    const out = new Set<number>();
    const pts = s.e.flatMap((i) => this.ds.edges[i].coords);
    const step = Math.max(1, Math.floor(pts.length / 60));
    for (let i = 0; i < pts.length; i += step) for (const n of this.ds.edgesNear(pts[i], r)) if (n.edge.street >= 0 && n.edge.street !== s.idx) out.add(n.edge.street);
    return out;
  }
  private multiOptions(correct: Street[], wrong: Street[], nCorrect: number, nWrong: number): Option[] | null {
    const c = shuffle([...new Map(correct.filter((x) => this.uniqueName(x) && this.inScope(x)).map((x) => [x.name, x])).values()], this.rng).slice(0, nCorrect);
    const cNames = new Set(c.map((x) => x.name));
    const w = shuffle([...new Map(wrong.filter((x) => this.uniqueName(x) && this.inScope(x) && !cNames.has(x.name)).map((x) => [x.name, x])).values()], this.rng).slice(0, nWrong);
    if (c.length < 2 || w.length < 2) return null;
    return shuffle([...c.map((x) => ({ label: x.name, correct: true, streets: [x.idx] })), ...w.map((x) => ({ label: x.name, correct: false, streets: [x.idx] }))], this.rng);
  }

  /** Welche Straßen liegen in unmittelbarer Nähe (≤ 250 m)? */
  nahe(s: Street): MultiTask | null {
    const ds = this.ds;
    const near = this.streetsWithin(s, 250);
    // weit entfernt: Abstand der umschließenden Rechtecke > 900 m (schnell, garantiert auch Geometrieabstand > 900 m)
    const gap = (b: number[]) => {
      const dx = Math.max(0, b[0] - s.bbox[2], s.bbox[0] - b[2]) * 68600;
      const dy = Math.max(0, b[1] - s.bbox[3], s.bbox[1] - b[3]) * 111200;
      return Math.hypot(dx, dy);
    };
    const correct = [...near].map((i) => ds.streets[i]).filter((x) => x.name !== s.name && x.len > 100);
    const wrong = this.near(s, 3000, (x) => !near.has(x.idx) && x.len > 150 && gap(x.bbox) > 900);
    const options = this.multiOptions(correct, wrong, 2 + Math.floor(this.rng() * 2), 3);
    if (!options) return null;
    return {
      mode: 'multi', key: `relation:nahe:${s.id}`, kind: 'relation', type: 'nahe',
      question: `Welche dieser Straßen liegen in unmittelbarer Nähe (höchstens 250 m) der ${ds.streetLabel(s)}?`, hint: 'Mehrere Antworten möglich.',
      focusStreets: [], revealStreets: [s.idx, ...options.flatMap((o) => o.streets ?? [])], options,
      explain: `In der Nähe liegen ${options.filter((o) => o.correct).map((o) => o.label).join(', ')}; die anderen sind mindestens 900 m entfernt.`,
      label: `Umgebung ${s.name}`, district: s.d[0]?.n, subject: [s.idx, ...options.filter((o) => o.correct).flatMap((o) => o.streets ?? [])],
    };
  }

  /**
   * Welche Straße ist hier markiert? Antwortoptionen sind die am leichtesten verwechselbaren Nachbarn
   * (Geometrieabstand, Parallelverlauf, ähnliche Größe – siehe neighborhood.ts), alle im Gebiet.
   */
  nachbar(s: Street, opts: { within?: Street[]; radius?: number } = {}): ChoiceTask | null {
    if (!this.inScope(s)) return null;
    const radius = opts.radius ?? CLOSENESS.mittel.radius;
    let neigh = confusableNeighbors(this.ds, s, radius, this.inScope);
    if (opts.within) {
      const set = new Set(opts.within.map((x) => x.idx));
      neigh = neigh.filter((n) => set.has(n.street.idx));
    }
    const names = new Set([s.name]);
    const picked: Neighbor[] = [];
    for (const n of neigh) {
      if (names.has(n.street.name)) continue;
      names.add(n.street.name);
      picked.push(n);
      if (picked.length === 3) break;
    }
    if (picked.length < 3) return null;
    const options = shuffle([{ label: s.name, correct: true, streets: [s.idx] }, ...picked.map((n) => ({ label: n.street.name, correct: false, streets: [n.street.idx] }))], this.rng);
    return {
      mode: 'choice', key: `relation:nachbar:${s.id}`, kind: 'relation', type: 'nachbar',
      question: 'Welche Straße ist hier markiert?', hint: 'Alle Antworten sind Straßen ganz in der Nähe.',
      focusStreets: [s.idx], revealStreets: [s.idx, ...picked.map((n) => n.street.idx)], options,
      explain: `Markiert war ${this.ds.streetLabel(s)}. ${picked.map((n) => `${n.street.name}: ${relationText(n)}`).join(' · ')}.`,
      label: `Nachbarstraßen: ${s.name}`, district: s.d[0]?.n, subject: [s.idx],
    };
  }

  /** Du fährst auf X von A nach B – welche Straße kreuzt du dazwischen? */
  zwischen(x: Street): ChoiceTask | null {
    const ds = this.ds;
    const ints = (ds.intersectionsByStreet.get(x.idx) ?? []).filter((it) => it.s.length === 2);
    if (ints.length < 3) return null;
    const xEdges = new Set(x.e);
    for (let tries = 0; tries < 8; tries++) {
      const a = this.pick(ints)!;
      const b = this.pick(ints)!;
      if (a === b) continue;
      const d = haversine(ds.nodes[a.n], ds.nodes[b.n]);
      if (d < 300 || d > 1800) continue;
      // Weg entlang X (Breitensuche nur über Abschnitte von X)
      const prev = new Map<number, number>();
      const seen = new Set([a.n]);
      const queue = [a.n];
      while (queue.length) {
        const u = queue.shift()!;
        if (u === b.n) break;
        for (const eid of ds.adj[u]) {
          if (!xEdges.has(eid)) continue;
          const e = ds.edges[eid];
          const v = e.from === u ? e.to : e.from;
          if (seen.has(v)) continue;
          seen.add(v);
          prev.set(v, u);
          queue.push(v);
        }
      }
      if (!seen.has(b.n)) continue;
      const path: number[] = [];
      for (let c: number | undefined = prev.get(b.n); c !== undefined && c !== a.n; c = prev.get(c)) path.push(c);
      const nameA = ds.streets[a.s.find((i) => i !== x.idx)!].name;
      const nameB = ds.streets[b.s.find((i) => i !== x.idx)!].name;
      const between = new Set<string>();
      for (const n of path) for (const eid of ds.adj[n]) { const st = ds.edges[eid].street; if (st >= 0 && ds.streets[st].name !== x.name) between.add(ds.streets[st].name); }
      between.delete(nameA);
      between.delete(nameB);
      const crossCand = [...between].map((nm) => ds.byStreetName.get(nm)![0]).filter((st) => this.uniqueName(st));
      if (!crossCand.length) continue;
      const c = this.pick(crossCand)!;
      const pathSet = new Set(path);
      const outside = ints.filter((it) => !pathSet.has(it.n) && it !== a && it !== b).map((it) => ds.streets[it.s.find((i) => i !== x.idx)!]).filter((st) => !between.has(st.name) && st.name !== nameA && st.name !== nameB);
      const options = this.options([c], outside.length >= 3 ? outside : [...outside, ...this.near(x, 1500, (st) => !this.touchesStreet(x.idx, st.idx) && !between.has(st.name))]);
      if (!options) continue;
      return {
        mode: 'choice', key: `relation:zwischen:${x.id}`, kind: 'relation', type: 'zwischen',
        question: `Du fährst ${onStreet(ds.streetLabel(x))} ${fromStreet(nameA)} ${toStreet(nameB)}. Welche Straße kreuzt du dazwischen?`,
        focusStreets: [], revealStreets: [x.idx, ...a.s, ...b.s, ...options.flatMap((o) => o.streets ?? [])], options,
        explain: `Zwischen ${nameA} und ${nameB} kreuzt die ${x.name}: ${[...between].join(', ')}. Die anderen Straßen treffen woanders auf die ${x.name}.`,
        label: `Abfolge ${x.name}`, district: x.d[0]?.n, subject: [x.idx, c.idx],
      };
    }
    return null;
  }

  /** Welche Straße verbindet A und B direkt? (A und B berühren sich nicht) */
  verbindung(a: Street): ChoiceTask | null {
    const ds = this.ds;
    const neighbors = [...(this.touches.get(a.idx) ?? [])].map((i) => ds.streets[i]).filter((c) => this.uniqueName(c) && c.name !== a.name);
    for (const c of shuffle(neighbors, this.rng).slice(0, 8)) {
      const bs = [...(this.touches.get(c.idx) ?? [])].map((i) => ds.streets[i]).filter((b) => b.idx !== a.idx && b.name !== a.name && this.uniqueName(b) && !this.touchesStreet(a.idx, b.idx) && haversine(a.c, b.c) < 2500);
      const b = this.pick(bs);
      if (!b) continue;
      const wrong = [...(this.touches.get(a.idx) ?? []), ...(this.touches.get(b.idx) ?? [])].map((i) => ds.streets[i]).filter((w) => w.name !== c.name && w.name !== a.name && w.name !== b.name && !(this.touchesStreet(w.idx, a.idx) && this.touchesStreet(w.idx, b.idx)));
      const options = this.options([c], wrong);
      if (!options) continue;
      return {
        mode: 'choice', key: `relation:verbindung:${a.id}`, kind: 'relation', type: 'verbindung',
        question: `Welche Straße verbindet die ${ds.streetLabel(a)} direkt mit der ${ds.streetLabel(b)}?`,
        focusStreets: [], revealStreets: [a.idx, b.idx, ...options.flatMap((o) => o.streets ?? [])], options,
        explain: `${c.name} trifft sowohl auf ${a.name} als auch auf ${b.name}. Die anderen Straßen berühren nur eine der beiden.`,
        label: `Verbindungen ${a.name}`, district: a.d[0]?.n, subject: [a.idx, b.idx, c.idx],
      };
    }
    return null;
  }

  /** Welche Straße führt aus dem Bezirk hinaus? */
  hinaus(area?: AreaFilter | null, district?: string, forced?: Street): ChoiceTask | null {
    const ds = this.ds;
    const D = district ?? this.pick(this.districtsOf(area))!;
    if (!D) return null;
    const leaving = ds.streets.filter((s) => s.d.length >= 2 && s.d.some((d) => d.n === D && d.s >= 0.15) && s.d.some((d) => d.n !== D && d.s >= 0.15) && this.uniqueName(s) && s.len > 300 && this.inScope(s));
    const inside = ds.streets.filter((s) => s.d.length === 1 && s.d[0].n === D && s.len > 300 && this.uniqueName(s));
    const c = forced ?? this.pick(leaving);
    if (!c) return null;
    // die Straße muss wirklich aus D hinausführen (bei gespeicherten Lernobjekten erneut prüfen)
    const other = c.d.find((d) => d.n !== D && d.s >= 0.15)?.n ?? c.d.find((d) => d.n !== D)?.n;
    if (!other || !c.d.some((d) => d.n === D)) return null;
    const options = this.options([c], inside);
    if (!options) return null;
    return {
      mode: 'choice', key: `relation:hinaus:${c.id}`, kind: 'relation', type: 'hinaus',
      question: `Welche dieser Straßen führt aus dem Stadtbezirk ${D} hinaus?`,
      focusStreets: [], revealStreets: options.flatMap((o) => o.streets ?? []), options,
      explain: `${c.name} verläuft von ${D} nach ${other}. Die anderen Straßen liegen vollständig in ${D}.`,
      label: `Aus ${D} hinaus`, district: D, subject: [c.idx],
    };
  }

  /** Welche Straßen liegen im Umfeld (≤ 300 m) einer Kreuzung? */
  umfeld(it: Intersection): MultiTask | null {
    const ds = this.ds;
    const p = ds.nodes[it.n];
    const nearSet = new Set(ds.edgesNear(p, 300).map((n) => n.edge.street).filter((x) => x >= 0 && !it.s.includes(x)));
    const near1200 = new Set(ds.edgesNear(p, 1200).map((n) => n.edge.street));
    const correct = [...nearSet].map((i) => ds.streets[i]).filter((x) => !it.s.some((j) => ds.streets[j].name === x.name));
    const wrong = ds.streets.filter((x) => !near1200.has(x.idx) && haversine(x.c, p) < 3500 && x.len > 150);
    const options = this.multiOptions(correct, wrong, 2 + Math.floor(this.rng() * 2), 3);
    if (!options) return null;
    const label = ds.intersectionLabel(it);
    return {
      mode: 'multi', key: `relation:umfeld:${ds.streets[it.s[0]].id}`, kind: 'relation', type: 'umfeld',
      question: `Welche dieser Straßen liegen im Umfeld (höchstens 300 m) der Kreuzung ${label}?`, hint: 'Mehrere Antworten möglich.',
      focusStreets: [], revealStreets: [...it.s, ...options.flatMap((o) => o.streets ?? [])], options,
      explain: `Nah an der Kreuzung: ${options.filter((o) => o.correct).map((o) => o.label).join(', ')}. Die anderen sind über 1,2 km entfernt.`,
      label: `Umfeld ${label}`, district: it.d, subject: [...it.s, ...options.filter((o) => o.correct).flatMap((o) => o.streets ?? [])],
    };
  }

  /** Welche Straßen gehören zum Bezirk? */
  bereich(area?: AreaFilter | null, district?: string): MultiTask | null {
    const ds = this.ds;
    const D = district ?? this.pick(this.districtsOf(area))!;
    const dist = ds.districts.find((d) => d.name === D);
    if (!dist) return null;
    const inside = ds.streets.filter((s) => s.d.length === 1 && s.d[0].n === D && s.len > 250);
    const cx = (dist.bbox[0] + dist.bbox[2]) / 2;
    const cy = (dist.bbox[1] + dist.bbox[3]) / 2;
    const outside = ds.streets.filter((s) => s.d.length === 1 && s.d[0].n !== D && s.len > 250 && haversine(s.c, [cx, cy]) < 6000);
    const options = this.multiOptions(inside, outside, 3, 3);
    if (!options) return null;
    return {
      mode: 'multi', key: `relation:bereich:d=${D}`, kind: 'relation', type: 'bereich',
      question: `Welche dieser Straßen liegen im Stadtbezirk ${D}?`, hint: 'Mehrere Antworten möglich.',
      focusStreets: [], revealStreets: options.flatMap((o) => o.streets ?? []), options,
      explain: `In ${D}: ${options.filter((o) => o.correct).map((o) => o.label).join(', ')}. Die anderen liegen in Nachbarbezirken.`,
      label: `Straßen in ${D}`, district: D, subject: options.flatMap((o) => o.streets ?? []),
    };
  }

  /** Welche Hauptverkehrsstraße führt von der Innenstadt Richtung Bezirk Y? */
  achse(area?: AreaFilter | null, forced?: Street): ChoiceTask | null {
    const ds = this.ds;
    const major = ds.streets.filter((s) => s.rank <= 3 && s.len > 800 && this.uniqueName(s));
    const ok = (s: Street, Y: string) => s.d.some((d) => d.n === 'Mitte' && d.s >= 0.05) && s.d.some((d) => d.n === Y && d.s >= 0.15);
    const candidates = forced ? [forced] : shuffle(major.filter((s) => s.d.some((d) => d.n === 'Mitte') && s.d.length >= 2 && (!area || area.hasStreet(s))), this.rng);
    for (const c of candidates) {
      const Y = c.d.filter((d) => d.n !== 'Mitte' && d.s >= 0.15).map((d) => d.n)[0];
      if (!Y || !ok(c, Y)) continue;
      const wrong = major.filter((s) => !s.d.some((d) => d.n === Y) && s.name !== c.name);
      const options = this.options([c], wrong);
      if (!options) continue;
      return {
        mode: 'choice', key: `relation:achse:${c.id}`, kind: 'relation', type: 'achse',
        question: `Welche Hauptverkehrsstraße führt von der Innenstadt (Mitte) in den Stadtbezirk ${Y}?`,
        focusStreets: [], revealStreets: options.flatMap((o) => o.streets ?? []), options,
        explain: `${c.name} verbindet Mitte mit ${Y}. Die anderen Hauptstraßen erreichen ${Y} nicht.`,
        label: `Achse ${c.name}`, district: Y, subject: [c.idx],
      };
    }
    return null;
  }

  /** Aufgabe zu einer bestimmten Straße – in der Reihenfolge der gewünschten Typen (für gezielte Wiederholung) */
  taskForStreet(s: Street, types: TaskType[]): NetworkTask | null {
    const ds = this.ds;
    const ints = ds.intersectionsByStreet.get(s.idx) ?? [];
    for (const t of types) {
      let r: NetworkTask | null = null;
      const it = this.pick(ints.filter((x) => x.s.length >= 2 && x.s.length <= 4));
      switch (t) {
        case 'kreuzung-benennen': r = it ? this.kreuzungBenennen(it) : null; break;
        case 'kreuzung-namen': r = it ? this.kreuzungNamen(it) : null; break;
        case 'kreuzung-finden': r = it ? this.kreuzungFinden(it) : null; break;
        case 'umfeld': r = it ? this.umfeld(it) : null; break;
        case 'kreuzt': r = this.kreuzt(s); break;
        case 'richtung': r = this.richtung(s); break;
        case 'lage': r = this.lage(s); break;
        case 'parallel': r = this.parallel(s); break;
        case 'nahe': r = this.nahe(s); break;
        case 'zwischen': r = this.zwischen(s); break;
        case 'verbindung': r = this.verbindung(s); break;
        case 'hinaus': r = s.d.length >= 2 ? this.hinaus(null, s.d[0].n) : null; break;
        case 'bereich': r = s.d[0] ? this.bereich(null, s.d[0].n) : null; break;
        case 'achse': r = s.rank <= 3 ? this.achse(null, s) : null; break;
        case 'verbindet': r = s.d.length >= 2 ? this.verbindet(null, s) : null; break;
        case 'nachbar': r = this.nachbar(s); break;
      }
      if (r) return { ...r, subject: r.subject ?? [s.idx] };
    }
    return null;
  }

  private byType(type: TaskType, streets: Street[], ints: Intersection[], area: AreaFilter | null): NetworkTask | null {
    if (type === 'kreuzung-namen' || type === 'kreuzung-finden' || type === 'kreuzung-benennen' || type === 'umfeld') {
      const it = this.pick(ints);
      if (!it) return null;
      return type === 'kreuzung-namen' ? this.kreuzungNamen(it) : type === 'kreuzung-finden' ? this.kreuzungFinden(it) : type === 'umfeld' ? this.umfeld(it) : this.kreuzungBenennen(it);
    }
    if (type === 'verbindet') return this.verbindet(area);
    if (type === 'hinaus') return this.hinaus(area);
    if (type === 'bereich') return this.bereich(area);
    if (type === 'achse') return this.achse(area);
    const s = this.pick(streets);
    return s ? this.taskForStreet(s, [type]) : null;
  }

  /**
   * Aufgaben zusammenstellen. Robust: Ein Fehler bei einer einzelnen Aufgabe (z. B. ungewöhnliche Geodaten oder ein
   * altes Lernobjekt) überspringt nur diese Aufgabe – der Start scheitert nie daran. Fällige Wiederholungen außerhalb
   * des Gebiets werden vorab günstig aussortiert, die Rechenzeit ist begrenzt.
   */
  generate(opts: { count: number; area?: AreaFilter | null; types?: TaskType[]; difficulty?: 1 | 2 | 3; dueKeys?: string[]; onError?: (where: string, e: unknown) => void; budgetMs?: number }): NetworkTask[] {
    const ds = this.ds;
    const types = opts.types?.length ? opts.types : (Object.keys(TASK_LABEL) as TaskType[]);
    const diff = opts.difficulty ?? 2;
    const area = opts.area ?? null;
    this.scope = area;
    const t0 = Date.now();
    const budget = opts.budgetMs ?? 2500;
    const errors = new Set<string>();
    const safe = <T,>(where: string, f: () => T): T | null => {
      try {
        return f();
      } catch (e) {
        const m = `${where}: ${(e as Error)?.message ?? e}`;
        if (!errors.has(m)) {
          errors.add(m);
          opts.onError?.(where, e);
        }
        return null;
      }
    };
    const streets = ds.streets.filter((s) => (!area || area.hasStreet(s)) && ds.streetDifficulty(s) <= diff);
    const ints = ds.intersections.filter((it) => (!area || area.hasNode(it.n)) && it.s.every((i) => ds.streetDifficulty(ds.streets[i]) <= diff));
    const out: NetworkTask[] = [];
    const used = new Set<string>();
    // fällige Wiederholungen zuerst (nur solche, die im Gebiet liegen können; höchstens ein Teil der Rechenzeit)
    for (const key of opts.dueKeys ?? []) {
      if (out.length >= opts.count || Date.now() - t0 > budget * 0.6) break;
      if (!this.keyMayBeInScope(key)) continue;
      const t = safe(`Wiederholung ${key}`, () => this.fromKey(key));
      if (t && types.includes(t.type) && !used.has(t.key) && safe('Gebietsprüfung', () => this.taskInScope(t))) {
        out.push(t);
        used.add(t.key);
      }
    }
    let guard = 0;
    while (out.length < opts.count && guard++ < opts.count * 40 && Date.now() - t0 < budget) {
      const type = this.pick(types)!;
      const t = safe(`Aufgabentyp ${type}`, () => this.byType(type, streets, ints, area));
      if (t && !used.has(t.key) && safe('Gebietsprüfung', () => this.taskInScope(t))) {
        out.push(t);
        used.add(t.key);
      }
    }
    return out;
  }

  private byId?: Map<string, Street>;
  private intById?: Map<string, Intersection>;
  private streetById(id: string) {
    this.byId ??= new Map(this.ds.streets.map((s) => [s.id, s]));
    return this.byId.get(id);
  }
  private intersectionById(id: string) {
    this.intById ??= new Map(this.ds.intersections.map((it) => [it.id, it]));
    return this.intById.get(id);
  }
  /** Schneller Vorabtest: kann die Aufgabe zu diesem Lernobjekt überhaupt im Gebiet liegen? */
  private keyMayBeInScope(key: string): boolean {
    if (!this.scope) return true;
    const [kind, a] = key.split(':');
    if (kind === 'intersection') {
      const it = this.intersectionById(key.slice('intersection:'.length));
      return !!it && this.nodeInScope(it.n);
    }
    if (kind !== 'relation') return false;
    if (a === 'bereich') return this.districtsOf(this.scope).includes(key.split(':').slice(2).join(':').replace(/^d=/, ''));
    const sid = key.split(':').slice(2).join(':').replace(/:(nördlich|südlich|östlich|westlich)$/, '');
    const s = this.streetById(sid);
    // Bezirksverbindungen dürfen außerhalb beginnen (siehe Kopfkommentar zu setScope)
    return !!s && (a === 'verbindet' || this.inScope(s));
  }

  /** Aufgabe zu einem gespeicherten Lernobjekt wiederherstellen (für Wiederholungen). */
  fromKey(key: string): NetworkTask | null {
    const ds = this.ds;
    const [kind, a] = key.split(':');
    if (kind === 'intersection') {
      const it = this.intersectionById(key.slice('intersection:'.length));
      if (!it) return null;
      const r = this.rng();
      return (r < 0.34 ? this.kreuzungBenennen(it) : r < 0.67 ? this.kreuzungNamen(it) : null) ?? this.kreuzungFinden(it);
    }
    if (kind === 'relation') {
      const sid = key.split(':').slice(2).join(':').replace(/:(nördlich|südlich|östlich|westlich)$/, '');
      const s = this.streetById(sid);
      if (a === 'verbindet') {
        const v = this.streetById(key.slice('relation:verbindet:'.length));
        return v ? this.verbindet(undefined, v) : null;
      }
      if (a === 'bereich') return this.bereich(null, sid.replace(/^d=/, ''));
      if (a === 'hinaus') {
        const c = this.streetById(sid);
        return c && c.d.length >= 2 ? this.hinaus(null, c.d.find((d) => d.s >= 0.15)?.n, c) : null;
      }
      if (a === 'achse') return s ? this.achse(null, s) : null;
      if (a === 'umfeld' && s) {
        const it = (ds.intersectionsByStreet.get(s.idx) ?? []).find((x) => x.s[0] === s.idx);
        return it ? this.umfeld(it) : null;
      }
      if (!s) return null;
      if (a === 'kreuzt') return this.kreuzt(s);
      if (a === 'richtung') return this.richtung(s);
      if (a === 'lage') return this.lage(s, key.split(':').pop());
      if (a === 'parallel') return this.parallel(s);
      if (a === 'nahe') return this.nahe(s);
      if (a === 'nachbar') return this.nachbar(s);
      if (a === 'zwischen') return this.zwischen(s);
      if (a === 'verbindung') return this.verbindung(s);
    }
    return null;
  }
}

function sameSet(a: string[], b: string[]) {
  const sa = new Set(a);
  return a.length === b.length && b.every((x) => sa.has(x));
}
