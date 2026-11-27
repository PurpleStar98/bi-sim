import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import { FLAG_CAR, FLAG_MAIN } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { angleDiff, bearing, compassName, formatDistance, haversine, type LngLat } from '../geo/geo';
import { canTraverse } from '../routing/graph';
import { scoreFromDistance, shuffle } from '../learning/quiz';
import { recordAnswer } from '../learning/service';
import { useSessionLog } from '../learning/session';
import { MapView, type MapHandle } from '../map/MapView';
import { useOrientation } from '../map/useOrientation';
import { kvGet, kvSet } from '../storage/db';
import { createProvider, PanoramaxProvider, type StreetImage } from '../streetview/provider';
import { useSettings } from '../settings/settings';
import { generateRouteTask, headingOnEdge, nextCrossing, pickSimStart, type RouteTask, type SimStart } from '../tasks/routeTasks';
import { OrientationBar } from '../components/ui';
import { DelayedChoices, UndoBar, useDelayedCommit } from '../components/UndoBar';
import { RouteRunner } from './RouteRunner';
import type { RouteFeedback } from '../routing/evaluate';

type Phase = 'loading' | 'where' | 'next' | 'locate' | 'route' | 'summary';
export interface SimHistoryEntry {
  ts: number;
  point: LngLat;
  street: string;
  scores: Record<string, number>;
  image?: string;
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

/** Startpunkt mit Straßenfoto wählen; Fotos werden auf die nächste befahrbare Straße bezogen */
export function startFromImage(ds: Dataset, img: StreetImage, area: AreaFilter | null | undefined): SimStart | null {
  // Kandidaten: befahrbare Straßenabschnitte bis 30 m um den Aufnahmeort
  const near = ds.edgesNear(img.point, 30, (e) => e.street >= 0 && (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service' && (!area || area.hasEdge(e)));
  for (const n of near) {
    const e = n.edge;
    const hFwd = headingOnEdge(e, n.along, true);
    let forward: boolean;
    if (img.heading === null) {
      forward = canTraverse(e, true, 'car-time');
    } else {
      const d = angleDiff(img.heading, hFwd);
      if (d > 60 && d < 120) continue; // Blick quer zur Straße – passt nicht
      forward = d <= 90;
    }
    // Fahrtrichtung muss erlaubt sein (sonst ist es z. B. die Gegenfahrbahn einer getrennten Fahrbahn)
    if (!canTraverse(e, forward, 'car-time')) continue;
    const heading = img.heading ?? headingOnEdge(e, n.along, forward);
    return { edge: e, point: n.point, heading, forward, street: ds.streets[e.street], aheadNode: forward ? e.to : e.from, headingSource: img.heading !== null ? 'bild' : 'strasse' };
  }
  return null;
}

/** Startpunkt für eine Simulation suchen – bevorzugt mit Straßenfoto, abwechslungsreich (meidet letzte Startorte). */
export async function findSimStart(
  ds: Dataset,
  area: AreaFilter | null | undefined,
  settingsIn: { mapillaryToken?: string; photoSource?: 'auto' | 'mapillary' | 'panoramax' | 'none' },
  useStreetView: boolean,
): Promise<{ start: SimStart | null; image: StreetImage | null; note: string | null }> {
  // aktuelle Einstellungen direkt lesen (Token könnte gerade erst eingetragen worden sein)
  const settings = { ...settingsIn, ...(await kvGet<Partial<typeof settingsIn>>('settings', {})) };
  const hist = await kvGet<SimHistoryEntry[]>('simHistory', []);
  const avoid = hist.slice(-60).map((h) => h.point);
  const usedImages = new Set(hist.map((h) => h.image).filter(Boolean));
  const provider = useStreetView ? createProvider(settings) : null;
  let chosen: SimStart | null = null;
  let img: StreetImage | null = null;
  let note: string | null = null;
  try {
    if (provider instanceof PanoramaxProvider) {
      // wenige Fotos in Bielefeld: gezielt Orte mit Foto im Gebiet suchen
      const bb = area?.bbox ?? ds.meta.bbox;
      const imgs = shuffle((await provider.search(bb, 300)).filter((i) => !usedImages.has(i.id)));
      for (const i of imgs) {
        if (avoid.some((p) => haversine(p, i.point) < 300)) continue;
        const s = startFromImage(ds, i, area);
        if (s) {
          chosen = s;
          img = i;
          break;
        }
      }
      if (!img) note = 'Im gewählten Gebiet gibt es bei Panoramax (noch) keine passenden Straßenfotos. Orientierung über das Luftbild. Mit einem Mapillary-Token (Einstellungen) gibt es deutlich mehr Fotos.';
    } else if (provider) {
      // Mapillary: um mehrere zufällige Orte im Umkreis von 200 m suchen, Start auf den Aufnahmeort legen
      let tried = 0;
      for (let i = 0; i < 10 && !img; i++) {
        const s = pickSimStart(ds, { area, avoid });
        if (!s) break;
        tried++;
        const cand = await provider.findNear(s.point, 200, s.heading);
        const st = cand ? startFromImage(ds, cand, area) : null;
        if (cand && st) {
          img = cand;
          chosen = st;
        } else avoid.push(s.point);
      }
      if (!img) note = `${provider.name}: an ${tried} geprüften Orten kein passendes Foto (Fahrtrichtung/Straße) gefunden – Orientierung über das Luftbild.`;
    }
  } catch (e) {
    note = `${(e as Error).message} Orientierung über das Luftbild.`;
  }
  if (!chosen) chosen = pickSimStart(ds, { area, avoid });
  return { start: chosen, image: img, note };
}

export function SimulationRunner({ ds, area, withRoute, useStreetView, onDone, embedded }: Props) {
  const { settings } = useSettings();
  const [phase, setPhase] = useState<Phase>('loading');
  const [start, setStart] = useState<SimStart | null>(null);
  const [image, setImage] = useState<StreetImage | null>(null);
  const [svNote, setSvNote] = useState<string | null>(null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [answered, setAnswered] = useState<{ ok: boolean; text: string } | null>(null);
  const [routeTask, setRouteTask] = useState<RouteTask | null>(null);
  const [imagery, setImagery] = useState(settings.imagery);
  const scores = useRef<Record<string, number>>({});
  const t0 = useRef(0);
  const session = useSessionLog('simulation');
  const orient = useOrientation(handle, start?.heading ?? null, { initial: 'heading' });
  const tapCtl = useDelayedCommit();

  // Startpunkt wählen (bevorzugt mit Straßenfoto)
  useEffect(() => {
    let alive = true;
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

  // Ansicht: nah, gedreht, ohne Beschriftung
  useEffect(() => {
    if (!handle || !start) return;
    if (phase === 'where' || phase === 'next') {
      handle.clear();
      handle.setArrow('me', start.point, start.heading);
      handle.map.jumpTo({ center: start.point, zoom: 17.6, bearing: orient.mode === 'heading' ? start.heading : handle.map.getBearing() });
    } else if (phase === 'locate') {
      handle.clear();
      handle.setArrow('me', null);
      handle.setBearing(0, 0);
      handle.fit(area ? area.bbox : ds.meta.bbox, { padding: 15, duration: 0, bearing: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, start, phase]);

  const nameOptions = useMemo(() => {
    if (!start) return [];
    const near = ds.streets.filter((s) => s.name !== start.street.name && !s.dup && haversine(s.c, start.point) < 1500);
    return shuffle([start.street.name, ...shuffle([...new Set(near.map((s) => s.name))]).slice(0, 3)]);
  }, [ds, start]);

  const crossing = useMemo(() => (start ? nextCrossing(ds, start) : null), [ds, start]);
  const crossingOptions = useMemo(() => {
    if (!start || !crossing) return [];
    const correctNames = new Set(crossing.streets.map((i) => ds.streets[i].name));
    const correct = ds.streets[crossing.streets[0]].name;
    const near = ds.streets.filter((s) => !correctNames.has(s.name) && s.name !== start.street.name && haversine(s.c, start.point) < 1200);
    return shuffle([correct, ...shuffle([...new Set(near.map((s) => s.name))]).slice(0, 3)]);
  }, [ds, start, crossing]);

  const record = async (key: string, score: number) => {
    scores.current[key] = score;
    session.log(score, performance.now() - t0.current);
  };

  const chooseName = async (n: string) => {
    if (!start) return;
    const ok = n === start.street.name;
    await record('strasse', ok ? 1 : 0);
    setAnswered({ ok, text: ok ? `Richtig – du stehst auf der ${start.street.name}.` : `Du stehst auf der ${start.street.name}.` });
    handle?.setLines('me-street', [{ coords: ds.streetLines(start.street), color: ok ? '#2f9e44' : '#e03131', width: 6, casing: true }]);
    handle?.setLabels('me-street', [{ p: start.point, text: start.street.name, tone: ok ? 'ok' : 'bad' }]);
  };
  const chooseCrossing = async (n: string) => {
    if (!start || !crossing) return;
    const names = crossing.streets.map((i) => ds.streets[i].name);
    const ok = names.includes(n);
    await record('naechste', ok ? 1 : 0);
    setAnswered({ ok, text: `${ok ? 'Richtig. ' : ''}Nach ca. ${formatDistance(crossing.dist)} in Fahrtrichtung kommt ${names.join(' / ')}.` });
    handle?.setLines('cross', [{ coords: crossing.streets.flatMap((i) => ds.streetLines(ds.streets[i])), color: '#2f9e44', width: 5, casing: true }]);
    handle?.setLabels('cross', [{ p: ds.nodes[crossing.node], text: names.join(' / '), tone: 'ok' }]);
  };
  const onLocate = async (p: LngLat) => {
    if (!start || phase !== 'locate' || answered) return;
    const d = haversine(p, start.point);
    const score = scoreFromDistance(d, 150);
    await record('position', score);
    setAnswered({ ok: score >= 0.6, text: `Dein Tipp liegt ${formatDistance(d)} vom tatsächlichen Standort entfernt.` });
    handle?.setPoints('locate', [
      { p, color: '#e8590c', radius: 7 },
      { p: start.point, color: '#2f9e44', radius: 9 },
    ]);
    handle?.setLines('locate', [{ coords: [[p, start.point]], color: '#e8590c', width: 2, dash: [2, 2] }]);
    handle?.fit([p, start.point], { padding: 50, maxZoom: 15, bearing: 0, sheet: true });
  };

  const finish = async () => {
    if (!start) return onDone({});
    const vals = Object.values(scores.current);
    const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    await recordAnswer({ id: `location:${start.street.id}`, kind: 'location', ref: start.street.id, label: `Standort ${start.street.name}`, district: start.street.d[0]?.n, module: 'simulation', score: avg, ms: performance.now() - t0.current, slowMs: 180000, detail: scores.current });
    const hist = await kvGet<SimHistoryEntry[]>('simHistory', []);
    hist.push({ ts: Date.now(), point: start.point, street: start.street.name, scores: { ...scores.current }, image: image?.id });
    await kvSet('simHistory', hist.slice(-300));
    await session.finish();
    setPhase('summary');
    onDone(scores.current);
  };

  const advance = () => {
    setAnswered(null);
    if (phase === 'where') setPhase(crossing && crossingOptions.length >= 4 ? 'next' : 'locate');
    else if (phase === 'next') setPhase('locate');
    else if (phase === 'locate') {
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
  const hasImage = !!image && (phase === 'where' || phase === 'next');
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''} ${hasImage ? 'with-image' : ''}`}>
      <div className="task-bar">
        <div className="task-meta">
          <span className="pill">Simulation</span>
          <span className="fr-hint" data-testid="fr-hint" title={start.headingSource === 'bild' ? 'Richtung aus Bilddaten' : 'Richtung aus Straßenverlauf'}>
            <span className="fr-arrow" style={{ transform: `rotate(${start.heading}deg)` }} aria-hidden="true">
              ↑
            </span>
            {fr}
          </span>
        </div>
        <div className="task-q" data-testid="sim-question">
          {phase === 'where' && 'Auf welcher Straße befindest du dich?'}
          {phase === 'next' && 'Welche Straße erreichst du als Nächstes, wenn du geradeaus weiterfährst?'}
          {phase === 'locate' && 'Wo in Bielefeld bist du? Tippe deine Position auf der Übersichtskarte.'}
          {phase === 'summary' && 'Simulation abgeschlossen'}
        </div>
        {svNote && phase === 'where' && <div className="task-hint">{svNote}</div>}
      </div>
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
      <MapView ds={ds} onReady={setHandle} onClick={(p) => {
          if (phase !== 'locate' || answered) return;
          handle?.setPoints('locate', [{ p, color: '#fd7e14', radius: 9 }]);
          tapCtl.schedule('Position markiert', () => onLocate(p), () => handle?.clear('locate'));
        }} allowRotate={orient.allowRotate} className="trainer-map" showDistricts={phase === 'locate'} imagery={imagery && phase !== 'locate'}>
        {phase !== 'locate' && <OrientationBar mode={orient.mode} onMode={orient.setMode} headingAvailable headingLabel="Blickrichtung" onRotate={orient.rotate} imagery={imagery} onImagery={setImagery} />}
      </MapView>
      {!answered && phase === 'where' && <DelayedChoices options={nameOptions} onPick={(n) => chooseName(n)} />}
      {!answered && phase === 'next' && <DelayedChoices options={crossingOptions} onPick={(n) => chooseCrossing(n)} />}
      {!answered && phase === 'locate' && <UndoBar ctl={tapCtl} />}
      {answered && (
        <div className={`sheet tone-${answered.ok ? 'ok' : 'bad'}`} data-testid="sim-feedback">
          <p>{answered.text}</p>
          <button type="button" className="btn primary block" onClick={advance} autoFocus data-testid="sim-next">
            {phase === 'locate' ? (withRoute ? 'Weiter: Ziel suchen und Route planen' : 'Abschließen') : 'Weiter'}
          </button>
        </div>
      )}
    </div>
  );
}
