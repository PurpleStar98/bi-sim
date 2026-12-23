/**
 * Adaptive Trainingsplanung (Tagestraining und Fokus-Training).
 *
 * Ausgangsverteilung: je ca. 20 % fällige Wiederholungen, Schwächen, neue Straßen, räumliche Zusammenhänge,
 * Simulation/Route. Angepasst wird nach Lernstand:
 *  - keine fälligen Wiederholungen → Anteil geht an Schwächen/Neues
 *  - viele schwache Straßen → mehr Schwächen, weniger Neues
 *  - wenig Grundlage (< 30 trainierte Straßen) → mehr neue Straßen, Simulation erst ab 10 Straßen
 *  - räumliche Orientierung deutlich schwächer als Straßenerkennung → mehr Zusammenhangsaufgaben
 * Geografischer Schwerpunkt: der Bezirk mit den meisten schwachen/fälligen Straßen im gewählten Gebiet.
 * Fehler werden nicht mit derselben Aufgabe wiederholt, sondern mit einer passenden Übungsform (siehe REMEDIATION).
 */
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import type { LngLat } from '../geo/geo';
import { buildAreaFilter } from '../data/areas';
import { AreaScope, districtWithin } from '../data/scope';
import type { KnowledgeModel, Mode } from '../stats/knowledge';
import { StreetResolver, streetEstimate, topErrors } from '../stats/knowledge';
import { TaskFactory, type NetworkTask, type TaskType } from '../tasks/networkTasks';
import { generateRouteTask, withOwnStart, type RouteTask } from '../tasks/routeTasks';
import { candidateStreets, shuffle } from './quiz';
import { ERROR_LABEL } from './quiz';
import { isDue, type LearnItem } from './srs';

export type StepKind = 'quiz' | 'net' | 'route' | 'sim';
export interface PlanStep {
  kind: StepKind;
  title: string;
  reason: string;
  streets?: Street[];
  tasks?: NetworkTask[];
  task?: RouteTask;
  simStage?: number;
  area?: AreaFilter | null;
  /** Straßen, die während der Fragen nicht beschriftet werden (z. B. alle Straßen eines Nachbarschaftsbereichs) */
  hideLabels?: number[];
}
export interface Plan {
  goal: string;
  steps: PlanStep[];
}

/** Welche Übungsform passt zu welchem Fehler? */
export const REMEDIATION: Record<string, TaskType[]> = {
  'kreuzung-nicht-erkannt': ['kreuzung-benennen', 'kreuzung-namen', 'umfeld'],
  'richtung-falsch': ['richtung', 'lage', 'achse'],
  nachbarstrasse: ['nachbar', 'kreuzt', 'parallel', 'nahe'],
  namensvetter: ['bereich', 'hinaus', 'nahe'],
  'falscher-bezirk': ['bereich', 'lage', 'hinaus', 'nahe'],
  'falsche-gegend': ['lage', 'nahe', 'achse', 'kreuzt'],
  'falsch-eingeordnet': ['lage', 'nahe', 'kreuzt'],
  'position-falsch': ['nahe', 'lage', 'umfeld'],
  zusammenhang: ['verbindung', 'zwischen', 'nahe', 'kreuzt'],
  'nicht-erkannt': ['kreuzung-benennen', 'kreuzt', 'nahe'],
  // „nie gehört“: zuerst Lage und Umfeld kennenlernen; „komme nicht drauf“: Namen aktiv abrufen
  unbekannt: ['nahe', 'bereich', 'kreuzt'],
  abruf: ['kreuzung-benennen', 'kreuzung-namen', 'kreuzt'],
  ausgelassen: ['nahe', 'kreuzt', 'lage'],
};
const DEFAULT_REMEDIATION: TaskType[] = ['kreuzt', 'nahe', 'lage', 'kreuzung-benennen', 'zwischen', 'verbindung'];
const SPATIAL_TYPES: TaskType[] = ['nachbar', 'nahe', 'zwischen', 'verbindung', 'hinaus', 'umfeld', 'bereich', 'achse', 'kreuzt', 'lage', 'parallel', 'kreuzung-benennen'];

export interface PlanInput {
  ds: Dataset;
  items: LearnItem[];
  model: KnowledgeModel;
  area: AreaFilter | null;
  minutes: number;
  rng?: () => number;
  now?: number;
  /** eigener Startpunkt: Routenaufgaben beginnen dort */
  startPoint?: { node: number; label: string; point?: LngLat } | null;
}

interface Ctx extends PlanInput {
  rng: () => number;
  now: number;
  factory: TaskFactory;
}

