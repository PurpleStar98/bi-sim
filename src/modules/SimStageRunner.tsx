/**
 * Orientierungssimulation in Stufen:
 *  1 Straßenidentifikation · 2 Orientierung auf der Karte (Einzelaufgabe) · 3 Kreuzungsvorausschau · 4 Orientierung ohne Karte
 *  5 Mentale Routenplanung · 6 Streckenverfolgung · 7 Schwierige Streckenverfolgung
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { formatDistance, haversine, type LngLat } from '../geo/geo';
import { COMPASS8, compassName8, scoreCompass } from '../geo/heading';
import { namesMatch } from '../learning/names';
import { scoreFromDistance, shuffle } from '../learning/quiz';
import { persistAnswer } from '../learning/answerQueue';
import { logError } from '../storage/errorLog';
import { useSessionLog } from '../learning/session';
import { compareNames, comparisonText, type NameComparison } from '../learning/streetMatch';
import { applyTips, tipCost, tipsCompass, tipsDistrict, tipsEliminate, tipsMainRoad, tipsNameStreet, tipsPosition, type Tip } from '../learning/tips';
import { MapView, type MapHandle } from '../map/MapView';
import { drawNameComparison, drawTips } from '../map/overlays';
import { useOrientation } from '../map/useOrientation';
import { pathGeometry } from '../routing/graph';
import { useSettings } from '../settings/settings';
import type { StreetImage } from '../streetview/provider';
import { generateRouteTask, type RouteTask, type SimStart, withOwnStart } from '../tasks/routeTasks';
import { lookaheadItems, mainRoadQuestion, nearbyNames, uniqueQuestions } from '../tasks/simQuestions';
import { generateTrack, maneuverText, startText, endText, trackJunctions, fmtDist, type Track } from '../tasks/track';
import { NameInput } from '../components/NameInput';
import { OrientationBar } from '../components/ui';
import { onStreet } from '../data/grammar';
import { choiceLenClass, DelayedChoices, UndoBar, useDelayedCommit } from '../components/UndoBar';
import { makeTipsCtl, TipButton, TipList, useTips } from '../components/Tips';
import { SubtaskNav, toneOfScore, useSeries, type SubStatus } from '../components/SubtaskNav';
import { useAnswerKey, useStepRef, useStepState } from '../components/StepMemory';
import { DontKnow, type GiveUp } from '../components/DontKnow';
import { CompassAnswer } from '../components/CompassRose';
import { InfoPanel } from '../components/InfoPanel';
import { ImageCorrectionPanel } from '../components/ImageCorrection';
import { findSimStart, frHint, historyEntry, imageDetail } from './SimulationRunner';
import { appendSimHistory, loadSimHistory, type SimHistoryEntry } from '../learning/simHistory';
import { MentalRouteRunner } from './MentalRouteRunner';
import { simStartAt } from '../data/startPoints';

export type Help = 'auswahl' | 'eingabe' | 'frei';
export const STAGES = [
  { n: 1, title: 'Straßenidentifikation', text: 'Luftbild/Foto in Fahrtrichtung: Welche Straße ist das? Hilfestellung von Auswahl bis freie Eingabe.' },
  { n: 2, title: 'Orientierung auf der Karte', text: 'Eine Aufgabe pro Ort: Position, Himmelsrichtung, Stadtbezirk oder nächste Hauptstraße bestimmen – ohne Kompass. Danach direkt die nächste Aufgabe.' },
  { n: 3, title: 'Kreuzungsvorausschau', text: 'Du kennst Straße und FR: Welche Straße kommt als Nächstes, und auf welche Straße kommst du an der darauffolgenden Kreuzung?' },
  { n: 4, title: 'Orientierung ohne Karte', text: 'Eine Streckenbeschreibung mit Straßennamen – danach die eigene Position auf der Karte bestimmen.' },
  { n: 5, title: 'Mentale Routenplanung', text: 'Start und Ziel nur als Namen: Route im Kopf als Straßenfolge planen, dann auf der Karte prüfen.' },
  { n: 6, title: 'Streckenverfolgung', text: 'Fahranweisungen ohne Straßennamen über mehrere Kreuzungen; zwischendurch Straße und Richtung bestimmen.' },
  { n: 7, title: 'Schwierige Simulation', text: 'Längere Strecke, keine Eingabehilfen und Tipps, kein Verlauf – erst sinnvoll mit guter Grundlage.' },
];

interface Props {
  ds: Dataset;
  stage: number;
  area: AreaFilter | null;
  help?: Help;
  useStreetView?: boolean;
  embedded?: boolean;
  onDone: (avgScore: number | null, scores?: Record<string, number>) => void;
  /** „Nächste Aufgabe“ anbieten (Einzelaufgaben-Modus der Simulationsseite) */
  onNext?: (avgScore: number | null, scores?: Record<string, number>) => void;
  /** eigener Startpunkt (Stufen 4–7) */
  fixedStart?: { node: number; label: string; street?: string | null; point?: LngLat } | null;
}

export function SimStageRunner(p: Props) {
  if (p.stage <= 3) return <PositionStage {...p} />;
  if (p.stage === 4) return <TrackStage {...p} variant="described" />;
  if (p.stage === 5) return <MentalStage {...p} />;
  return <TrackStage {...p} variant={p.stage >= 7 ? 'hard' : 'follow'} />;
}

// ------------------------------------------------------------ Antwort-Bausteine

/** Straßenname: Auswahl oder Eingabe; „Weiß nicht“ unterscheidet „nie gehört“ und „komme nicht drauf“ */
function StreetAnswer({ help, options, names, value, onChange, onSubmit, onGiveUp, removed, deferred, label }: { help: Help; options: string[]; names: string[]; value: string; onChange: (v: string) => void; onSubmit: (given: string) => void; onGiveUp?: (g: GiveUp) => void; removed?: Set<number>; deferred?: boolean; label?: string }) {
  if (help === 'auswahl') {
    if (deferred)
      return (
        <div className={`choices ${choiceLenClass(options)}`} role="group" aria-label={label ?? 'Antwortmöglichkeiten'}>
          {options.map((o, i) => (
            <button key={o} type="button" className={`btn choice ${value === o ? 'selected' : ''} ${removed?.has(i) ? 'removed' : ''}`} disabled={removed?.has(i)} aria-pressed={value === o} onClick={() => onChange(o)}>
              {o}
            </button>
          ))}
        </div>
      );
    return <DelayedChoices options={options} label={label} disabled={removed} onPick={(o) => onSubmit(o)} />;
  }
  return (
    <form
      className="sheet name-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value);
      }}
    >
      <NameInput value={value} onChange={onChange} names={help === 'eingabe' ? names : []} placeholder="Straßenname" autoFocus testId="stage-input" />
      {!deferred && (
        <div className="row wrap">
          <button type="submit" className="btn primary grow" disabled={!value.trim()} data-testid="stage-submit">
            Antworten
          </button>
          {onGiveUp && <DontKnow onGiveUp={onGiveUp} />}
        </div>
      )}
    </form>
  );
}

