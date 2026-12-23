import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import { FLAG_CAR, FLAG_MAIN } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { angleDiff, bearing, compassName, formatDistance, haversine, type LngLat } from '../geo/geo';
import { angleDelta, normDeg } from '../geo/heading';
import { canTraverse } from '../routing/graph';
import { scoreFromDistance, shuffle } from '../learning/quiz';
import { persistAnswer } from '../learning/answerQueue';
import { logError } from '../storage/errorLog';
import { InfoPanel } from '../components/InfoPanel';
import { useAnswerKey, useStepRef, useStepState } from '../components/StepMemory';
import { useSessionLog } from '../learning/session';
import { MapView, type MapHandle } from '../map/MapView';
import { useOrientation } from '../map/useOrientation';
import { kvGet } from '../storage/db';
import { appendSimHistory, loadSimHistory, type SimHistoryEntry } from '../learning/simHistory';
import { crossingInArea, nearbyNames } from '../tasks/simQuestions';
import { createProvider, MapillaryProvider, PanoramaxProvider, rankImages, type StreetImage } from '../streetview/provider';
import { correctionMap, imageKey, type ImageCorrection } from '../learning/corrections';
import { useSettings } from '../settings/settings';
import { generateRouteTask, headingOnEdge, pickSimStart, type RouteTask, type SimStart } from '../tasks/routeTasks';
import { OrientationBar } from '../components/ui';
import { choiceLenClass, DelayedChoices, UndoBar, useDelayedCommit } from '../components/UndoBar';
import { makeTipsCtl, TipButton, TipList } from '../components/Tips';
import { SubtaskNav, toneOfScore, useSeries, type SubStatus } from '../components/SubtaskNav';
import { ImageCorrectionPanel } from '../components/ImageCorrection';
import { applyTips, tipsEliminate, tipsNameStreet, tipsPosition, type Tip } from '../learning/tips';
import { compareNames, comparisonText, type NameComparison } from '../learning/streetMatch';
import { drawNameComparison, drawTips } from '../map/overlays';
import { RouteRunner } from './RouteRunner';
import type { RouteFeedback } from '../routing/evaluate';
import { onStreet } from '../data/grammar';

type Phase = 'loading' | 'where' | 'questions' | 'route' | 'summary';
/** Verlaufseintrag inkl. Bildangaben */
export function historyEntry(start: SimStart, image: StreetImage | null, scores: Record<string, number>, stage?: number, crossings?: LngLat[]): SimHistoryEntry {
  return {
    ts: Date.now(), point: start.point, street: start.street.name, scores: { ...scores }, stage,
    ...(crossings?.length ? { crossings } : {}),
    ...(image ? { image: image.id, provider: image.provider, imagePoint: image.point, heading: image.heading, streetId: start.street.id, url: image.url, link: image.link } : {}),
  };
}

/** Bildbezug für das Lernereignis (macht spätere Korrekturen eindeutig zuordenbar) */
export function imageDetail(start: SimStart, image: StreetImage | null) {
  return image ? { image: { key: imageKey(image.provider, image.id), point: image.point, heading: image.heading, streetId: start.street.id } } : {};
}

interface Props {
  ds: Dataset;
  area?: AreaFilter | null;
  withRoute: boolean;
  useStreetView: boolean;
  onDone: (scores: Record<string, number>) => void;
  embedded?: boolean;
}

/** Bezugspunkt "Innenstadt" für den FR-Hinweis (Jahnplatz) */
const CITY_CENTER: LngLat = [8.5333, 52.0222];

/** Kurzer Hinweis zur Fahrtrichtung (FR): Himmelsrichtung und stadteinwärts/-auswärts */
export function frHint(point: LngLat, heading: number): string {
  const d = haversine(point, CITY_CENTER);
  const diff = angleDiff(heading, bearing(point, CITY_CENTER));
  const rel = d < 700 ? 'Innenstadt' : diff <= 50 ? 'stadteinwärts' : diff >= 130 ? 'stadtauswärts' : 'quer zur Innenstadt';
  return `FR ${compassName(heading)} · ${rel}`;
}