/** Bezirk mit dem größten Handlungsbedarf (schwach + fällig) */
function focusDistrict(rows: { s: Street; level: string; due: number }[]) {
  const score = new Map<string, number>();
  for (const r of rows) {
    const d = r.s.d[0]?.n;
    if (!d) continue;
    const v = (r.level === 'rot' || r.level === 'orange' ? 1 : 0) + (r.due > 0 ? 1 : 0);
    if (v) score.set(d, (score.get(d) ?? 0) + v);
  }
  const best = [...score.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 3 ? { name: best[0], count: best[1] } : null;
}

function remediationFor(errs: [string, number][]): TaskType[] {
  const first = errs[0]?.[0];
  return (first && REMEDIATION[first]) || DEFAULT_REMEDIATION;
}

function weakSteps(c: Ctx, weak: Street[], label: string): PlanStep[] {
  const { ds, model, factory } = c;
  const quiz: Street[] = [];
  const tasks: NetworkTask[] = [];
  const reasons = new Map<string, number>();
  for (const s of weak) {
    const k = model.streets.get(s.idx);
    const errs = topErrors(k);
    const erk = streetEstimate(k, 'erkennung', c.now);
    // Lage nicht gewusst → erst wieder finden lassen, sonst Zusammenhänge üben
    if (erk.level === 'rot' || erk.level === 'none' || c.rng() < 0.35) quiz.push(s);
    const t = factory.taskForStreet(s, shuffle(remediationFor(errs).slice(0, 3), c.rng).concat(DEFAULT_REMEDIATION));
    if (t) tasks.push(t);
    const e = errs[0]?.[0] ?? 'allgemein';
    reasons.set(e, (reasons.get(e) ?? 0) + 1);
  }
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0];
  const why = top && top[0] !== 'allgemein' ? `häufigster Fehler: „${ERROR_LABEL[top[0]] ?? top[0]}“ → passende Übungsform statt derselben Frage` : 'niedrige Kenntniswerte';
  const out: PlanStep[] = [];
  if (quiz.length) out.push({ kind: 'quiz', title: `Schwache Straßen wiederfinden (${quiz.length})`, reason: `${label}: ${quiz.length} schwache/unsichere Straßen, deren Lage noch nicht sitzt.`, streets: quiz });
  if (tasks.length) out.push({ kind: 'net', title: `Schwächen gezielt üben (${tasks.length})`, reason: `${label}: ${why}.`, tasks });
  void ds;
  return out;
}