function useNames(ds: Dataset) {
  return useMemo(() => [...new Set(ds.streets.map((s) => s.name))].sort((a, b) => a.localeCompare(b, 'de')), [ds]);
}

/** Stufe 2 (Einzelaufgabe): Aufgabenart mit dem bisher schwächsten Ergebnis wählen, nicht zweimal hintereinander dieselbe */
async function pickStage2Kind(avail: string[]): Promise<string> {
  const hist = (await loadSimHistory()).slice(-40);
  const mean = (k: string) => {
    const v = hist.map((h) => h.scores?.[k]).filter((x): x is number => typeof x === 'number');
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : -1; // noch nie geübt zuerst
  };
  const last = hist.length ? Object.keys(hist[hist.length - 1].scores ?? {}) : [];
  const cands = avail.filter((k) => !(last.length === 1 && last[0] === k)) || avail;
  const list = cands.length ? cands : avail;
  const ranked = shuffle(list).sort((a, b) => mean(a) - mean(b));
  return ranked[0];
}

/** Wie ungünstig ist ein Startort für die Vorausschau? 0 = neue Kreuzung; sonst je kürzer her, desto ungünstiger */
function lookaheadPenalty(ds: Dataset, area: AreaFilter | null, hist: SimHistoryEntry[]) {
  const done = hist.slice(-60).flatMap((h) => h.crossings ?? []);
  return (s: SimStart) => {
    const items = lookaheadItems(ds, s, area);
    if (!items.length) return 1000;
    for (let k = done.length - 1; k >= 0; k--) if (items.some((i) => haversine(done[k], ds.nodes[i.crossing.node]) < 40)) return k + 1;
    return 0;
  };
}

// ------------------------------------------------------------ Stufen 1–3: Standort

type QKind = 'street' | 'compass' | 'district' | 'choice' | 'tap';
interface Q {
  key: string;
  text: string;
  kind: QKind;
  correct?: string[];
  options?: string[];
  truthDeg?: number;
  help?: Help;
  error: string;
  /** gesuchte Straße (für Namensvergleich) */
  street?: Street;
  tips: Tip[];
}
interface QRes {
  score: number;
  raw: number;
  text: string;
  giveUp?: GiveUp;
  cmp?: NameComparison;
  cmpText?: string;
}
interface QEntry {
  value?: string | number | LngLat;
  tipsN?: number;
  res?: QRes;
}