/** Höchste zulässige Abweichung der Kamera-Blickrichtung von der Straßenachse (Grad) */
export const IMAGE_ROAD_MAX_DEV = 40;

/**
 * Startpunkt aus einem Straßenfoto ableiten.
 * - Nur Fotos mit verlässlicher Blickrichtung (berechnet, kein Panorama) – sonst passen FR und Himmelsrichtung nicht zum Bild.
 * - Die Kamera muss annähernd entlang der Straße blicken (≤ 40° Abweichung von einer Fahrtrichtung).
 * - Die so bestimmte Fahrtrichtung muss erlaubt sein (sonst ist es z. B. die Gegenfahrbahn einer getrennten Fahrbahn).
 * - Die Blickrichtung des Fotos selbst ist die Referenz für alle Richtungsangaben (FR, Kompassfrage, Pfeil).
 * - opts.streetIdx: manuell korrigierte Straßenzuordnung (nur diese Straße kommt in Frage).
 */
export function startFromImage(ds: Dataset, img: StreetImage, area: AreaFilter | null | undefined, opts: { streetIdx?: number } = {}): SimStart | null {
  if (!img.headingReliable || img.heading === null || !Number.isFinite(img.heading)) return null;
  const heading = normDeg(img.heading);
  const fixed = opts.streetIdx;
  const near = ds.edgesNear(img.point, fixed !== undefined ? 80 : 30, (e) => e.street >= 0 && (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service' && (fixed === undefined || e.street === fixed) && (!area || area.hasEdge(e)));
  for (const n of near) {
    const e = n.edge;
    const hFwd = headingOnEdge(e, n.along, true);
    const d = angleDelta(heading, hFwd);
    const dev = Math.min(d, 180 - d);
    if (dev > IMAGE_ROAD_MAX_DEV) continue; // Blick quer zur Straße – passt nicht
    const forward = d <= 90;
    if (!canTraverse(e, forward, 'car-time')) continue;
    return { edge: e, point: n.point, heading, forward, street: ds.streets[e.street], aheadNode: forward ? e.to : e.from, headingSource: 'bild', imageDeviation: Math.round(dev) };
  }
  return null;
}

/** Startpunkt für eine Simulation suchen – bevorzugt mit Straßenfoto, abwechslungsreich (meidet letzte Startorte). */
export async function findSimStart(
  ds: Dataset,
  area: AreaFilter | null | undefined,
  settingsIn: { mapillaryToken?: string; photoSource?: 'auto' | 'mapillary' | 'panoramax' | 'none' },
  useStreetView: boolean,
  /** zusätzliche Bewertung eines Startorts aus dem Verlauf: 0 = gut, je größer, desto ungünstiger (z. B. Vorausschau) */
  rate?: (hist: SimHistoryEntry[]) => (s: SimStart) => number,
): Promise<{ start: SimStart | null; image: StreetImage | null; note: string | null }> {
  // aktuelle Einstellungen direkt lesen (Token könnte gerade erst eingetragen worden sein)
  const settings = { ...settingsIn, ...(await kvGet<Partial<typeof settingsIn>>('settings', {})) };
  const hist = await loadSimHistory();
  const avoid = hist.slice(-60).map((h) => h.point);
  const penalty = rate?.(hist);
  const usedImages = new Set(hist.map((h) => h.image).filter(Boolean));
  const provider = useStreetView ? createProvider(settings) : null;
  const corrections = await correctionMap().catch(() => new Map<string, ImageCorrection>());
  /** Korrekturen anwenden: unbrauchbare Bilder/falsche Blickrichtung überspringen, Ort/Straße übernehmen */
  const fromImage = (i: StreetImage): SimStart | null => {
    const c = corrections.get(imageKey(i.provider, i.id));
    if (!c) return startFromImage(ds, i, area);
    if (c.corrected.unusable || c.corrected.headingWrong) return null;
    const st = c.corrected.streetId ? ds.streets.find((x) => x.id === c.corrected.streetId) : undefined;
    const img = c.corrected.point ? { ...i, point: c.corrected.point } : i;
    return startFromImage(ds, img, area, st ? { streetIdx: st.idx } : {});
  };
  let chosen: SimStart | null = null;
  let img: StreetImage | null = null;
  let note: string | null = null;
  try {
    if (provider instanceof PanoramaxProvider) {
      // wenige Fotos in Bielefeld: gezielt Orte mit Foto im Gebiet suchen
      const bb = area?.bbox ?? ds.meta.bbox;
      const imgs = shuffle((await provider.search(bb, 300)).filter((i) => !usedImages.has(i.id)));
      let bestBad = Infinity;
      for (const i of imgs) {
        if (avoid.some((p) => haversine(p, i.point) < 300)) continue;
        const s = fromImage(i);
        const bad = s ? (penalty?.(s) ?? 0) : Infinity;
        if (s && bad < bestBad) {
          chosen = s;
          img = i;
          bestBad = bad;
          if (!bad) break;
        }
      }
      if (!img) note = 'Im gewählten Gebiet gibt es bei Panoramax (noch) keine passenden Straßenfotos. Orientierung über das Luftbild. Mit einem Mapillary-Token (Einstellungen) gibt es deutlich mehr Fotos.';
    } else if (provider) {
      // Mapillary: um mehrere zufällige Orte im Umkreis von 200 m suchen, Start auf den Aufnahmeort legen
      let tried = 0;
      for (let i = 0; i < 10 && !img; i++) {
        const s = pickSimStart(ds, { area, avoid, penalty });
        if (!s) break;
        tried++;
        // alle brauchbaren Bilder im Umkreis der Reihe nach prüfen (bereits benutzte und korrigierte zuletzt/nie)
        const all = provider instanceof MapillaryProvider ? await provider.search(s.point, 200) : [];
        const usable = rankImages(all.filter((i) => i.headingReliable && i.heading !== null && !usedImages.has(i.id)), s.point, s.heading);
        for (const cand of usable.slice(0, 12)) {
          const st = fromImage(cand);
          if (st && !(penalty && i < 7 && penalty(st) > 0)) {
            img = cand;
            chosen = st;
            break;
          }
        }
        if (!img) avoid.push(s.point);
      }
      if (!img) note = `${provider.name}: an ${tried} geprüften Orten kein passendes Foto (Fahrtrichtung/Straße) gefunden – Orientierung über das Luftbild.`;
    }
  } catch (e) {
    note = `${(e as Error).message} Orientierung über das Luftbild.`;
  }
  if (!chosen) chosen = pickSimStart(ds, { area, avoid, penalty });
  return { start: chosen, image: img, note };
}

export function SimulationRunner({ ds, area, withRoute, useStreetView, onDone, embedded }: Props) {
  const { settings } = useSettings();
  // fortsetzbar: Startort, Foto, Phase, Routenaufgabe und Teilwertungen bleiben nach einer Unterbrechung erhalten
  const [mode] = useStepState('mode', settings.seriesFeedback);
  const [phase, setPhase] = useStepState<Phase>('simc.phase', 'loading');
  const [start, setStart] = useStepState<SimStart | null>('simc.start', null);
  const [image, setImage] = useStepState<StreetImage | null>('simc.image', null);
  const [svNote, setSvNote] = useStepState<string | null>('simc.note', null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [routeTask, setRouteTask] = useStepState<RouteTask | null>('simc.route', null);
  const [imagery, setImagery] = useState(settings.imagery);
  const [peek, setPeek] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [corrNote, setCorrNote] = useState<string | null>(null);
  const scores = useStepRef<Record<string, number>>('simc.scores', {});
  const recorded = useStepRef('simc.recorded', false);
  const t0 = useRef(0);
  const answerKey = useAnswerKey();
  const session = useSessionLog('simulation');
  const orient = useOrientation(handle, start?.heading ?? null, { initial: 'heading' });
  const tapCtl = useDelayedCommit();

  // Startpunkt wählen (bevorzugt mit Straßenfoto)
  useEffect(() => {
    let alive = true;
    if (start) {
      // wiederaufgenommen: derselbe Startort
      t0.current = performance.now();
      return;
    }
    (async () => {
      const { start: chosen, image: img, note } = await findSimStart(ds, area, settings, useStreetView);
      if (!alive) return;
      setStart(chosen);
      setImage(img);
      setSvNote(note);
      setPhase(chosen ? 'where' : 'summary');
      t0.current = performance.now();
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, area, useStreetView]);

  // Antwortoptionen nur aus dem Trainingsgebiet; Querstraße nur, wenn sie im Gebiet liegt
  const optRng = useMemo(() => (start ? seededRng(start.edge.id * 7919 + Math.round(start.point[0] * 1e5)) : Math.random), [start]);
  const nameOptions = useMemo(() => (start ? shuffle([start.street.name, ...nearbyNames(ds, start.point, [start.street.name], area, 3, optRng)], optRng) : []), [ds, start, area, optRng]);

  const crossing = useMemo(() => (start ? crossingInArea(ds, start, area) : null), [ds, start, area]);
  const crossingOptions = useMemo(() => {
    if (!start || !crossing) return [];
    const correctNames = crossing.streets.map((i) => ds.streets[i].name);
    return shuffle([correctNames[0], ...nearbyNames(ds, start.point, [...correctNames, start.street.name], area, 3, optRng)], optRng);
  }, [ds, start, crossing, area, optRng]);

  // Unteraufgaben vor der Routenaufgabe
  const subs = useMemo(() => {
    const out: ('where' | 'next' | 'locate')[] = ['where'];
    if (crossing && crossingOptions.length >= 4) out.push('next');
    out.push('locate');
    return out;
  }, [crossing, crossingOptions]);
  const series = useSeries<SubEntry>(subs.length, mode);
  const sub = subs[series.idx];
  const entry = series.entries[series.idx] ?? {};
  const res = entry.res;
  const locked = !!res || series.evaluated;

  const tipFor = useMemo(() => {
    const m: Record<string, Tip[]> = {};
    if (!start || !settings.tipsEnabled) return m;
    const ctx = tipsNameStreet(ds, start.street, { at: start.point }).filter((t) => t.kind !== 'name');
    m.where = [...ctx, ...tipsEliminate(nameOptions.map((o) => ({ correct: o === start.street.name })), `w:${start.edge.id}`)];
    if (crossing) {
      const cs = ds.streets[crossing.streets[0]];
      const names = crossing.streets.map((i) => ds.streets[i].name);
      m.next = [...tipsNameStreet(ds, cs, { exclude: [start.street.name, ...names.slice(1)], showDistrict: false }).filter((t) => t.kind !== 'name'), ...tipsEliminate(crossingOptions.map((o) => ({ correct: names.includes(o) })), `n:${start.edge.id}`)];
    }
    // Die Straße ist nach der ersten Frage bekannt (aufgelöst) – kein Tipp „Du bist auf …“
    m.locate = tipsPosition(ds, start.point, `loc:${start.edge.id}`);
    return m;
  }, [ds, start, crossing, nameOptions, crossingOptions, settings.tipsEnabled]);
  const tips = makeTipsCtl(tipFor[sub] ?? [], entry.tipsN ?? 0, (n) => series.patch(series.idx, { tipsN: n }), locked);
  const removed = new Set(tips.used.flatMap((t) => t.removeOptions ?? []));

  // Ansicht: nah, gedreht, ohne Beschriftung – bzw. Übersicht zum Tippen
  const viewLocate = sub === 'locate' && !peek;
  useEffect(() => {
    if (!handle || !start || phase !== 'questions') return;
    handle.clear();
    if (!viewLocate) {
      handle.setArrow('me', start.point, start.heading);
      handle.map.jumpTo({ center: start.point, zoom: 17.6, bearing: orient.mode === 'heading' ? start.heading : handle.map.getBearing() });
      if (res && sub === 'where') {
        handle.setLines('me-street', [{ coords: ds.streetLines(start.street), color: res.score >= 0.75 ? '#2f9e44' : '#e03131', width: 6, casing: true }]);
        handle.setLabels('me-street', [{ p: start.point, text: start.street.name, tone: res.score >= 0.75 ? 'ok' : 'bad' }]);
      }
      if (res && sub === 'next' && crossing) {
        const names = crossing.streets.map((i) => ds.streets[i].name);
        handle.setLines('cross', [{ coords: crossing.streets.flatMap((i) => ds.streetLines(ds.streets[i])), color: '#2f9e44', width: 5, casing: true }]);
        handle.setLabels('cross', [{ p: ds.nodes[crossing.node], text: names.join(' / '), tone: 'ok' }]);
        handle.setPoints('cross', [{ p: ds.nodes[crossing.node], color: '#ffd43b', radius: 8, stroke: '#1b1f24' }]);
      }
      if (res?.cmp) drawNameComparison(handle, ds, [res.cmp], [start.point]);
    } else {
      handle.setArrow('me', null);
      handle.setBearing(0, 0);
      handle.fit(area ? area.bbox : ds.meta.bbox, { padding: 15, duration: 0, bearing: 0 });
      const v = entry.tap;
      if (res && v) {
        handle.setPoints('locate', [
          { p: v, color: '#e8590c', radius: 7 },
          { p: start.point, color: '#2f9e44', radius: 9 },
        ]);
        handle.setLines('locate', [{ coords: [[v, start.point]], color: '#e8590c', width: 2, dash: [2, 2] }]);
        handle.fit([v, start.point], { padding: 50, maxZoom: 15, bearing: 0, sheet: true });
      } else if (v) handle.setPoints('locate', [{ p: v, color: '#1c7ed6', radius: 8 }]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, start, phase, series.idx, viewLocate, res ? 1 : 0]);

  useEffect(() => {
    if (!handle || res || phase !== 'questions') return;
    drawTips(handle, ds, tips.used, { fit: viewLocate });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, series.idx, tips.n, viewLocate]);

  useEffect(() => {
    if (phase === 'where') setPhase('questions');
  }, [phase]);

  /** Bewertung einer Unteraufgabe */
  const scoreSub = (k: string, e: SubEntry): SubRes => {
    const used = (tipFor[k] ?? []).slice(0, e.tipsN ?? 0);
    const fin = (raw: number, text: string, extra: Partial<SubRes> = {}): SubRes => ({ raw, score: applyTips(raw, used), text, ...extra });
    if (!start) return fin(0, '');
    if (k === 'where') {
      const ok = e.choice === start.street.name;
      const cmp = !ok && e.choice ? compareNames(ds, e.choice, start.street) : undefined;
      return fin(ok ? 1 : 0, ok ? `Richtig – du stehst ${onStreet(start.street.name)}.` : `${e.choice ? `„${e.choice}“ ist falsch. ` : ''}Du stehst ${onStreet(start.street.name)}.`, { cmp: cmp?.shown ? cmp : undefined, cmpText: cmp ? comparisonText(ds, cmp, formatDistance) : undefined });
    }
    if (k === 'next' && crossing) {
      const names = crossing.streets.map((i) => ds.streets[i].name);
      const ok = !!e.choice && names.includes(e.choice);
      return fin(ok ? 1 : 0, `${ok ? 'Richtig. ' : e.choice ? `„${e.choice}“ ist falsch. ` : ''}Nach ca. ${formatDistance(crossing.dist)} in Fahrtrichtung kommt ${names.join(' / ')}.`);
    }
    if (!e.tap) return fin(0, 'Keine Position angegeben.');
    const d = haversine(e.tap, start.point);
    return fin(scoreFromDistance(d, 150), `Dein Tipp liegt ${formatDistance(d)} vom tatsächlichen Standort entfernt.`);
  };
  const evaluate = (i: number, e: SubEntry) => {
    const k = subs[i];
    if (series.entries[i]?.res) return;
    const r = scoreSub(k, e);
    scores.current[k === 'where' ? 'strasse' : k === 'next' ? 'naechste' : 'position'] = r.score;
    session.log(r.score, performance.now() - t0.current);
    series.patch(i, { ...e, res: r });
  };
  const answerSub = (p: Partial<SubEntry>) => {
    const e = { ...entry, ...p };
    if (mode === 'sofort') evaluate(series.idx, e);
    else series.patch(series.idx, p);
  };
  const evaluateAll = () => {
    subs.forEach((_, i) => {
      if (!series.entries[i]?.res) evaluate(i, series.entries[i] ?? {});
    });
    series.setEvaluated(true);
    series.go(0);
  };

  const finish = async () => {
    if (!start) return onDone({});
    if (!recorded.current) {
      recorded.current = true;
      const vals = Object.values(scores.current);
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      const usedAll = subs.flatMap((k, i) => (tipFor[k] ?? []).slice(0, series.entries[i]?.tipsN ?? 0).map((t) => ({ ...t, id: `${k}:${t.id}` })));
      const answers: Record<string, unknown> = {};
      const w = series.entries[subs.indexOf('where')];
      if (w?.choice) answers.strasse = w.choice;
      const l = series.entries[subs.indexOf('locate')];
      if (l?.tap) answers.position = l.tap;
      persistAnswer({ id: `location:${start.street.id}`, kind: 'location', ref: start.street.id, label: `Standort ${start.street.name}`, district: start.street.d[0]?.n, module: 'simulation', score: avg, ms: performance.now() - t0.current, slowMs: 180000, dedupeKey: answerKey('end'), detail: { ...scores.current, answers, ...imageDetail(start, image), ...(usedAll.length ? { tips: usedAll.map((t) => t.id), tipCost: Math.round((usedAll.reduce((a, t) => a + t.cost, 0) / Math.max(1, subs.length)) * 100) / 100 } : {}), headingSource: start.headingSource }, streets: [start.street.id] });
      appendSimHistory(historyEntry(start, image, scores.current)).catch((e) => logError('Simulationsverlauf speichern', e, { silent: true }));
      session.finish().catch((e) => logError('Trainingseinheit speichern', e, { silent: true }));
    }
    setPhase('summary');
  };

  const toRoute = () => {
    if (withRoute && start) {
      // Ziel 0,6–2,2 km entfernt; die Route muss in Fahrtrichtung beginnen (kein Wenden am Start)
      const startStep = { edge: start.edge.id, forward: start.forward };
      const t = generateRouteTask(ds, { difficulty: 1, area, from: { node: start.aheadNode, startStep }, intersectionsOnly: true, range: [600, 2200] });
      if (t) {
        setRouteTask({ ...t, start: { ...t.start, point: start.point, label: `Dein Standort (${start.street.name})` }, straight: haversine(start.point, t.target.point) });
        setPhase('route');
        return;
      }
    }
    finish();
  };
  const next = () => {
    if (series.isLast) toRoute();
    else {
      setPeek(false);
      series.advance();
    }
  };

  if (phase === 'loading') return <div className="loading">Suche einen Startpunkt …</div>;
  if (!start) return <p className="muted">Kein geeigneter Startpunkt gefunden.</p>;
  const fr = frHint(start.point, start.heading);
  if (phase === 'route' && routeTask)
    return (
      <RouteRunner
        ds={ds}
        task={routeTask}
        heading={start.heading}
        headingLabel="Fahrtrichtung"
        embedded={embedded}
        locateTarget
        info={
          <span className="fr-hint" data-testid="fr-hint">
            <span className="fr-arrow" style={{ transform: `rotate(${start.heading}deg)` }} aria-hidden="true">
              ↑
            </span>
            {fr}
          </span>
        }
        onTargetFound={(sc) => {
          scores.current.ziel = sc;
        }}
        onDone={async (fb: RouteFeedback | null) => {
          if (fb?.score != null) scores.current.route = fb.score;
          await finish();
        }}
      />
    );
  if (phase === 'summary')
    return (
      <div className={`trainer ${embedded ? 'embedded' : ''}`}>
        <div className="sheet static" data-testid="sim-done">
          <p>Simulation gespeichert: {start.street.name} ({start.street.d[0]?.n ?? '–'}), {fr}.</p>
          {corrNote && <p className="notice small">{corrNote}</p>}
          <div className="row wrap">
            <button type="button" className="btn primary grow" onClick={() => onDone(scores.current)} data-testid="sim-finish">
              Ergebnis ansehen
            </button>
            {image && (
              <button type="button" className="btn" onClick={() => setCorrecting(true)} data-testid="correct-image">
                Foto falsch zugeordnet?
              </button>
            )}
          </div>
        </div>
        {correcting && image && <ImageCorrectionPanel ds={ds} image={{ provider: image.provider, id: image.id, url: image.url, link: image.link, point: image.point, heading: image.heading, streetId: start.street.id }} onClose={() => setCorrecting(false)} onSaved={(c) => setCorrNote(c ? 'Bildkorrektur gespeichert – die Simulation wurde neu bewertet.' : 'Korrektur entfernt.')} />}
      </div>
    );
  const hasImage = !!image && (sub !== 'locate' || peek);
  const status: SubStatus[] = subs.map((_, i) => (series.entries[i]?.res ? toneOfScore(series.entries[i]!.res!.score) : series.entries[i]?.choice || series.entries[i]?.tap ? 'answered' : 'open'));
  const reviewing = mode === 'sofort' && series.idx < series.frontier;
  const deferred = mode === 'ende' && !series.evaluated;
  const options = sub === 'where' ? nameOptions : crossingOptions;
  const question = sub === 'where' ? 'Auf welcher Straße befindest du dich?' : sub === 'next' ? 'Welche Straße erreichst du als Nächstes, wenn du geradeaus weiterfährst?' : 'Wo in Bielefeld bist du? Tippe deine Position auf der Übersichtskarte.';
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''} ${hasImage ? 'with-image' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title="Frage"
        summary={question}
        className="task-bar"
        head={
          <div className="task-meta">
            <span className="pill">Simulation</span>
            <span className="fr-hint" data-testid="fr-hint" title={start.headingSource === 'bild' ? 'Richtung aus Bilddaten (berechnete Blickrichtung)' : 'Richtung aus Straßenverlauf'}>
              <span className="fr-arrow" style={{ transform: `rotate(${start.heading}deg)` }} aria-hidden="true">
                ↑
              </span>
              {fr}
            </span>
            <span className="grow" />
            {!locked && <TipButton ctl={tips} />}
          </div>
        }
        footer={
          deferred && !tapCtl.isPending && (
            <div className="row series-row" data-testid="series-bar">
              {!series.isLast ? (
                <button type="button" className="btn primary grow" onClick={next} data-testid="series-next">
                  {status[series.idx] === 'answered' ? 'Weiter' : 'Überspringen'} ›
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
        <SubtaskNav count={subs.length} current={series.idx} frontier={series.frontier} status={status} onGo={(i) => { setPeek(false); series.go(i); }} label="Frage" />
        <div className="task-q" data-testid="sim-question">
          {question}
        </div>
        {svNote && series.idx === 0 && <div className="task-hint">{svNote}</div>}
        <TipList ctl={tips} />
      </InfoPanel>
      {hasImage && (
        <figure className="street-image">
          <img
            src={image!.url}
            alt="Straßenansicht am Startpunkt"
            onError={() => {
              setImage(null);
              setSvNote('Das Straßenfoto konnte nicht geladen werden – Orientierung über das Luftbild.');
            }}
          />
          <figcaption>
            {image!.attribution}
            {image!.capturedAt ? ` · ${image!.capturedAt}` : ''} ·{' '}
            <a href={image!.link} target="_blank" rel="noopener">
              Quelle
            </a>
          </figcaption>
        </figure>
      )}
      <MapView
        ds={ds}
        onReady={setHandle}
       
        onClick={(p) => {
          if (!viewLocate || locked) return;
          handle?.setPoints('locate', [{ p, color: '#fd7e14', radius: 9 }]);
          tapCtl.schedule('Position markiert', () => answerSub({ tap: p }), () => handle?.clear('locate'));
        }}
        allowRotate={orient.allowRotate}
        className="trainer-map"
        showDistricts={viewLocate}
        imagery={imagery && !viewLocate}
      >
        {!viewLocate && <OrientationBar headingLabel="Blickrichtung" onHeading={orient.alignHeading} imagery={imagery} onImagery={setImagery} />}
      </MapView>
      {!locked && sub !== 'locate' &&
        (deferred ? (
          <div className={`choices ${choiceLenClass(options)}`} role="group" aria-label="Antwortmöglichkeiten">
            {options.map((o, i) => (
              <button key={o} type="button" className={`btn choice ${entry.choice === o ? 'selected' : ''} ${removed.has(i) ? 'removed' : ''}`} disabled={removed.has(i)} aria-pressed={entry.choice === o} onClick={() => answerSub({ choice: o })}>
                {o}
              </button>
            ))}
          </div>
        ) : (
          <DelayedChoices options={options} disabled={removed} onPick={(n) => answerSub({ choice: n })} />
        ))}
      {!locked && sub === 'locate' && <UndoBar ctl={tapCtl} />}
      {!locked && sub === 'locate' && !tapCtl.isPending && (
        <div className="action-bar peek-bar">
          {peek ? (
            <button type="button" className="btn primary grow" onClick={() => setPeek(false)}>
              Zur Übersichtskarte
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
      {res && (
        <InfoPanel
          id="loesung"
          title="Lösung"
          summary={res.text}
          className={`sheet tone-${res.score >= 0.75 ? 'ok' : res.score >= 0.4 ? 'warn' : 'bad'}`}
          testId="sim-feedback"
          head={<p className="ip-lead">{res.text}</p>}
          footer={
            reviewing ? (
              <button type="button" className="btn primary block" onClick={() => series.go(series.frontier)}>
                Zur aktuellen Frage ({series.frontier + 1})
              </button>
            ) : (
              <button type="button" className="btn primary block" onClick={next} autoFocus data-testid="sim-next">
                {series.isLast ? (withRoute ? 'Weiter: Ziel suchen und Route planen' : 'Abschließen') : 'Weiter'}
              </button>
            )
          }
        >
          {res.cmpText && <p className="note small">{res.cmpText}</p>}
          {res.score < res.raw && (
            <p className="muted small">
              Mit Tipp: {Math.round(res.raw * 100)} % → {Math.round(res.score * 100)} %
            </p>
          )}
          {series.isLast && withRoute && <p className="muted small">Mit der Routenaufgabe werden diese Antworten festgeschrieben (die Karte zeigt dann deinen Standort).</p>}
        </InfoPanel>
      )}
    </div>
  );
}

interface SubRes {
  score: number;
  raw: number;
  text: string;
  cmp?: NameComparison;
  cmpText?: string;
}
interface SubEntry {
  choice?: string;
  tap?: LngLat;
  tipsN?: number;
  res?: SubRes;
}

/** Deterministischer Zufall (gleiche Antwortoptionen nach dem Fortsetzen) */
function seededRng(seed: number) {
  let x = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => {
    x = (x * 16807) % 2147483647;
    return (x - 1) / 2147483646;
  };
}