export function planDaily(input: PlanInput): Plan {
  const c: Ctx = { ...input, rng: input.rng ?? Math.random, now: input.now ?? Date.now(), factory: new TaskFactory(input.ds, input.rng ?? Math.random).setScope(input.area) };
  const { ds, items, model, area } = c;
  const res = new StreetResolver(ds);
  const units = Math.max(10, Math.round((input.minutes * 60) / 25));
  const inArea = (s: Street) => !area || area.hasStreet(s);
  const rows = ds.streets.filter(inArea).map((s) => {
    const k = model.streets.get(s.idx);
    return { s, k, level: streetEstimate(k, 'gesamt', c.now).level, erk: streetEstimate(k, 'erkennung', c.now), raum: streetEstimate(k, 'raum', c.now), due: k?.due ?? 0 };
  });
  const trained = rows.filter((r) => r.level !== 'none').length;
  const weak = rows.filter((r) => r.level === 'rot' || r.level === 'orange').sort((a, b) => (streetEstimate(a.k, 'gesamt').value ?? 1) - (streetEstimate(b.k, 'gesamt').value ?? 1));
  // fällige Wiederholungen nur aus dem Gebiet (zentrale Gebietslogik)
  const scope = new AreaScope(ds, area);
  const dueItems = items.filter((it) => isDue(it, c.now) && scope.learnItem(it));
  const fd = focusDistrict(rows);

  // Anteile
  const share = { due: 0.2, weak: 0.2, neu: 0.2, raum: 0.2, simroute: 0.2 };
  const notes: string[] = [];
  if (!dueItems.length) {
    share.weak += 0.1;
    share.neu += 0.1;
    share.due = 0;
  } else if (dueItems.length > units * 0.4) {
    share.due = 0.35;
    share.neu = 0.1;
    notes.push('viele fällige Wiederholungen');
  }
  if (weak.length > 15) {
    share.weak += 0.1;
    share.neu = Math.max(0.05, share.neu - 0.1);
    notes.push('viele schwache Straßen');
  }
  if (trained < 30) {
    share.neu += 0.15;
    share.raum -= 0.05;
    share.simroute = trained >= 10 ? 0.1 : 0;
    notes.push(trained < 10 ? 'Grundlagen aufbauen (Simulation ab 10 trainierten Straßen)' : 'Grundlagen aufbauen');
  }
  const erkAvg = avg(rows.map((r) => r.erk.value));
  const raumAvg = avg(rows.map((r) => r.raum.value));
  if (Number.isFinite(erkAvg) && Number.isFinite(raumAvg) && raumAvg < erkAvg - 0.15) {
    share.raum += 0.1;
    notes.push('räumliche Zusammenhänge hinken der Straßenerkennung hinterher');
  }

  const steps: PlanStep[] = [];
  const n = (x: number) => Math.round(units * x);
  // 1. fällige Wiederholungen
  const dueStreetItems = dueItems.filter((i) => i.kind === 'street').sort((a, b) => a.due - b.due);
  const dueNet = dueItems.filter((i) => i.kind === 'intersection' || i.kind === 'relation').sort((a, b) => a.due - b.due);
  const nDue = n(share.due);
  if (nDue > 0 && dueItems.length) {
    const streets = dueStreetItems.slice(0, Math.ceil(nDue * 0.6)).map((i) => ds.streets[res.forItem(i.id)[0]]).filter(Boolean);
    if (streets.length) steps.push({ kind: 'quiz', title: `Fällige Wiederholungen: Straßen (${streets.length})`, reason: `${dueStreetItems.length} Straßen haben ihren Wiederholungstermin erreicht – Abstände wachsen, wenn du sie weißt.`, streets });
    const tasks = dueNet.slice(0, Math.max(1, nDue - streets.length)).map((i) => c.factory.fromKey(i.id)).filter((t): t is NetworkTask => !!t && c.factory.taskInScope(t));
    if (tasks.length) steps.push({ kind: 'net', title: `Fällige Wiederholungen: Kreuzungen & Zusammenhänge (${tasks.length})`, reason: `${dueNet.length} Kreuzungs-/Zusammenhangsaufgaben sind fällig.`, tasks });
  }
  // 2. Schwächen (mit geografischem Schwerpunkt)
  const nWeak = n(share.weak);
  if (nWeak > 0 && weak.length) {
    const ordered = fd ? [...weak.filter((r) => r.s.d[0]?.n === fd.name), ...weak.filter((r) => r.s.d[0]?.n !== fd.name)] : weak;
    steps.push(...weakSteps(c, ordered.slice(0, Math.max(2, Math.round(nWeak / 1.5))).map((r) => r.s), fd ? `Schwerpunkt ${fd.name}` : 'Schwächen'));
  }
  // 3. neue Straßen (wichtige zuerst, Schwerpunktbezirk bevorzugt)
  const nNew = n(share.neu);
  if (nNew > 0) {
    const difficulty = trained < 60 ? 1 : trained < 250 ? 2 : 3;
    let fresh = candidateStreets(ds, area, difficulty).filter((s) => !model.streets.get(s.idx));
    if (!fresh.length) fresh = candidateStreets(ds, area, 3).filter((s) => !model.streets.get(s.idx));
    fresh.sort((a, b) => a.rank - b.rank || b.len - a.len);
    const pick = shuffle(fresh.slice(0, nNew * 4), c.rng).slice(0, nNew);
    if (pick.length) steps.push({ kind: 'quiz', title: `Neue Straßen (${pick.length})`, reason: `Noch ${fresh.length} untrainierte Straßen ${area ? `in „${area.name}“` : 'in Bielefeld'} – wichtige/lange Straßen zuerst, damit das Grundgerüst entsteht.`, streets: pick });
  }
  // 4. räumliche Zusammenhänge
  const nRaum = n(share.raum);
  if (nRaum > 0 && trained < 3) {
    const tasks = c.factory.generate({ count: Math.max(3, nRaum), area, types: ['kreuzung-namen', 'kreuzung-benennen', 'achse'], difficulty: 1 });
    if (tasks.length) steps.push({ kind: 'net', title: `Erste Kreuzungen (${tasks.length})`, reason: 'Einstieg: Kreuzungen und Achsen der Hauptstraßen als Grundgerüst kennenlernen.', tasks });
  } else if (nRaum > 0) {
    // Schwerpunktbezirk immer innerhalb des gewählten Gebiets (Schnittmenge, nie der ganze Bezirk)
    const fdArea = fd ? districtWithin(ds, area, fd.name) : area;
    let tasks = c.factory.generate({ count: nRaum, area: fdArea ?? area, types: SPATIAL_TYPES, difficulty: trained < 60 ? 1 : 2 });
    if (tasks.length < Math.min(2, nRaum)) tasks = c.factory.generate({ count: nRaum, area, types: SPATIAL_TYPES, difficulty: trained < 60 ? 1 : 2 });
    c.factory.setScope(area);
    if (tasks.length) steps.push({ kind: 'net', title: `Räumliche Zusammenhänge (${tasks.length})`, reason: `Straßen als Netz verstehen: Nähe, Abfolge, Verbindungen, Bezirke${fd ? ` – Schwerpunkt ${fd.name}` : ''}.`, tasks });
  }
  // 5. Simulation oder Route (je nachdem, was schwächer ist)
  if (share.simroute > 0) {
    const routeVal = avg(rows.map((r) => streetEstimate(r.k, 'route', c.now).value));
    const simVal = avg(rows.map((r) => streetEstimate(r.k, 'simulation', c.now).value));
    const preferRoute = Number.isFinite(routeVal) && Number.isFinite(simVal) ? routeVal < simVal : c.rng() < 0.5;
    const stage = simStageFor(model, c.now);
    if (preferRoute) {
      const sp = input.startPoint;
      // Ziel immer im Gebiet; vom eigenen Startpunkt aus, falls gewählt (kein Ausweichen auf ganz Bielefeld)
      const t0 = generateRouteTask(ds, { difficulty: 1, area, rng: c.rng, from: sp ? { node: sp.node } : undefined }) ?? (sp ? generateRouteTask(ds, { difficulty: 2, area, rng: c.rng, from: { node: sp.node } }) : null);
      const t = t0 && sp ? withOwnStart(t0, sp) : t0;
      if (t) steps.push({ kind: 'route', title: sp ? `Route ab ${sp.label}` : 'Route planen', reason: Number.isFinite(routeVal) ? 'Routenkenntnis ist derzeit schwächer als die Simulation.' : 'Verbindungen im Netz üben.', task: t });
    } else steps.push({ kind: 'sim', title: `Orientierungssimulation (Stufe ${stage})`, reason: Number.isFinite(simVal) ? `Stufe nach deinem bisherigen Simulationsergebnis gewählt.` : 'Position in der Stadt einordnen.', simStage: stage, area });
  }
  const goal = [
    `Ziel heute: ${input.minutes} Minuten ${area ? `in „${area.name}“` : 'in ganz Bielefeld'}.`,
    fd ? `Schwerpunkt ${fd.name} (${fd.count} schwache/fällige Straßen).` : '',
    notes.length ? `Angepasst wegen: ${notes.join(', ')}.` : 'Ausgewogener Mix aus allen Lernformen.',
  ]
    .filter(Boolean)
    .join(' ');
  return { goal, steps: dedupeSteps(steps) };
}

