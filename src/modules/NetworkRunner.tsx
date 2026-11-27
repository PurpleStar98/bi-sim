import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { bboxOf, formatDistance, haversine, type LngLat } from '../geo/geo';
import { scoreFromDistance } from '../learning/quiz';
import { scoreNames } from '../learning/names';
import { recordAnswer } from '../learning/service';
import { useSessionLog, type RunSummary } from '../learning/session';
import { MapView, type MapHandle } from '../map/MapView';
import { useOrientation } from '../map/useOrientation';
import { errorTypeFor, scoreMulti, TASK_LABEL, type NetworkTask } from '../tasks/networkTasks';
import { useSettings } from '../settings/settings';
import { OrientationBar } from '../components/ui';
import { NameInput } from '../components/NameInput';
import { UndoBar, useDelayedCommit } from '../components/UndoBar';
import { useKnownLabels } from '../map/useKnownLabels';

interface Props {
  ds: Dataset;
  tasks: NetworkTask[];
  onDone: (s: RunSummary) => void;
  embedded?: boolean;
  area?: AreaFilter | null;
}

interface Result {
  score: number;
  chosen?: number;
  dist?: number;
  nameResults?: { name: string; ok: boolean; input: string }[];
}

export function NetworkRunner({ ds, tasks, onDone, embedded, area }: Props) {
  const { settings, update } = useSettings();
  const [idx, setIdx] = useState(0);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [inputs, setInputs] = useState<string[]>([]);
  const [multi, setMulti] = useState<Set<number>>(new Set());
  const [pendingChoice, setPendingChoice] = useState<number | null>(null);
  const pendingCtl = useDelayedCommit();
  const task = tasks[idx];
  // bekannte Straßen beschriften – außer den Straßen, um die es in der Aufgabe geht
  const exclude = useMemo(() => new Set(task ? [...task.revealStreets, ...task.focusStreets, ...(task.subject ?? []), ...('options' in task ? task.options.flatMap((o) => o.streets ?? []) : [])] : []), [task]);
  const labels = useKnownLabels(ds, exclude);
  // Luftbild standardmäßig bei Aufgaben an einer Kreuzung
  const [imagery, setImagery] = useState(settings.imagery);
  const results = useRef<RunSummary['results']>([]);
  const t0 = useRef(performance.now());
  const session = useSessionLog('kreuzung');
  const orient = useOrientation(handle, null);
  const allNames = useMemo(() => [...new Set(ds.streets.map((s) => s.name))].sort((a, b) => a.localeCompare(b, 'de')), [ds]);

  // Eingaben nur bei neuer Aufgabe zurücksetzen (nicht, wenn die Karte nachträglich fertig lädt)
  useEffect(() => {
    if (!task) return;
    setImagery(settings.imagery);
    setInputs(task.mode === 'name' ? task.names.map(() => '') : []);
    setMulti(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task]);

  // Frage darstellen
  useEffect(() => {
    if (!handle || !task) return;
    handle.clear();
    t0.current = performance.now();
    if (task.mode === 'name') {
      if (task.highlight) handle.setLines('focus', [{ coords: [task.highlight], color: '#ff7a1a', width: 7, casing: true }]);
      else handle.setPoints('focus', [{ p: task.focusPoint!, color: '#ff7a1a', radius: 8 }]);
      handle.map.jumpTo({ center: task.focusPoint!, zoom: 17.7 });
    } else if (task.focusPoint) {
      handle.setPoints('focus', [{ p: task.focusPoint, color: '#ff7a1a', radius: 10 }]);
      handle.map.jumpTo({ center: task.focusPoint, zoom: 17.4 });
    } else if (task.focusStreets.length) {
      const lines = task.focusStreets.flatMap((s) => ds.streetLines(ds.streets[s]));
      handle.setLines('focus', [{ coords: lines, color: '#e8590c', width: 6, casing: true }]);
      handle.fit(lines.flat(), { padding: 80, maxZoom: 16, duration: 0 });
    } else if (task.mode === 'tap') {
      const s = task.revealStreets.map((i) => ds.streets[i]);
      const d = s[0]?.d[0]?.n ? ds.districts.find((x) => x.name === s[0].d[0].n) : null;
      handle.fit(area ? area.bbox : d ? d.bbox : ds.meta.bbox, { padding: 20, duration: 0 });
    } else {
      handle.fit(area ? area.bbox : ds.meta.bbox, { padding: 20, duration: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, task, ds]);

  const reveal = useCallback(
    (chosen?: number, tap?: LngLat) => {
      if (!handle || !task) return;
      const streets = [...new Set(task.revealStreets)];
      const correctSet = new Set(task.mode === 'choice' || task.mode === 'multi' ? task.options.filter((o) => o.correct).flatMap((o) => o.streets ?? []) : task.revealStreets);
      const chosenSet = new Set(task.mode === 'choice' && chosen !== undefined ? (task.options[chosen].streets ?? []) : task.mode === 'multi' ? task.options.filter((o, i) => multi.has(i) && !o.correct).flatMap((o) => o.streets ?? []) : []);
      const lines = streets.map((i) => ({
        coords: ds.streetLines(ds.streets[i]),
        color: correctSet.has(i) ? '#2f9e44' : chosenSet.has(i) ? '#e03131' : task.focusStreets.includes(i) ? '#e8590c' : '#868e96',
        width: correctSet.has(i) || task.focusStreets.includes(i) ? 6 : 4,
        casing: true,
      }));
      handle.setLines('reveal', lines);
      // Schnittpunkte der gezeigten Straßen deutlich markieren
      const set = new Set(streets);
      const cross = ds.intersections.filter((it) => it.s.filter((x) => set.has(x)).length >= 2).slice(0, 60);
      handle.setPoints('cross', cross.map((it) => ({ p: ds.nodes[it.n], color: '#ffd43b', radius: 8, stroke: '#1b1f24' })));
      // Beschriftung nahe der Kreuzung (bei Kreuzungsaufgaben) bzw. am Straßenmittelpunkt
      const labelPoint = (i: number): LngLat => {
        if (task.focusPoint) {
          const arm = ds.adj[ds.intersections.find((x) => x.id === task.key.split(':')[1])?.n ?? -1]?.map((e) => ds.edges[e]).find((e) => e.street === i);
          if (arm) return arm.coords[Math.min(arm.coords.length - 1, Math.max(1, Math.floor(arm.coords.length / 3)))];
        }
        return ds.streets[i].c;
      };
      handle.setLabels('reveal', streets.map((i) => ({ p: labelPoint(i), text: ds.streets[i].name, tone: correctSet.has(i) ? 'ok' : chosenSet.has(i) ? 'bad' : 'neutral' })));
      if (task.mode === 'name') return; // Ausschnitt beibehalten (nah an der Kreuzung)
      const pts: LngLat[] = lines.flatMap((l) => l.coords.flat());
      if (task.mode === 'tap') {
        handle.setPoints('targets', task.targets.map((p) => ({ p, color: '#2f9e44', radius: 9 })));
        if (tap) {
          handle.setPoints('tap', [{ p: tap, color: '#e8590c', radius: 7 }]);
          pts.push(tap);
        }
      }
      if (task.focusPoint) pts.push(task.focusPoint);
      handle.fit(bboxOf(pts), { padding: 40, maxZoom: 16, sheet: true });
    },
    [handle, task, ds, multi],
  );

  const answer = async (r: Result, tap?: LngLat) => {
    if (!task || result) return;
    const ms = performance.now() - t0.current;
    await recordAnswer({ id: task.key, kind: task.kind, ref: task.key, label: task.label, district: task.district, module: 'kreuzung', score: r.score, ms, slowMs: task.mode === 'name' ? 40000 : 20000, errorType: r.score < 0.5 ? errorTypeFor(task.type) : undefined, detail: { type: task.type }, streets: (task.subject ?? (task.mode === 'choice' ? [task.revealStreets[0], ...task.options.filter((o) => o.correct).flatMap((o) => o.streets ?? [])] : task.revealStreets)).map((i) => ds.streets[i].id) });
    session.log(r.score, ms);
    results.current.push({ label: task.label, score: r.score, detail: TASK_LABEL[task.type] });
    setResult(r);
    reveal(r.chosen, tap);
  };

  const onTap = (p: LngLat, mpp: number) => {
    if (!task || task.mode !== 'tap' || result) return;
    const d = Math.min(...task.targets.map((t) => haversine(t, p)));
    const tol = Math.max(40, Math.min(90, mpp * 12));
    handle?.setPoints('tap-pending', [{ p, color: '#fd7e14', radius: 9 }]);
    pendingCtl.schedule('Stelle markiert', () => {
      handle?.clear('tap-pending');
      answer({ score: scoreFromDistance(d, tol), dist: d }, p);
    }, () => handle?.clear('tap-pending'));
  };
  const chooseOption = (i: number, score: number) => {
    setPendingChoice(i);
    pendingCtl.schedule('Antwort gewählt', () => {
      setPendingChoice(null);
      answer({ score, chosen: i });
    }, () => setPendingChoice(null));
  };

  const submitNames = () => {
    if (!task || task.mode !== 'name') return;
    const { score, correct } = scoreNames(inputs, task.names);
    // welche Eingabe gehörte zu welchem Namen? (für die Anzeige)
    answer({ score, nameResults: task.names.map((n, i) => ({ name: n, ok: correct[i], input: '' })) });
  };

  const next = async () => {
    setResult(null);
    if (idx + 1 >= tasks.length) {
      await session.finish();
      const r = results.current;
      onDone({ count: r.length, avgScore: r.reduce((a, b) => a + b.score, 0) / Math.max(1, r.length), results: r });
    } else setIdx(idx + 1);
  };

  if (!task) return <p className="muted">Für diese Auswahl konnten keine eindeutigen Aufgaben erzeugt werden.</p>;
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <div className="task-bar">
        <div className="task-meta">
          <span className="pill">
            {idx + 1} / {tasks.length}
          </span>
          <span className="muted small">{TASK_LABEL[task.type]}</span>
        </div>
        <div className="task-q" data-testid="net-question">
          {task.question}
        </div>
        {task.hint && !result && <div className="task-hint">{task.hint}</div>}
      </div>
      <MapView ds={ds} onReady={setHandle} onClick={onTap} allowRotate={orient.allowRotate} className="trainer-map" imagery={imagery} showDistricts={!imagery} streetLabels={result ? undefined : labels}>
        <OrientationBar mode={orient.mode} onMode={orient.setMode} headingAvailable={false} onRotate={orient.rotate} imagery={imagery} onImagery={(v) => { setImagery(v); update({ imagery: v }); }} />
      </MapView>
      {!result && task.mode === 'tap' && <UndoBar ctl={pendingCtl} />}
      {task.mode === 'choice' && !result && (
        <div className="choices" role="group" aria-label="Antwortmöglichkeiten">
          <UndoBar ctl={pendingCtl} inline />
          {task.options.map((o, i) => (
            <button key={o.label} type="button" className={`btn choice ${pendingChoice === i ? 'pending' : ''}`} onClick={() => chooseOption(i, o.correct ? 1 : 0)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
      {task.mode === 'multi' && !result && (
        <div className="choices multi" role="group" aria-label="Mehrfachauswahl">
          {task.options.map((o, i) => (
            <button key={o.label} type="button" className={`btn choice ${multi.has(i) ? 'selected' : ''}`} aria-pressed={multi.has(i)} onClick={() => setMulti((cur) => { const n = new Set(cur); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
              {multi.has(i) ? '☑ ' : '☐ '}
              {o.label}
            </button>
          ))}
          <button type="button" className="btn primary multi-submit" disabled={!multi.size} onClick={() => answer({ score: scoreMulti(task.options, multi) })} data-testid="multi-submit">
            Prüfen
          </button>
        </div>
      )}
      {task.mode === 'name' && !result && (
        <form
          className="sheet name-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitNames();
          }}
        >
          {inputs.map((v, i) => (
            <NameInput key={`${idx}-${i}`} value={v} names={allNames} placeholder={task.names.length > 1 ? `Straße ${i + 1}` : 'Straßenname'} onChange={(x) => setInputs((cur) => cur.map((c, k) => (k === i ? x : c)))} autoFocus={i === 0} testId={`name-input-${i}`} />
          ))}
          <div className="row">
            <button type="submit" className="btn primary grow" data-testid="name-submit" disabled={inputs.every((x) => !x.trim())}>
              Prüfen
            </button>
            <button type="button" className="btn" onClick={() => answer({ score: 0, nameResults: task.names.map((n) => ({ name: n, ok: false, input: '' })) })}>
              Weiß nicht
            </button>
          </div>
        </form>
      )}
      {result && (
        <div className={`sheet tone-${result.score >= 0.75 ? 'ok' : result.score >= 0.4 ? 'warn' : 'bad'}`} data-testid="net-feedback">
          <div className="sheet-head">
            <strong>{result.score >= 0.99 ? 'Richtig' : result.score >= 0.4 ? 'Teilweise richtig' : 'Leider falsch'}</strong>
            {result.dist !== undefined && <span>{formatDistance(result.dist)} entfernt</span>}
            {result.nameResults && (
              <span>
                {result.nameResults.filter((r) => r.ok).length}/{result.nameResults.length}
              </span>
            )}
          </div>
          {task.mode === 'choice' && (
            <p>
              Richtig: <strong>{task.options.find((o) => o.correct)?.label}</strong>
            </p>
          )}
          {task.mode === 'multi' && (
            <ul className="feedback-list">
              {task.options.map((o, i) => (
                <li key={o.label} className={o.correct === multi.has(i) ? 'tone-text-ok' : 'tone-text-bad'}>
                  {o.correct ? '✓' : '✗'} {o.label} {o.correct ? '(gehört dazu)' : '(gehört nicht dazu)'}
                  {o.correct !== multi.has(i) ? (multi.has(i) ? ' – fälschlich gewählt' : ' – übersehen') : ''}
                </li>
              ))}
            </ul>
          )}
          {result.nameResults && (
            <ul className="feedback-list">
              {result.nameResults.map((r) => (
                <li key={r.name} className={r.ok ? 'tone-text-ok' : 'tone-text-bad'}>
                  {r.ok ? '✓' : '✗'} {r.name}
                </li>
              ))}
            </ul>
          )}
          <p className="muted">{task.explain}</p>
          <button type="button" className="btn primary block" onClick={next} autoFocus data-testid="net-next">
            {idx + 1 >= tasks.length ? 'Auswertung' : 'Nächste Aufgabe'}
          </button>
        </div>
      )}
    </div>
  );
}
