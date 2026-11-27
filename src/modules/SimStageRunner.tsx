/**
 * Orientierungssimulation in Stufen:
 *  1 Straßenidentifikation · 2 Räumliche Einordnung · 3 Kreuzungsvorausschau · 4 Orientierung ohne Karte
 *  5 Mentale Routenplanung · 6 Streckenverfolgung · 7 Schwierige Streckenverfolgung
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { angleDiff, bearing, compassName, formatDistance, haversine, type LngLat } from '../geo/geo';
import { namesMatch } from '../learning/names';
import { scoreFromDistance, shuffle } from '../learning/quiz';
import { recordAnswer } from '../learning/service';
import { useSessionLog } from '../learning/session';
import { MapView, type MapHandle } from '../map/MapView';
import { useOrientation } from '../map/useOrientation';
import { pathGeometry } from '../routing/graph';
import { useSettings } from '../settings/settings';
import { kvGet, kvSet } from '../storage/db';
import type { StreetImage } from '../streetview/provider';
import { generateRouteTask, nextCrossing, type RouteTask, type SimStart } from '../tasks/routeTasks';
import { generateTrack, maneuverText, startText, fmtDist, type Track } from '../tasks/track';
import { NameInput } from '../components/NameInput';
import { OrientationBar } from '../components/ui';
import { DelayedChoices, UndoBar, useDelayedCommit } from '../components/UndoBar';
import { findSimStart, frHint, type SimHistoryEntry } from './SimulationRunner';
import { MentalRouteRunner } from './MentalRouteRunner';
import { simStartAt } from '../data/startPoints';

export type Help = 'auswahl' | 'eingabe' | 'frei';
export const STAGES = [
  { n: 1, title: 'Straßenidentifikation', text: 'Luftbild/Foto in Fahrtrichtung: Welche Straße ist das? Hilfestellung von Auswahl bis freie Eingabe.' },
  { n: 2, title: 'Räumliche Einordnung', text: 'Ohne Kompass: Himmelsrichtung, Stadtbezirk, nächste Hauptstraße und Position in der Stadt bestimmen.' },
  { n: 3, title: 'Kreuzungsvorausschau', text: 'Du kennst Straße und FR: Welche Kreuzung kommt als Nächstes – und wohin kommst du beim Abbiegen?' },
  { n: 4, title: 'Orientierung ohne Karte', text: 'Eine Streckenbeschreibung mit Straßennamen – danach die eigene Position auf der Karte bestimmen.' },
  { n: 5, title: 'Mentale Routenplanung', text: 'Start und Ziel nur als Namen: Route im Kopf als Straßenfolge planen, dann auf der Karte prüfen.' },
  { n: 6, title: 'Streckenverfolgung', text: 'Fahranweisungen ohne Straßennamen über mehrere Kreuzungen; zwischendurch Straße und Richtung bestimmen.' },
  { n: 7, title: 'Schwierige Simulation', text: 'Längere Strecke, keine Eingabehilfen, kein Verlauf – erst sinnvoll mit guter Grundlage.' },
];
const COMPASS = ['Norden', 'Nordosten', 'Osten', 'Südosten', 'Süden', 'Südwesten', 'Westen', 'Nordwesten'];

interface Props {
  ds: Dataset;
  stage: number;
  area: AreaFilter | null;
  help?: Help;
  useStreetView?: boolean;
  embedded?: boolean;
  onDone: (avgScore: number | null, scores?: Record<string, number>) => void;
  /** eigener Startpunkt (Stufen 4–7) */
  fixedStart?: { node: number; label: string } | null;
}

export function SimStageRunner(p: Props) {
  if (p.stage <= 3) return <PositionStage {...p} />;
  if (p.stage === 4) return <TrackStage {...p} variant="described" />;
  if (p.stage === 5) return <MentalStage {...p} />;
  return <TrackStage {...p} variant={p.stage >= 7 ? 'hard' : 'follow'} />;
}

// ------------------------------------------------------------ Antwort-Bausteine