/** Fokus-Training aus der Übersicht: gezielte Straßen oder eine Auswahl (schwach/fällig/untrainiert) */
export function planFocus(
  input: PlanInput & { streets?: Street[]; set?: 'weak' | 'due' | 'untrained' | 'auto'; mode?: Mode; kind?: 'sim' | 'all' },
): Plan {
  const c: Ctx = { ...input, rng: input.rng ?? Math.random, now: input.now ?? Date.now(), factory: new TaskFactory(input.ds, input.rng ?? Math.random).setScope(input.area) };
  const { ds, model, area } = c;
  const mode = input.mode ?? 'gesamt';
  let streets = input.streets ?? [];
  let label = streets.length === 1 ? streets[0].name : `${streets.length} gewählte Straßen`;
  if (!streets.length) {
    const rows = ds.streets.filter((s) => !area || area.hasStreet(s)).map((s) => ({ s, k: model.streets.get(s.idx), est: streetEstimate(model.streets.get(s.idx), mode, c.now) }));
    let set = input.set ?? 'auto';
    if (set === 'auto') set = rows.some((r) => r.est.level === 'rot' || r.est.level === 'orange') ? 'weak' : rows.some((r) => (r.k?.due ?? 0) > 0) ? 'due' : 'untrained';
    const pick =
      set === 'weak'
        ? rows.filter((r) => r.est.level === 'rot' || r.est.level === 'orange').sort((a, b) => (a.est.value ?? 0) - (b.est.value ?? 0))
        : set === 'due'
          ? rows.filter((r) => (r.k?.due ?? 0) > 0)
          : rows.filter((r) => r.est.level === 'none').sort((a, b) => a.s.rank - b.s.rank || b.s.len - a.s.len);
    streets = (set === 'untrained' ? shuffle(pick.slice(0, 40), c.rng) : pick).slice(0, 10).map((r) => r.s);
    label = `${set === 'weak' ? 'Schwache' : set === 'due' ? 'Fällige' : 'Neue'} Straßen${area ? ` in „${area.name}“` : ''}`;
  }
  if (!streets.length) return { goal: 'Für diese Auswahl gibt es aktuell keine passenden Straßen.', steps: [] };
  const streetArea = buildAreaFilter(ds, { name: label, districts: [], polygons: [], streets: streets.map((s) => s.id) }, `focus:${streets.map((s) => s.idx).join(',')}`);
  const steps: PlanStep[] = [];
  if (input.kind === 'sim') {
    steps.push({ kind: 'sim', title: 'Simulation an schwachen Stellen', reason: `Startpunkte liegen auf: ${streets.slice(0, 4).map((s) => s.name).join(', ')}${streets.length > 4 ? ' …' : ''}.`, simStage: 1, area: streetArea });
    steps.push({ kind: 'sim', title: 'Simulation: Vorausschau', reason: 'Gleiche Straßen, diesmal mit Kreuzungsvorausschau.', simStage: 3, area: streetArea });
    return { goal: `Simulation gezielt dort, wo du schwach bist: ${label}.`, steps };
  }
  const want = (m: Mode) => mode === 'gesamt' || mode === m;
  if (want('erkennung')) steps.push({ kind: 'quiz', title: `Lage finden (${streets.length})`, reason: 'Erst die Lage jeder Straße sicher finden.', streets: shuffle(streets, c.rng) });
  if (want('kreuzung') || want('raum')) {
    const types: TaskType[] = mode === 'kreuzung' ? ['kreuzung-benennen', 'kreuzung-namen', 'umfeld', 'kreuzung-finden'] : [];
    const tasks: NetworkTask[] = [];
    for (const s of streets) {
      const errs = topErrors(model.streets.get(s.idx));
      const t = c.factory.taskForStreet(s, types.length ? shuffle(types, c.rng) : shuffle(remediationFor(errs).slice(0, 3), c.rng).concat(DEFAULT_REMEDIATION));
      if (t) tasks.push(t);
      if (streets.length <= 3) {
        const t2 = c.factory.taskForStreet(s, shuffle(SPATIAL_TYPES, c.rng));
        if (t2 && t2.key !== t?.key) tasks.push(t2);
      }
    }
    if (tasks.length) steps.push({ kind: 'net', title: `Zusammenhänge & Kreuzungen (${tasks.length})`, reason: 'Übungsform passend zu deinen bisherigen Fehlern bei diesen Straßen.', tasks });
  }
  if (want('route')) {
    const t = generateRouteTask(ds, { difficulty: 1, area: streetArea, rng: c.rng, range: [500, 2500] }) ?? generateRouteTask(ds, { difficulty: 1, area, rng: c.rng });
    if (t) steps.push({ kind: 'route', title: 'Route durch den Bereich', reason: 'Die Straßen als Verbindung nutzen.', task: t });
  }
  if (want('simulation') && mode === 'simulation') steps.push({ kind: 'sim', title: 'Simulation', reason: 'Start auf einer der gewählten Straßen.', simStage: 2, area: streetArea });
  return { goal: `Fokus-Training: ${label}.`, steps };
}