function PositionStage({ ds, stage, area, help = 'auswahl', useStreetView = true, embedded, onDone, onNext }: Props) {
  const { settings } = useSettings();
  const names = useNames(ds);
  // fortsetzbar (Tagestraining): Startort, Foto, Fragenauswahl und Antworten bleiben nach einer Unterbrechung gleich
  const [mode] = useStepState('mode', settings.seriesFeedback);
  const [start, setStart] = useStepState<SimStart | null>('pos.start', null);
  const [image, setImage] = useStepState<StreetImage | null>('pos.image', null);
  const [note, setNote] = useStepState<string | null>('pos.note', null);
  const [kind2, setKind2] = useStepState<string | null>('pos.kind2', null);
  const answerKey = useAnswerKey();
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [imagery, setImagery] = useState(settings.imagery);
  const [recorded, setRecorded] = useStepState<{ avg: number; scores: Record<string, number> } | null>('pos.recorded', null);
  const [correcting, setCorrecting] = useState(false);
  const [corrNote, setCorrNote] = useState<string | null>(null);
  /** Positionsfrage: erst den Ort ansehen (Nahansicht), dann auf der Übersichtskarte tippen */
  const [peek, setPeek] = useStepState('pos.peek', true);
  const t0 = useRef(0);
  const session = useSessionLog('simulation');
  const tapCtl = useDelayedCommit();
  const orient = useOrientation(handle, start?.heading ?? null, { initial: 'heading' });

  useEffect(() => {
    let alive = true;
    // wiederaufgenommen: denselben Startort weiterverwenden
    if (start) {
      t0.current = performance.now();
      return;
    }
    // Vorausschau: Orte ohne auswertbare Kreuzung und kürzlich abgefragte Kreuzungen meiden
    const rate = stage === 3 ? (hist: SimHistoryEntry[]) => lookaheadPenalty(ds, area, hist) : undefined;
    findSimStart(ds, area, settings, useStreetView, rate).then(async (r) => {
      if (!alive) return;
      if (stage === 2 && r.start) {
        const avail = ['position', 'richtung', ...(ds.districtOf(r.start.point) ? ['bezirk'] : []), ...(mainRoadQuestion(ds, r.start, area) ? ['hauptstrasse'] : [])];
        const k = await pickStage2Kind(avail);
        if (!alive) return;
        setKind2(k);
      }
      setStart(r.start);
      setImage(r.image);
      setNote(r.note);
      t0.current = performance.now();
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, area]);

  const questions: Q[] = useMemo(() => {
    if (!start || (stage === 2 && !kind2)) return [];
    const s = start.street;
    const tipsOn = settings.tipsEnabled;
    // Ablenkoptionen nur aus dem Trainingsgebiet
    // gleicher Zufall je Startort: nach dem Fortsetzen dieselben Antwortoptionen
    const rng = seededRng(start.edge.id * 7919 + Math.round(start.point[0] * 1e5) + stage);
    const nearNames = nearbyNames(ds, start.point, [s.name], area, 3, rng);
    const qs: Q[] = [];
    const streetTips = (st: Street, options: string[], h: Help, exclude: string[] = [], showDistrict = true): Tip[] => {
      if (!tipsOn) return [];
      if (h === 'auswahl') {
        const ctx = tipsNameStreet(ds, st, { at: start.point, exclude, showDistrict, area }).filter((t) => t.kind !== 'name');
        return [...ctx, ...tipsEliminate(options.map((o) => ({ correct: o === st.name })), `${st.id}:${stage}`)];
      }
      return tipsNameStreet(ds, st, { at: start.point, exclude, showDistrict, area });
    };
    if (stage === 1) {
      const options = shuffle([s.name, ...nearNames], rng);
      qs.push({ key: 'strasse', text: 'Welche Straße ist das?', kind: 'street', correct: [s.name], options, help, error: 'nicht-erkannt', street: s, tips: streetTips(s, options, help) });
    } else if (stage === 2) {
      // Einzelaufgabe: genau eine Orientierungsfrage pro Ort
      if (kind2 === 'richtung') qs.push({ key: 'richtung', text: start.headingSource === 'bild' ? 'In welche Himmelsrichtung blickst du auf dem Foto (deine Fahrtrichtung)?' : 'In welche Himmelsrichtung fährst du (Pfeil)?', kind: 'compass', truthDeg: start.heading, error: 'richtung-falsch', tips: tipsOn ? tipsCompass(start.point, start.heading, `${start.edge.id}:${Math.round(start.heading)}`) : [] });
      if (kind2 === 'bezirk') {
        const truth = ds.districtOf(start.point)!;
        const options = ds.meta.districts;
        qs.push({ key: 'bezirk', text: 'In welchem Stadtbezirk bist du?', kind: 'district', correct: [truth], options, error: 'falsch-eingeordnet', tips: tipsOn ? [...tipsDistrict(ds, start.point, s, truth), ...tipsEliminate(options.map((o) => ({ correct: o === truth })), `bez:${start.edge.id}`, 0.1)] : [] });
      }
      if (kind2 === 'hauptstrasse') {
        const m = mainRoadQuestion(ds, start, area)!;
        qs.push({ key: 'hauptstrasse', text: 'Welche Hauptverkehrsstraße liegt dir am nächsten?', kind: 'choice', correct: [m.truth.name], options: m.options, error: 'falsch-eingeordnet', tips: tipsOn ? tipsMainRoad(ds, start.point, m.truth, m.options.map((o) => ({ correct: o === m.truth.name })), `hs:${start.edge.id}`) : [] });
      }
      if (kind2 === 'position') qs.push({ key: 'position', text: 'Wo in Bielefeld bist du? Tippe auf die Übersichtskarte.', kind: 'tap', error: 'position-falsch', tips: tipsOn ? tipsPosition(ds, start.point, `${start.edge.id}`, { street: s }) : [] });
    } else {
      // Vorausschau: je Kreuzung genau eine Frage, nur im Trainingsgebiet (sonst Ersatzfrage)
      const asked: string[] = [s.name];
      for (const it of lookaheadItems(ds, start, area)) {
        const target = ds.streets[it.street];
        const opts = shuffle([it.names[0], ...nearbyNames(ds, start.point, [...asked, ...it.names], area, 3, rng)], rng);
        const m = fmtDist(it.crossing.dist);
        const text =
          it.key === 'naechste'
            ? `Welche Straße kreuzt oder mündet als Nächstes (nach ca. ${m})?`
            : it.key === 'abbiegen'
              ? `Dort fährst du geradeaus weiter und biegst erst an der nächsten weiteren Straße (ca. ${m} von deinem Standort) ${it.side} ab. Auf welcher Straße bist du dann?`
              : `Dort fährst du geradeaus weiter: Welche weitere Straße kommt danach (ca. ${m} von deinem Standort)?`;
        qs.push({ key: it.key, text, kind: 'street', correct: it.names, options: opts, help, error: 'kreuzung-nicht-erkannt', street: target, tips: streetTips(target, opts, help, [...asked, ...it.names.filter((n) => n !== target.name)], false) });
        asked.push(...it.names);
      }
      if (!qs.length) {
        const options = shuffle([s.name, ...nearNames], rng);
        qs.push({ key: 'strasse', text: 'Welche Straße ist das?', kind: 'street', correct: [s.name], options, help, error: 'nicht-erkannt', street: s, tips: streetTips(s, options, help) });
      }
    }
    return uniqueQuestions(qs);
  }, [ds, area, start, stage, help, kind2, settings.tipsEnabled]);

  const series = useSeries<QEntry>(Math.max(1, questions.length), mode);
  const { idx, entries } = series;
  const q = questions[idx];
  const entry = entries[idx] ?? {};
  const locked = !!entry.res || series.evaluated || !!recorded;
  const tips = makeTipsCtl(q?.tips ?? [], entry.tipsN ?? 0, (n) => series.patch(idx, { tipsN: n }), locked);
  const removed = new Set(tips.used.flatMap((t) => t.removeOptions ?? []));
  const allRevealed = questions.length > 0 && questions.every((_, i) => entries[i]?.res);

  const peeking = q?.kind === 'tap' && peek && !entry.res;
  // Kartenansicht je Frage
  useEffect(() => {
    if (!handle || !start || !q) return;
    handle.clear();
    if (q.kind === 'tap' && !peeking) {
      handle.setArrow('me', null);
      handle.setBearing(0, 0);
      handle.fit(area?.bbox ?? ds.meta.bbox, { padding: 15, duration: 0, bearing: 0 });
      const v = entry.value as LngLat | undefined;
      if (entry.res && v) {
        handle.setPoints('tap', [
          { p: v, color: '#e8590c', radius: 7 },
          { p: start.point, color: '#2f9e44', radius: 9 },
        ]);
        handle.setLines('tap', [{ coords: [[v, start.point]], color: '#e8590c', width: 2, dash: [2, 2] }]);
        handle.fit([v, start.point], { padding: 50, maxZoom: 15, bearing: 0, sheet: true });
      } else if (v) handle.setPoints('tap', [{ p: v, color: '#1c7ed6', radius: 8 }]);
    } else {
      handle.setArrow('me', start.point, start.heading);
      if (entry.res && q.kind === 'compass') {
        // Auflösung mit Norden oben: der Pfeil zeigt die Blick-/Fahrtrichtung
        handle.map.jumpTo({ center: start.point, zoom: 16.5, bearing: 0 });
      } else handle.map.jumpTo({ center: start.point, zoom: 17.4, bearing: orient.mode === 'heading' ? start.heading : 0 });
      if (entry.res?.cmp) drawNameComparison(handle, ds, [entry.res.cmp], [start.point]);
      else if (entry.res && q.street) {
        handle.setLines('sol', [{ coords: ds.streetLines(q.street), color: '#2f9e44', width: 5, casing: true }]);
        handle.setLabels('sol', [{ p: ds.distanceToStreet(start.point, q.street).point, text: q.street.name, tone: 'ok' }]);
      }
      if (entry.res && q.kind === 'district') {
        const d = ds.districts.find((x) => x.name === q.correct![0]);
        if (d) {
          handle.setAreas('district', [{ polys: d.polys, color: '#2f9e44', opacity: 0.1 }]);
          handle.fit(d.bbox, { padding: 30, bearing: 0, sheet: true });
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, start, idx, entry.res ? 1 : 0, q?.key, peeking]);

  useEffect(() => {
    if (!handle || !q || entry.res) return;
    drawTips(handle, ds, tips.used, { fit: q.kind === 'tap' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, idx, tips.n]);

  /** Bewertung einer Frage aus der gespeicherten Antwort */
  const scoreQ = (qq: Q, e: QEntry, giveUp?: GiveUp): QRes => {
    const used = qq.tips.slice(0, e.tipsN ?? 0);
    const fin = (raw: number, text: string, extra: Partial<QRes> = {}): QRes => ({ raw, score: applyTips(raw, used), text, ...extra });
    if (!start) return fin(0, '');
    if (giveUp) return fin(0, `${giveUp === 'unbekannt' ? 'Unbekannt' : 'Nicht abrufbar'} – richtig: ${qq.correct!.join(' / ')}.`, { giveUp });
    if (qq.kind === 'street') {
      const given = String(e.value ?? '');
      const ok = qq.help === 'auswahl' ? qq.correct!.includes(given) : qq.correct!.some((c) => namesMatch(given, c));
      if (ok) return fin(1, `Richtig: ${qq.correct![0]}.`);
      const cmp = given && qq.street ? compareNames(ds, given, qq.street) : undefined;
      return fin(0, `${given ? `„${given}“ ist falsch. ` : ''}Richtig: ${qq.correct!.join(' / ')}.`, { cmp: cmp?.shown ? cmp : undefined, cmpText: cmp ? comparisonText(ds, cmp, formatDistance) : undefined });
    }
    if (qq.kind === 'compass') {
      const r = scoreCompass(Number(e.value ?? -1), qq.truthDeg!);
      const truthName = COMPASS8[r.truthSector];
      const src = start.headingSource === 'bild' ? 'Blickrichtung laut Bilddaten (berechnet)' : 'Fahrtrichtung entlang der Straße (Pfeil)';
      const border = r.alsoCorrect !== null ? ` Grenzfall zwischen ${truthName} und ${COMPASS8[r.alsoCorrect]} – beides zählt als richtig.` : '';
      const your = e.value !== undefined ? ` Deine Antwort: ${COMPASS8[Number(e.value)]}.` : '';
      return fin(r.score, `${r.score >= 1 ? 'Richtig. ' : ''}${src}: ${Math.round(qq.truthDeg!)}° = ${truthName}.${border}${r.score < 1 ? your : ''}`);
    }
    if (qq.kind === 'district' || qq.kind === 'choice') {
      const given = String(e.value ?? '');
      return fin(qq.correct!.includes(given) ? 1 : 0, `${qq.correct!.includes(given) ? 'Richtig' : `„${given}“ ist falsch. Richtig`}: ${qq.correct![0]}.`);
    }
    const v = e.value as LngLat | undefined;
    if (!v) return fin(0, 'Keine Position angegeben.');
    const d = haversine(v, start.point);
    return fin(scoreFromDistance(d, 150), `${formatDistance(d)} vom tatsächlichen Standort (${start.street.name}).`);
  };

  const evaluate = (i: number, e: QEntry, giveUp?: GiveUp) => {
    const qq = questions[i];
    if (!qq || entries[i]?.res) return;
    const res = scoreQ(qq, e, giveUp);
    session.log(res.score, performance.now() - t0.current);
    series.patch(i, { ...e, res });
  };

  const answer = (value: string | number | LngLat) => {
    const e = { ...entry, value };
    if (mode === 'sofort') evaluate(idx, e);
    else series.patch(idx, { value });
  };

  const evaluateAll = () => {
    for (let i = 0; i < questions.length; i++) if (!entries[i]?.res) evaluate(i, entries[i] ?? {});
    series.setEvaluated(true);
    series.go(0);
  };

  /** Lernereignis einmal speichern (alle Teilbewertungen, Antworten für spätere Korrekturen, Bildbezug, Tipps) */
  const finalize = async () => {
    if (recorded || !start) return recorded;
    const scores: Record<string, number> = {};
    const answers: Record<string, unknown> = {};
    const tipIds: string[] = [];
    let cost = 0;
    let raw = 0;
    let errorType: string | undefined;
    questions.forEach((qq, i) => {
      const r = entries[i]?.res ?? scoreQ(qq, entries[i] ?? {});
      scores[qq.key] = r.score;
      raw += r.raw;
      const used = qq.tips.slice(0, entries[i]?.tipsN ?? 0);
      cost += tipCost(used);
      tipIds.push(...used.map((t) => `${qq.key}:${t.id}`));
      if (r.score < 0.5 && !errorType) errorType = r.giveUp ?? qq.error;
      const v = entries[i]?.value;
      if (qq.key === 'strasse' && typeof v === 'string') answers.strasse = v;
      if (qq.key === 'bezirk' && typeof v === 'string') answers.bezirk = v;
      if (qq.key === 'position' && Array.isArray(v)) answers.position = v;
    });
    const n = Math.max(1, questions.length);
    const avg = Object.values(scores).reduce((a, b) => a + b, 0) / n;
    const result = { avg, scores };
    setRecorded(result);
    // im Hintergrund speichern (Wiederholung, Antwortschlüssel) – „Weiter“ wartet nicht darauf
    persistAnswer({
      id: `location:${start.street.id}`, kind: 'location', ref: start.street.id, label: `Standort ${start.street.name}`, district: start.street.d[0]?.n, module: 'simulation', score: avg, ms: performance.now() - t0.current, slowMs: 120000, errorType, dedupeKey: answerKey('end'),
      detail: { stage, help, ...scores, answers, ...imageDetail(start, image), ...(tipIds.length ? { tips: tipIds, tipCost: Math.round((cost / n) * 100) / 100, rawScore: Math.round((raw / n) * 1000) / 1000 } : {}), headingSource: start.headingSource },
      streets: [start.street.id],
    });
    appendSimHistory(historyEntry(start, image, scores, stage, stage === 3 ? lookaheadItems(ds, start, area).map((i) => ds.nodes[i.crossing.node]) : undefined)).catch((e) => logError('Simulationsverlauf speichern', e, { silent: true }));
    session.finish().catch((e) => logError('Trainingseinheit speichern', e, { silent: true }));
    return result;
  };

  const finished = useRef(false);
  const finishWith = async (next: boolean) => {
    // Doppeltes Antippen darf die Aufgabe nicht zweimal abschließen (sonst doppelt gezählt)
    if (finished.current) return;
    finished.current = true;
    const r = await finalize();
    if (!r) {
      finished.current = false;
      return;
    }
    if (next && onNext) onNext(r.avg, r.scores);
    else onDone(r.avg, r.scores);
  };

  if (!start) return <div className="loading">Suche einen Startpunkt …</div>;
  if (!q) return <div className="loading">Bereite die Aufgabe vor …</div>;
  const showFr = stage !== 2;
  const hasImage = !!image && (q.kind !== 'tap' || peeking || stage === 2);
  const status: SubStatus[] = questions.map((_, i) => (entries[i]?.res ? toneOfScore(entries[i]!.res!.score) : entries[i]?.value !== undefined ? 'answered' : 'open'));
  const reviewing = mode === 'sofort' && idx < series.frontier;
  const deferred = mode === 'ende' && !series.evaluated;
  const isLast = idx >= questions.length - 1;
  const res = entry.res;
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''} ${hasImage ? 'with-image' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title="Frage"
        summary={q.text}
        className="task-bar"
        head={
          <div className="task-meta">
            <span className="pill">
              Stufe {stage}
              {questions.length > 1 ? ` · ${idx + 1}/${questions.length}` : ''}
            </span>
            {showFr && (
              <span className="fr-hint" data-testid="fr-hint">
                {stage === 3 ? `${start.street.name} · ` : ''}
                {frHint(start.point, start.heading)}
              </span>
            )}
            <span className="grow" />
            {!locked && <TipButton ctl={tips} />}
          </div>
        }
        footer={
          deferred && !tapCtl.isPending && (
            <div className="row series-row" data-testid="series-bar">
              {!isLast ? (
                <button type="button" className="btn primary grow" onClick={series.advance} data-testid="series-next">
                  {entry.value !== undefined ? 'Weiter' : 'Überspringen'} ›
                </button>
              ) : (
                <button type="button" className="btn primary grow" onClick={evaluateAll} data-testid="series-evaluate">
                  Auswerten
                </button>
              )}
            </div>
          )
        }
      >
        <SubtaskNav count={questions.length} current={idx} frontier={series.frontier} status={status} onGo={series.go} label="Frage" />
        <div className="task-q" data-testid="stage-question">
          {q.text}
        </div>
        {note && idx === 0 && !res && <div className="task-hint">{note}</div>}
        <TipList ctl={tips} />
      </InfoPanel>
      {hasImage && (
        <figure className="street-image">
          <img src={image!.url} alt="Straßenansicht" onError={() => setImage(null)} />
          <figcaption>
            {image!.attribution} ·{' '}
            <a href={image!.link} target="_blank" rel="noopener">
              Quelle
            </a>
          </figcaption>
        </figure>
      )}
      <MapView
        key={stage === 2 ? 'nocompass' : 'compass'}
        ds={ds}
        onReady={setHandle}
        compass={stage !== 2 || !!res}
        imagery={imagery && (q.kind !== 'tap' || peeking)}
        allowRotate={orient.allowRotate}
        className="trainer-map"
        showDistricts={q.kind === 'tap' && !peeking}
        onClick={(pt) => {
          if (q.kind !== 'tap' || locked || peeking) return;
          handle?.setPoints('tap', [{ p: pt, color: '#fd7e14', radius: 9 }]);
          tapCtl.schedule('Position markiert', () => answer(pt), () => handle?.clear('tap'));
        }}
      >
        {/* Stufe 2 fragt nach der Himmelsrichtung: keine Ausrichtungshilfe */}
        {(q.kind !== 'tap' || peeking) && <OrientationBar headingLabel="Fahrtrichtung" onHeading={stage === 2 ? undefined : orient.alignHeading} imagery={imagery} onImagery={setImagery} />}
      </MapView>
      {!locked && q.kind === 'tap' && <UndoBar ctl={tapCtl} />}
      {!locked && q.kind === 'tap' && !tapCtl.isPending && (
        <div className="action-bar peek-bar">
          {peeking ? (
            <button type="button" className="btn primary grow" onClick={() => setPeek(false)} data-testid="peek-done">
              Ort gesehen – zur Übersichtskarte
            </button>
          ) : (
            <>
              <span className="muted small grow">Tippe auf der Übersichtskarte, wo du bist.</span>
              <button type="button" className="btn" onClick={() => setPeek(true)} data-testid="peek-again">
                Ort nochmal ansehen
              </button>
            </>
          )}
        </div>
      )}
      {!locked && q.kind === 'street' && (
        <StreetAnswer help={q.help ?? 'auswahl'} options={q.options!} names={names} value={String(entry.value ?? '')} deferred={deferred} removed={removed} onChange={(v) => series.patch(idx, { value: v })} onSubmit={(g) => answer(g)} onGiveUp={(g) => evaluate(idx, entry, g)} />
      )}
      {!locked && q.kind === 'compass' && <CompassAnswer deferred={deferred} removed={removed} selected={typeof entry.value === 'number' ? entry.value : undefined} onAnswer={(sec) => answer(sec)} />}
      {!locked && (q.kind === 'district' || q.kind === 'choice') &&
        (deferred ? (
          <div className={`choices ${choiceLenClass(q.options!)}`} role="group" aria-label="Antwortmöglichkeiten">
            {q.options!.map((o, i) => (
              <button key={o} type="button" className={`btn choice ${entry.value === o ? 'selected' : ''} ${removed.has(i) ? 'removed' : ''}`} disabled={removed.has(i)} aria-pressed={entry.value === o} onClick={() => answer(o)}>
                {o}
              </button>
            ))}
          </div>
        ) : (
          <DelayedChoices options={q.options!} disabled={removed} onPick={(o) => answer(o)} />
        ))}
      {res && (
        <InfoPanel
          id="loesung"
          title="Lösung"
          summary={res.text}
          className={`sheet tone-${res.score >= 0.75 ? 'ok' : res.score >= 0.4 ? 'warn' : 'bad'}`}
          testId="stage-feedback"
          head={<p className="ip-lead">{res.text}</p>}
          footer={
            reviewing ? (
              <button type="button" className="btn primary block" onClick={() => series.go(series.frontier)} data-testid="stage-current">
                Zur aktuellen Frage ({series.frontier + 1})
              </button>
            ) : !isLast ? (
              <button type="button" className="btn primary block" onClick={series.advance} autoFocus data-testid="stage-next">
                Weiter
              </button>
            ) : (
              <div className="row wrap">
                {onNext && (
                  <button type="button" className="btn primary grow" onClick={() => finishWith(true)} autoFocus data-testid="stage-next-task">
                    Nächste Aufgabe
                  </button>
                )}
                <button type="button" className={`btn ${onNext ? '' : 'primary block'}`} onClick={() => finishWith(false)} data-testid="stage-next">
                  {onNext ? 'Beenden' : 'Abschließen'}
                </button>
              </div>
            )
          }
        >
          {res.cmpText && (
            <p className="note small" data-testid="name-compare">
              {res.cmpText}
            </p>
          )}
          {res.score < res.raw && (
            <p className="muted small">
              Mit Tipp: {Math.round(res.raw * 100)} % → {Math.round(res.score * 100)} %
            </p>
          )}
          {allRevealed && <p className="muted small">Standort: {start.street.name} ({start.street.d[0]?.n ?? '–'}), {frHint(start.point, start.heading)}.</p>}
          {corrNote && <p className="notice small">{corrNote}</p>}
          {image && allRevealed && (
            <button
              type="button"
              className="link-btn small"
              onClick={async () => {
                await finalize();
                setCorrecting(true);
              }}
              data-testid="correct-image"
            >
              Foto falsch zugeordnet? Korrigieren
            </button>
          )}
        </InfoPanel>
      )}
      {correcting && image && (
        <ImageCorrectionPanel
          ds={ds}
          image={{ provider: image.provider, id: image.id, url: image.url, link: image.link, point: image.point, heading: image.heading, streetId: start.street.id }}
          onClose={() => setCorrecting(false)}
          onSaved={(c) => setCorrNote(c ? 'Bildkorrektur gespeichert – diese Aufgabe wurde neu bewertet.' : 'Korrektur entfernt.')}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------ Stufe 5: mentale Route

function MentalStage({ ds, area, embedded, onDone, fixedStart }: Props) {
  const [task, setTask] = useStepState<RouteTask | null | undefined>('mental.task', undefined);
  useEffect(() => {
    if (task) return; // wiederaufgenommen: dieselbe Aufgabe
    const from = fixedStart ? { node: fixedStart.node } : undefined;
    // nur im Trainingsgebiet (kein Ausweichen auf ganz Bielefeld); vom Startpunkt aus ggf. größere Entfernung
    const t = generateRouteTask(ds, { difficulty: 1, area, intersectionsOnly: true, from }) ?? generateRouteTask(ds, { difficulty: 2, area, intersectionsOnly: true, from, range: [300, 20000] });
    setTask(t && fixedStart ? withOwnStart(t, fixedStart) : t);
  }, [ds, area, fixedStart]);
  if (task === undefined) return <div className="loading">Suche Start und Ziel …</div>;
  if (!task) return <p className="muted">Keine passende Aufgabe gefunden.</p>;
  return <MentalRouteRunner ds={ds} task={task} embedded={embedded} startStreet={fixedStart && task.start.node === fixedStart.node ? fixedStart.street : null} onDone={(s) => onDone(s)} />;
}

// ------------------------------------------------------------ Stufen 4, 6, 7: Strecke

type Event = { type: 'drive'; text: string; m?: number } | { type: 'ask-street'; correct: string; at: number } | { type: 'ask-dir'; deg: number; at: number } | { type: 'locate' };

/**
 * Streckenverfolgung. Zwischenfragen werden sofort aufgelöst (sie dienen der Orientierung während der Fahrt) –
 * deshalb ist dort kein nachträgliches Ändern vorgesehen; der Verlauf links zeigt die bisherigen Anweisungen
 * (in Stufe 7 bewusst nicht). Falsch eingegebene Straßen werden am Ende gemeinsam auf der Karte gezeigt
 * (vorher würde die Karte die eigene Position verraten).
 */
function TrackStage({ ds, area, stage, embedded, onDone, variant, fixedStart }: Props & { variant: 'described' | 'follow' | 'hard' }) {
  const names = useNames(ds);
  const { settings } = useSettings();
  // fortsetzbar (Tagestraining): Strecke, Fortschritt, Teilbewertungen und Eingaben bleiben erhalten
  const [track, setTrack] = useStepState<Track | null | undefined>('track.track', undefined);
  const [ei, setEi] = useStepState('track.ei', 0);
  const [fb, setFb] = useStepState<{ ok: boolean; text: string } | null>('track.fb', null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [revealed, setRevealed] = useStepState('track.revealed', false);
  const [input, setInput] = useStepState('track.input', '');
  const [wrong, setWrong] = useStepState<{ given: string; street: Street }[]>('track.wrong', []);
  const scores = useStepRef<Record<string, number>>('track.scores', {});
  const tipLog = useStepRef<{ ids: string[]; cost: number; raw: number; n: number }>('track.tipLog', { ids: [], cost: 0, raw: 0, n: 0 });
  const errors = useStepRef<string[]>('track.errors', []);
  const answerKey = useAnswerKey();
  const t0 = useRef(0);
  const session = useSessionLog('simulation');
  const tapCtl = useDelayedCommit();
  const withNames = variant === 'described';
  const nMan = variant === 'described' ? 3 : variant === 'follow' ? 5 : 8;

  useEffect(() => {
    if (track) {
      t0.current = performance.now();
      return; // wiederaufgenommen: dieselbe Strecke
    }
    loadSimHistory().then((h) => {
      const fs = fixedStart ? () => simStartAt(ds, fixedStart.node) : undefined;
      // Strecke immer im Trainingsgebiet (auch ab eigenem Startpunkt); kein Ausweichen auf ganz Bielefeld
      const t = generateTrack(ds, { area, maneuvers: nMan, avoid: h.slice(-40).map((x) => x.point), fixedStart: fs }) ?? generateTrack(ds, { area, maneuvers: Math.max(2, nMan - 2), fixedStart: fs });
      setTrack(t && fixedStart ? { ...t, startLabel: fixedStart.label } : t);
      t0.current = performance.now();
    });
  }, [ds, area, nMan, fixedStart]);

  const events: Event[] = useMemo(() => {
    if (!track) return [];
    const ev: Event[] = [{ type: 'drive', text: startText(track, withNames || variant === 'follow') }];
    const jn = trackJunctions(ds, track);
    const checkpoints = variant === 'described' ? [] : variant === 'follow' ? [1, 3] : [1, 3, 5, 7];
    const dirAt = variant === 'described' ? -1 : variant === 'follow' ? 3 : 5;
    track.maneuvers.forEach((m, i) => {
      ev.push({ type: 'drive', text: maneuverText(m, withNames, jn?.maneuvers[i]), m: i });
      if (checkpoints.includes(i)) ev.push({ type: 'ask-street', correct: m.toStreet, at: i });
      if (i === dirAt) ev.push({ type: 'ask-dir', deg: m.headingAfter, at: i });
    });
    ev.push({ type: 'drive', text: endText(track, jn) });
    ev.push({ type: 'locate' });
    return ev;
  }, [track, withNames, variant, ds]);

  const ev = events[ei];
  const log = events.slice(0, ei).filter((e): e is Extract<Event, { type: 'drive' }> => e.type === 'drive').map((e) => e.text);

  // Tipps für Zwischenfragen (in Stufe 7 keine Hilfen)
  const evStreet = useMemo(() => {
    if (!track || ev?.type !== 'ask-street') return null;
    const node = track.maneuvers[ev.at].node;
    return track.streetsVisited.map((i) => ds.streets[i]).filter((s) => s.name === ev.correct).sort((a, b) => ds.distanceToStreet(ds.nodes[node], a).dist - ds.distanceToStreet(ds.nodes[node], b).dist)[0] ?? null;
  }, [track, ev, ds]);
  const tipList: Tip[] = useMemo(() => {
    if (!track || !settings.tipsEnabled || variant === 'hard' || !ev) return [];
    if (ev.type === 'ask-street' && evStreet) return tipsNameStreet(ds, evStreet, { at: ds.nodes[track.maneuvers[ev.at].node], prevStreet: variant === 'follow' ? track.maneuvers[ev.at].fromStreet : undefined });
    if (ev.type === 'ask-dir') return tipsCompass(ds.nodes[track.maneuvers[ev.at].node], ev.deg, `track:${track.start.edge.id}:${ev.at}`);
    return [];
  }, [track, ev, evStreet, ds, settings.tipsEnabled, variant]);
  const tips = useTips(tipList, ei, !!fb);
  const removed = new Set(tips.used.flatMap((t) => t.removeOptions ?? []));

  useEffect(() => {
    if (!handle || !track || ev?.type !== 'locate') return;
    handle.clear();
    handle.fit(variant === 'hard' ? ds.meta.bbox : (area?.bbox ?? [Math.min(track.start.point[0], track.endPoint[0]) - 0.03, Math.min(track.start.point[1], track.endPoint[1]) - 0.02, Math.max(track.start.point[0], track.endPoint[0]) + 0.03, Math.max(track.start.point[1], track.endPoint[1]) + 0.02]), { padding: 10, duration: 0, bearing: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, track, ev?.type]);

  const answer = (key: string, raw: number, text: string, error: string, errOverride?: string) => {
    const score = tips.apply(raw);
    scores.current[key] = score;
    if (tips.used.length) {
      tipLog.current.ids.push(...tips.used.map((t) => `${key}:${t.id}`));
      tipLog.current.cost += tips.cost;
    }
    tipLog.current.raw += raw;
    tipLog.current.n++;
    if (score < 0.5) errors.current.push(errOverride ?? error);
    session.log(score, performance.now() - t0.current);
    setFb({ ok: score >= 0.75, text: tips.used.length && score < raw ? `${text} (mit Tipp: ${Math.round(score * 100)} %)` : text });
  };

  const finish = async () => {
    if (!track) return;
    const vals = Object.values(scores.current);
    const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    const ids = track.streetsVisited.map((i) => ds.streets[i].id);
    const tl = tipLog.current;
    persistAnswer({ id: `location:${track.start.street.id}`, kind: 'location', ref: track.start.street.id, label: `Strecke ab ${track.start.street.name}`, district: track.start.street.d[0]?.n, module: 'simulation', score: avg, ms: performance.now() - t0.current, slowMs: 400000, errorType: errors.current[0], dedupeKey: answerKey('end'), detail: { stage, ...scores.current, ...(tl.ids.length ? { tips: tl.ids, tipCost: Math.round((tl.cost / Math.max(1, tl.n)) * 100) / 100, rawScore: Math.round((tl.raw / Math.max(1, tl.n)) * 1000) / 1000 } : {}) }, streets: ids });
    appendSimHistory({ ts: Date.now(), point: track.start.point, street: track.start.street.name, scores: { ...scores.current }, stage }).catch((e) => logError('Simulationsverlauf speichern', e, { silent: true }));
    session.finish().catch((e) => logError('Trainingseinheit speichern', e, { silent: true }));
    onDone(avg, scores.current);
  };

  if (track === undefined) return <div className="loading">Erzeuge eine Strecke …</div>;
  if (!track) return <p className="muted">Im gewählten Gebiet ließ sich keine passende Strecke erzeugen.</p>;

  const advance = () => {
    setFb(null);
    setInput('');
    setEi(ei + 1);
  };
  const streetAnswer = (given: string, giveUp?: GiveUp) => {
    if (ev?.type !== 'ask-street') return;
    const ok = !giveUp && namesMatch(given, ev.correct);
    if (!ok && given.trim() && evStreet) setWrong((w) => [...w, { given, street: evStreet }]);
    answer(`strasse${ev.at}`, ok ? 1 : 0, ok ? `Richtig, du bist ${onStreet(ev.correct)}.` : `${giveUp ? (giveUp === 'unbekannt' ? 'Unbekannt. ' : 'Nicht abrufbar. ') : given ? `„${given}“ stimmt nicht. ` : ''}Du bist ${onStreet(ev.correct)}.`, 'zusammenhang', giveUp);
  };
  const cmps = wrong.map((w) => compareNames(ds, w.given, w.street));

  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title={`Stufe ${stage}`}
        summary={ev?.type === 'locate' ? (revealed ? 'Deine Strecke' : 'Wo bist du jetzt? Tippe auf die Karte.') : STAGES[stage - 1]?.title}
        className="task-bar"
        head={
          <div className="task-meta">
            <span className="pill">Stufe {stage}</span>
            <span className="muted small">{STAGES[stage - 1]?.title}</span>
            <span className="grow" />
            {(ev?.type === 'ask-street' || ev?.type === 'ask-dir') && !fb && <TipButton ctl={tips} />}
          </div>
        }
      >
        {ev?.type === 'locate' && (
          <div className="task-q" data-testid="stage-question">
            {revealed ? 'Deine Strecke' : 'Wo bist du jetzt? Tippe auf die Karte.'}
          </div>
        )}
        {(ev?.type === 'ask-street' || ev?.type === 'ask-dir') && <TipList ctl={tips} />}
      </InfoPanel>
      {ev?.type !== 'locate' && (
        <div className="text-stage">
          {variant !== 'hard' && log.length > 0 && (
            <InfoPanel id="strecke" title="Bisherige Strecke" summary={log[log.length - 1]} className="drive-log-panel" testId="drive-log">
              <ol className="drive-log">
                {log.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ol>
            </InfoPanel>
          )}
          {ev?.type === 'drive' && (
            <>
              <div className="drive-card" data-testid="drive-card">
                {ev.text}
              </div>
              <button type="button" className="btn primary big" onClick={advance} data-testid="drive-next">
                Weiter
              </button>
            </>
          )}
          {ev?.type === 'ask-street' && !fb && (
            <>
              <div className="drive-card">Auf welcher Straße fährst du jetzt?</div>
              <StreetAnswer help={variant === 'hard' ? 'frei' : 'eingabe'} options={[]} names={names} value={input} onChange={setInput} onSubmit={(g) => streetAnswer(g)} onGiveUp={(g) => streetAnswer('', g)} />
            </>
          )}
          {ev?.type === 'ask-dir' && !fb && (
            <>
              <div className="drive-card">In welche Himmelsrichtung fährst du gerade?</div>
              <CompassAnswer removed={removed} onAnswer={(sec) => {
                const r = scoreCompass(sec, ev.deg);
                answer('richtung', r.score, `Du fährst Richtung ${compassName8(ev.deg)} (${Math.round(ev.deg)}°, direkt nach dem Abbiegen).${r.alsoCorrect !== null ? ` Grenzfall – auch ${COMPASS8[r.alsoCorrect]} zählt.` : ''}`, 'richtung-falsch');
              }} />
            </>
          )}
          {fb && (
            <InfoPanel
              id="loesung"
              title="Lösung"
              summary={fb.text}
              className={`sheet static tone-${fb.ok ? 'ok' : 'bad'}`}
              testId="stage-feedback"
              head={<p className="ip-lead">{fb.text}</p>}
              footer={
                <button type="button" className="btn primary block" onClick={advance} autoFocus data-testid="stage-next">
                  Weiterfahren
                </button>
              }
            />
          )}
        </div>
      )}
      {ev?.type === 'locate' && (
        <>
          <MapView
            ds={ds}
            onReady={setHandle}
            className="trainer-map"
            showDistricts
            onClick={(pt) => {
              if (revealed) return;
              handle?.setPoints('end', [{ p: pt, color: '#fd7e14', radius: 9 }]);
              tapCtl.schedule('Position markiert', () => {
                const d = haversine(pt, track.endPoint);
                const geom: LngLat[] = [track.start.point, ...pathGeometry(ds, track.steps)];
                handle?.setLines('track', [{ coords: [geom], color: '#e8590c', width: 5, casing: true }]);
                handle?.setPoints('end', [
                  { p: track.start.point, color: '#2f9e44', radius: 8 },
                  { p: track.endPoint, color: '#e03131', radius: 9 },
                  { p: pt, color: '#fd7e14', radius: 7 },
                ]);
                handle?.setLabels('streets', track.streetsVisited.slice(0, 10).map((i) => ({ p: ds.streets[i].c, text: ds.streets[i].name, tone: 'info' as const })));
                // falsch genannte Straßen der Zwischenfragen (eindeutig zugeordnet) rot gestrichelt dazu
                const shown = cmps.filter((c) => c.shown);
                if (shown.length) {
                  handle?.setLines('cmp-given', [{ coords: shown.flatMap((c) => ds.streetLines(c.shown!)), color: '#e03131', width: 4, dash: [2, 1.2], casing: true }]);
                  handle?.setLabels('cmp', shown.map((c) => ({ p: c.shown!.c, text: `deine Antwort: ${c.shown!.name}`, tone: 'bad' as const })));
                }
                handle?.fit([...geom, pt, ...shown.flatMap((c) => ds.streetLines(c.shown!).flat())], { padding: 40, maxZoom: 16, sheet: true });
                setRevealed(true);
                scores.current.position = scoreFromDistance(d, 120);
                if (scores.current.position < 0.5) errors.current.push('position-falsch');
                session.log(scores.current.position, performance.now() - t0.current);
                setFb({ ok: scores.current.position >= 0.75, text: `Dein Tipp liegt ${formatDistance(d)} vom Endpunkt entfernt (${track.endStreet}).` });
              }, () => handle?.clear('end'));
            }}
          />
          {!revealed && <UndoBar ctl={tapCtl} />}
          {fb && (
            <InfoPanel
              id="loesung"
              title="Lösung"
              summary={fb.text}
              className={`sheet tone-${fb.ok ? 'ok' : 'bad'}`}
              testId="stage-feedback"
              head={<p className="ip-lead">{fb.text}</p>}
              footer={
                <button type="button" className="btn primary block" onClick={finish} data-testid="stage-next">
                  Abschließen
                </button>
              }
            >
              <p className="muted small">
                Strecke: {track.startLabel} → {[...new Set(track.maneuvers.map((m) => m.toStreet))].join(' → ')}
              </p>
              {cmps.length > 0 && (
                <ul className="feedback-list small" data-testid="name-compare">
                  {cmps.map((c, i) => (
                    <li key={i} className="note">
                      {comparisonText(ds, c, formatDistance)}
                    </li>
                  ))}
                </ul>
              )}
            </InfoPanel>
          )}
        </>
      )}
    </div>
  );
}

/** Deterministischer Zufall (gleiche Antwortoptionen nach dem Fortsetzen) */
function seededRng(seed: number) {
  let x = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => {
    x = (x * 16807) % 2147483647;
    return (x - 1) / 2147483646;
  };
}