function StreetAnswer({ help, correct, options, names, onAnswer, label }: { help: Help; correct: string[]; options: string[]; names: string[]; onAnswer: (ok: boolean, given: string) => void; label?: string }) {
  const [v, setV] = useState('');
  if (help === 'auswahl') return <DelayedChoices options={options} label={label} onPick={(o) => onAnswer(correct.includes(o), o)} />;
  return (
    <form
      className="sheet name-form"
      onSubmit={(e) => {
        e.preventDefault();
        onAnswer(correct.some((c) => namesMatch(v, c)), v);
      }}
    >
      <NameInput value={v} onChange={setV} names={help === 'eingabe' ? names : []} placeholder="Straßenname" autoFocus testId="stage-input" />
      <div className="row">
        <button type="submit" className="btn primary grow" disabled={!v.trim()} data-testid="stage-submit">
          Antworten
        </button>
        <button type="button" className="btn" onClick={() => onAnswer(false, '')}>
          Weiß nicht
        </button>
      </div>
    </form>
  );
}

function CompassAnswer({ onAnswer }: { onAnswer: (deg: number) => void }) {
  return (
    <div className="sheet compass-sheet">
      <DelayedChoices className="compass-grid" label="Himmelsrichtung" options={COMPASS} onPick={(_c, i) => onAnswer(i * 45)} />
    </div>
  );
}

const compassScore = (answer: number, truth: number) => {
  const d = angleDiff(answer, truth);
  return d <= 22.5 ? 1 : d <= 67.5 ? 0.5 : 0;
};

async function saveHistory(e: SimHistoryEntry) {
  const hist = await kvGet<SimHistoryEntry[]>('simHistory', []);
  hist.push(e);
  await kvSet('simHistory', hist.slice(-300));
}

function useNames(ds: Dataset) {
  return useMemo(() => [...new Set(ds.streets.map((s) => s.name))].sort((a, b) => a.localeCompare(b, 'de')), [ds]);
}

// ------------------------------------------------------------ Stufen 1–3: Standort

interface Q {
  key: string;
  text: string;
  kind: 'street' | 'compass' | 'district' | 'choice' | 'tap';
  correct?: string[];
  options?: string[];
  truthDeg?: number;
  help?: Help;
  error: string;
}