/** Simulationsstufe nach Lernstand: schwierige Stufen erst mit Grundlage */
export function simStageFor(model: KnowledgeModel, now = Date.now()): number {
  const ests = [...model.streets.values()].map((k) => streetEstimate(k, 'simulation', now)).filter((e) => e.value !== null);
  const trained = [...model.streets.values()].filter((k) => streetEstimate(k, 'gesamt', now).level !== 'none').length;
  if (!ests.length || trained < 20) return 1;
  const v = avg(ests.map((e) => e.value));
  if (v < 0.5) return 2;
  if (v < 0.65) return 3;
  return trained >= 150 ? 6 : 5;
}

function avg(xs: (number | null)[]) {
  const v = xs.filter((x): x is number => x !== null && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

function dedupeSteps(steps: PlanStep[]): PlanStep[] {
  const seenStreets = new Set<number>();
  const seenTasks = new Set<string>();
  return steps
    .map((s) => {
      if (s.streets) s = { ...s, streets: s.streets.filter((x) => !seenStreets.has(x.idx) && (seenStreets.add(x.idx), true)) };
      if (s.tasks) s = { ...s, tasks: s.tasks.filter((t) => !seenTasks.has(t.key) && (seenTasks.add(t.key), true)) };
      return s;
    })
    .filter((s) => (s.streets ? s.streets.length > 0 : true) && (s.tasks ? s.tasks.length > 0 : true));
}