function PositionStage({ ds, stage, area, help = 'auswahl', useStreetView = true, embedded, onDone }: Props) {
  const { settings } = useSettings();
  const names = useNames(ds);
  const [start, setStart] = useState<SimStart | null>(null);
  const [image, setImage] = useState<StreetImage | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [qi, setQi] = useState(0);
  const [fb, setFb] = useState<{ ok: boolean; text: string } | null>(null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [imagery, setImagery] = useState(settings.imagery);
  const scores = useRef<Record<string, number>>({});
  const errors = useRef<string[]>([]);
  const t0 = useRef(0);
  const session = useSessionLog('simulation');
  const tapCtl = useDelayedCommit();
  const orient = useOrientation(handle, start?.heading ?? null, { initial: 'heading' });

  useEffect(() => {
    let alive = true;
    findSimStart(ds, area, settings, useStreetView).then((r) => {
      if (!alive) return;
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
    if (!start) return [];
    const s = start.street;
    const nearNames = shuffle([...new Set(ds.streets.filter((x) => x.name !== s.name && !x.dup && haversine(x.c, start.point) < 1500).map((x) => x.name))]).slice(0, 3);
    const qs: Q[] = [];
    if (stage === 1) {
      qs.push({ key: 'strasse', text: 'Welche Straße ist das?', kind: 'street', correct: [s.name], options: shuffle([s.name, ...nearNames]), help, error: 'nicht-erkannt' });
    } else if (stage === 2) {
      qs.push({ key: 'richtung', text: 'In welche Himmelsrichtung fährst du?', kind: 'compass', truthDeg: start.heading, error: 'richtung-falsch' });
      const d = s.d[0]?.n;
      if (d) qs.push({ key: 'bezirk', text: 'In welchem Stadtbezirk bist du?', kind: 'district', correct: [ds.districtOf(start.point) ?? d], options: ds.meta.districts, error: 'falsch-eingeordnet' });
      const major = ds.streets.filter((x) => x.rank <= 2 && x.name !== s.name && !x.dup);
      const byDist = major.map((x) => ({ x, d: ds.distanceToStreet(start.point, x).dist })).sort((a, b) => a.d - b.d);
      if (byDist.length >= 4 && byDist[1].d - byDist[0].d > 300)
        qs.push({ key: 'hauptstrasse', text: 'Welche Hauptverkehrsstraße liegt dir am nächsten?', kind: 'choice', correct: [byDist[0].x.name], options: shuffle([byDist[0].x.name, ...shuffle(byDist.slice(3, 12)).slice(0, 3).map((y) => y.x.name)]), error: 'falsch-eingeordnet' });
      qs.push({ key: 'position', text: 'Wo in Bielefeld bist du? Tippe auf die Übersichtskarte.', kind: 'tap', error: 'position-falsch' });
    } else {
      const nc = nextCrossing(ds, start);
      if (nc) {
        const cn = [...new Set(nc.streets.map((i) => ds.streets[i].name))];
        const opts = shuffle([cn[0], ...shuffle([...new Set(ds.streets.filter((x) => !cn.includes(x.name) && x.name !== s.name && haversine(x.c, start.point) < 1200).map((x) => x.name))]).slice(0, 3)]);
        qs.push({ key: 'naechste', text: `Welche Straße kreuzt als Nächstes (nach ca. ${fmtDist(nc.dist + 20)})?`, kind: 'street', correct: cn, options: opts, help, error: 'kreuzung-nicht-erkannt' });
        // Abbiegen an dieser Kreuzung
        const node = nc.node;
        const inB = bearing(start.point, ds.nodes[node]);
        const turns = ds.adj[node]
          .map((eid) => ds.edges[eid])
          .filter((e) => e.street >= 0 && ds.streets[e.street].name !== s.name)
          .map((e) => {
            const other = e.from === node ? e.coords[Math.min(1, e.coords.length - 1)] : e.coords[Math.max(0, e.coords.length - 2)];
            const a = ((bearing(ds.nodes[node], other) - inB + 540) % 360) - 180;
            return { name: ds.streets[e.street].name, a };
          });
        const right = turns.filter((t) => t.a > 35 && t.a < 145);
        const left = turns.filter((t) => t.a < -35 && t.a > -145);
        const side = right.length === 1 ? { dir: 'rechts', t: right[0] } : left.length === 1 ? { dir: 'links', t: left[0] } : null;
        if (side && !(side.dir === 'rechts' ? left : right).some((x) => x.name === side.t.name))
          qs.push({ key: 'abbiegen', text: `Du biegst an dieser Kreuzung ${side.dir} ab. Auf welcher Straße bist du dann?`, kind: 'street', correct: [side.t.name], options: shuffle([side.t.name, ...shuffle(nearNames.filter((x) => x !== side.t.name)).slice(0, 3)]), help, error: 'kreuzung-nicht-erkannt' });
      }
      if (!qs.length) qs.push({ key: 'strasse', text: 'Welche Straße ist das?', kind: 'street', correct: [s.name], options: shuffle([s.name, ...nearNames]), help, error: 'nicht-erkannt' });
    }
    return qs;
  }, [ds, start, stage, help]);

  const q = questions[qi];
  const finished = start && qi >= questions.length;

  // Kartenansicht je Frage
  useEffect(() => {
    if (!handle || !start || !q) return;
    handle.clear();
    if (q.kind === 'tap') {
      handle.setArrow('me', null);
      handle.setBearing(0, 0);
      handle.fit(area?.bbox ?? ds.meta.bbox, { padding: 15, duration: 0, bearing: 0 });
    } else {
      handle.setArrow('me', start.point, start.heading);
      handle.map.jumpTo({ center: start.point, zoom: 17.4, bearing: orient.mode === 'heading' ? start.heading : 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, start, qi]);

  const answer = (key: string, score: number, text: string, error: string) => {
    scores.current[key] = score;
    if (score < 0.5) errors.current.push(error);
    session.log(score, performance.now() - t0.current);
    setFb({ ok: score >= 0.75, text });
  };

  const next = async () => {
    setFb(null);
    if (qi + 1 < questions.length) {
      setQi(qi + 1);
      return;
    }
    setQi(qi + 1);
    if (!start) return;
    const vals = Object.values(scores.current);
    const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    await recordAnswer({ id: `location:${start.street.id}`, kind: 'location', ref: start.street.id, label: `Standort ${start.street.name}`, district: start.street.d[0]?.n, module: 'simulation', score: avg, ms: performance.now() - t0.current, slowMs: 120000, errorType: errors.current[0], detail: { stage, help, ...scores.current }, streets: [start.street.id] });
    await saveHistory({ ts: Date.now(), point: start.point, street: start.street.name, scores: { ...scores.current }, image: image?.id });
    await session.finish();
    onDone(avg, scores.current);
  };

  if (!start) return <div className="loading">Suche einen Startpunkt …</div>;
  if (finished) return <div className="loading">Gespeichert.</div>;
  const showFr = stage !== 2;
  const hasImage = !!image && q?.kind !== 'tap';
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''} ${hasImage ? 'with-image' : ''}`}>
      <div className="task-bar">
        <div className="task-meta">
          <span className="pill">
            Stufe {stage} · {qi + 1}/{questions.length}
          </span>
          {showFr && (
            <span className="fr-hint" data-testid="fr-hint">
              {stage === 3 ? `${start.street.name} · ` : ''}
              {frHint(start.point, start.heading)}
            </span>
          )}
        </div>
        <div className="task-q" data-testid="stage-question">
          {q?.text}
        </div>
        {note && qi === 0 && <div className="task-hint">{note}</div>}
      </div>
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
        compass={stage !== 2}
        imagery={imagery && q?.kind !== 'tap'}
        allowRotate={orient.allowRotate}
        className="trainer-map"
        showDistricts={q?.kind === 'tap'}
        onClick={(pt) => {
          if (q?.kind !== 'tap' || fb) return;
          handle?.setPoints('tap', [{ p: pt, color: '#fd7e14', radius: 9 }]);
          tapCtl.schedule('Position markiert', () => {
            const d = haversine(pt, start.point);
            handle?.setPoints('tap', [
              { p: pt, color: '#e8590c', radius: 7 },
              { p: start.point, color: '#2f9e44', radius: 9 },
            ]);
            handle?.fit([pt, start.point], { padding: 50, maxZoom: 15, bearing: 0, sheet: true });
            answer(q.key, scoreFromDistance(d, 150), `${formatDistance(d)} vom tatsächlichen Standort (${start.street.name}).`, q.error);
          }, () => handle?.clear('tap'));
        }}
      >
        {q?.kind !== 'tap' && stage !== 2 && <OrientationBar mode={orient.mode} onMode={orient.setMode} headingAvailable headingLabel="Fahrtrichtung" onRotate={orient.rotate} imagery={imagery} onImagery={setImagery} />}
        {q?.kind !== 'tap' && stage === 2 && (
          <div className="orient-bar">
            <button type="button" className={`icon-btn imagery-btn ${imagery ? 'on' : ''}`} onClick={() => setImagery(!imagery)}>
              {imagery ? 'Karte' : 'Luftbild'}
            </button>
          </div>
        )}
      </MapView>
      {!fb && q?.kind === 'tap' && <UndoBar ctl={tapCtl} />}
      {!fb && q?.kind === 'street' && (
        <StreetAnswer help={q.help ?? 'auswahl'} correct={q.correct!} options={q.options!} names={names} onAnswer={(ok, given) => answer(q.key, ok ? 1 : 0, ok ? `Richtig: ${q.correct![0]}.` : `${given ? `„${given}“ ist falsch. ` : ''}Richtig: ${q.correct!.join(' / ')}.`, q.error)} />
      )}
      {!fb && q?.kind === 'compass' && <CompassAnswer onAnswer={(deg) => answer(q.key, compassScore(deg, q.truthDeg!), `Du fährst Richtung ${compassName(q.truthDeg!)} (${Math.round(q.truthDeg!)}°).`, q.error)} />}
      {!fb && (q?.kind === 'district' || q?.kind === 'choice') && (
        <DelayedChoices options={q.options!} onPick={(o) => answer(q.key, q.correct!.includes(o) ? 1 : 0, `Richtig: ${q.correct![0]}.`, q.error)} />
      )}
      {fb && (
        <div className={`sheet tone-${fb.ok ? 'ok' : 'bad'}`} data-testid="stage-feedback">
          <p>{fb.text}</p>
          {qi + 1 >= questions.length && <p className="muted small">Standort: {start.street.name} ({start.street.d[0]?.n ?? '–'}), {frHint(start.point, start.heading)}.</p>}
          <button type="button" className="btn primary block" onClick={next} autoFocus data-testid="stage-next">
            {qi + 1 < questions.length ? 'Weiter' : 'Abschließen'}
          </button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ Stufe 5: mentale Route

function MentalStage({ ds, area, embedded, onDone, fixedStart }: Props) {
  const [task, setTask] = useState<RouteTask | null | undefined>(undefined);
  useEffect(() => {
    const from = fixedStart ? { node: fixedStart.node } : undefined;
    const t = generateRouteTask(ds, { difficulty: 1, area, intersectionsOnly: true, from }) ?? generateRouteTask(ds, { difficulty: 1, intersectionsOnly: true, from });
    setTask(t && fixedStart ? { ...t, start: { ...t.start, label: fixedStart.label } } : t);
  }, [ds, area, fixedStart]);
  if (task === undefined) return <div className="loading">Suche Start und Ziel …</div>;
  if (!task) return <p className="muted">Keine passende Aufgabe gefunden.</p>;
  return <MentalRouteRunner ds={ds} task={task} embedded={embedded} onDone={(s) => onDone(s)} />;
}

// ------------------------------------------------------------ Stufen 4, 6, 7: Strecke

type Event = { type: 'drive'; text: string; m?: number } | { type: 'ask-street'; correct: string; at: number } | { type: 'ask-dir'; deg: number } | { type: 'locate' };

function TrackStage({ ds, area, stage, embedded, onDone, variant, fixedStart }: Props & { variant: 'described' | 'follow' | 'hard' }) {
  const names = useNames(ds);
  const [track, setTrack] = useState<Track | null | undefined>(undefined);
  const [ei, setEi] = useState(0);
  const [fb, setFb] = useState<{ ok: boolean; text: string } | null>(null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [revealed, setRevealed] = useState(false);
  const scores = useRef<Record<string, number>>({});
  const errors = useRef<string[]>([]);
  const t0 = useRef(0);
  const session = useSessionLog('simulation');
  const tapCtl = useDelayedCommit();
  const withNames = variant === 'described';
  const nMan = variant === 'described' ? 3 : variant === 'follow' ? 5 : 8;

  useEffect(() => {
    kvGet<SimHistoryEntry[]>('simHistory', []).then((h) => {
      const fs = fixedStart ? () => simStartAt(ds, fixedStart.node) : undefined;
      const t = generateTrack(ds, { area: fs ? null : area, maneuvers: nMan, avoid: h.slice(-40).map((x) => x.point), fixedStart: fs }) ?? (fs ? null : generateTrack(ds, { maneuvers: nMan }));
      setTrack(t && fixedStart ? { ...t, startLabel: fixedStart.label } : t);
      t0.current = performance.now();
    });
  }, [ds, area, nMan, fixedStart]);

  const events: Event[] = useMemo(() => {
    if (!track) return [];
    const ev: Event[] = [{ type: 'drive', text: startText(track, withNames || variant === 'follow') }];
    const checkpoints = variant === 'described' ? [] : variant === 'follow' ? [1, 3] : [1, 3, 5, 7];
    const dirAt = variant === 'described' ? -1 : variant === 'follow' ? 3 : 5;
    track.maneuvers.forEach((m, i) => {
      ev.push({ type: 'drive', text: maneuverText(m, withNames), m: i });
      if (checkpoints.includes(i)) ev.push({ type: 'ask-street', correct: m.toStreet, at: i });
      if (i === dirAt) ev.push({ type: 'ask-dir', deg: m.headingAfter });
    });
    ev.push({ type: 'drive', text: `Nach ca. ${fmtDist(Math.max(60, track.finalDist))} hältst du an.` });
    ev.push({ type: 'locate' });
    return ev;
  }, [track, withNames, variant]);

  const ev = events[ei];
  const log = events.slice(0, ei).filter((e): e is Extract<Event, { type: 'drive' }> => e.type === 'drive').map((e) => e.text);

  useEffect(() => {
    if (!handle || !track || ev?.type !== 'locate') return;
    handle.clear();
    handle.fit(variant === 'hard' ? ds.meta.bbox : (area?.bbox ?? [Math.min(track.start.point[0], track.endPoint[0]) - 0.03, Math.min(track.start.point[1], track.endPoint[1]) - 0.02, Math.max(track.start.point[0], track.endPoint[0]) + 0.03, Math.max(track.start.point[1], track.endPoint[1]) + 0.02]), { padding: 10, duration: 0, bearing: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, track, ev?.type]);

  const answer = (key: string, score: number, text: string, error: string) => {
    scores.current[key] = score;
    if (score < 0.5) errors.current.push(error);
    session.log(score, performance.now() - t0.current);
    setFb({ ok: score >= 0.75, text });
  };

  const finish = async () => {
    if (!track) return;
    const vals = Object.values(scores.current);
    const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    const ids = track.streetsVisited.map((i) => ds.streets[i].id);
    await recordAnswer({ id: `location:${track.start.street.id}`, kind: 'location', ref: track.start.street.id, label: `Strecke ab ${track.start.street.name}`, district: track.start.street.d[0]?.n, module: 'simulation', score: avg, ms: performance.now() - t0.current, slowMs: 400000, errorType: errors.current[0], detail: { stage, ...scores.current }, streets: ids });
    await saveHistory({ ts: Date.now(), point: track.start.point, street: track.start.street.name, scores: { ...scores.current } });
    await session.finish();
    onDone(avg, scores.current);
  };

  if (track === undefined) return <div className="loading">Erzeuge eine Strecke …</div>;
  if (!track) return <p className="muted">Im gewählten Gebiet ließ sich keine passende Strecke erzeugen.</p>;

  const advance = () => {
    setFb(null);
    setEi(ei + 1);
  };

  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <div className="task-bar">
        <div className="task-meta">
          <span className="pill">Stufe {stage}</span>
          <span className="muted small">{STAGES[stage - 1]?.title}</span>
        </div>
        {ev?.type === 'locate' && <div className="task-q" data-testid="stage-question">{revealed ? 'Deine Strecke' : 'Wo bist du jetzt? Tippe auf die Karte.'}</div>}
      </div>
      {ev?.type !== 'locate' && (
        <div className="text-stage">
          {variant !== 'hard' && log.length > 0 && (
            <ol className="drive-log">
              {log.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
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
              <StreetAnswer help={variant === 'hard' ? 'frei' : 'eingabe'} correct={[ev.correct]} options={[]} names={names} onAnswer={(ok, g) => answer(`strasse${ev.at}`, ok ? 1 : 0, ok ? `Richtig, du bist auf der ${ev.correct}.` : `${g ? `„${g}“ stimmt nicht. ` : ''}Du bist auf der ${ev.correct}.`, 'zusammenhang')} />
            </>
          )}
          {ev?.type === 'ask-dir' && !fb && (
            <>
              <div className="drive-card">In welche Himmelsrichtung fährst du gerade?</div>
              <CompassAnswer onAnswer={(deg) => answer('richtung', compassScore(deg, ev.deg), `Du fährst Richtung ${compassName(ev.deg)}.`, 'richtung-falsch')} />
            </>
          )}
          {fb && (
            <div className={`sheet static tone-${fb.ok ? 'ok' : 'bad'}`} data-testid="stage-feedback">
              <p>{fb.text}</p>
              <button type="button" className="btn primary block" onClick={advance} autoFocus data-testid="stage-next">
                Weiterfahren
              </button>
            </div>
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
                handle?.fit([...geom, pt], { padding: 40, maxZoom: 16, sheet: true });
                setRevealed(true);
                answer('position', scoreFromDistance(d, 120), `Dein Tipp liegt ${formatDistance(d)} vom Endpunkt entfernt (${track.endStreet}).`, 'position-falsch');
              }, () => handle?.clear('end'));
            }}
          />
          {!revealed && <UndoBar ctl={tapCtl} />}
          {fb && (
            <div className={`sheet tone-${fb.ok ? 'ok' : 'bad'}`} data-testid="stage-feedback">
              <p>{fb.text}</p>
              <p className="muted small">Strecke: {track.startLabel} → {[...new Set(track.maneuvers.map((m) => m.toStreet))].join(' → ')}</p>
              <button type="button" className="btn primary block" onClick={finish} data-testid="stage-next">
                Abschließen
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
