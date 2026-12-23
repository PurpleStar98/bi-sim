import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { bboxOf, formatDistance, haversine, type LngLat } from '../geo/geo';
import { scoreFromDistance } from '../learning/quiz';
import { namesMatch, scoreNames } from '../learning/names';
import { useSessionLog, type RunSummary } from '../learning/session';
import { compareNames, comparisonText, locateInput, type NameComparison } from '../learning/streetMatch';
import { tipsEliminate, tipsLocate, tipsNameIntersection, tipsNameStreet, type Tip } from '../learning/tips';
import { MapView, type MapHandle } from '../map/MapView';
import { drawNameComparison, drawTips } from '../map/overlays';
import { useOrientation } from '../map/useOrientation';
import { errorTypeFor, scoreMulti, TASK_LABEL, type NetworkTask } from '../tasks/networkTasks';
import { useSettings } from '../settings/settings';
import { InfoPanel } from '../components/InfoPanel';
import { Hint, OrientationBar } from '../components/ui';
import { NextButton } from '../components/NextButton';
import { NameInput } from '../components/NameInput';
import { choiceLenClass, UndoBar, useDelayedCommit } from '../components/UndoBar';
import { makeTipsCtl, TipButton, TipList } from '../components/Tips';
import { SubtaskNav, toneOfScore, useAnswerSaver, useSeries, type SaveFields, type SubStatus } from '../components/SubtaskNav';
import { logError } from '../storage/errorLog';
import { useAnswerKey, useStepState } from '../components/StepMemory';
import { DontKnow, type GiveUp } from '../components/DontKnow';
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
  raw: number;
  chosen?: number;
  dist?: number;
  nameResults?: { name: string; ok: boolean }[];
  /** falsch eingegebene Namen: eindeutig zugeordnet (Karte) oder transparent nicht zuordenbar */
  wrongInputs?: { input: string; text: string }[];
  cmps?: NameComparison[];
  wrongStreets?: number[];
  giveUp?: GiveUp;
}
interface Entry extends SaveFields {
  chosen?: number;
  multi?: number[];
  inputs?: string[];
  tap?: LngLat;
  mpp?: number;
  ms?: number;
  tipsN?: number;
  /** Wiederholung einer als unbekannt markierten Aufgabe */
  retry?: boolean;
  /** per langem Druck auf „Tipp“ als unbekannt markiert */
  marked?: boolean;
  res?: Result;
}

function tipsFor(ds: Dataset, task: NetworkTask, area?: AreaFilter | null): Tip[] {
  if (task.mode === 'choice') return tipsEliminate(task.options, task.key);
  if (task.mode === 'multi') return tipsEliminate(task.options, task.key, 0.1).map((t) => ({ ...t, text: t.text.replace('falsche Antwort wurde ausgeblendet', 'nicht zutreffende Straße wurde ausgeblendet') }));
  if (task.mode === 'tap') return task.targets[0] ? tipsLocate(ds, task.targets[0], task.key) : [];
  if (task.names.length === 1) {
    const st = task.revealStreets.map((i) => ds.streets[i]).find((s) => s.name === task.names[0]);
    const others = task.revealStreets.map((i) => ds.streets[i].name).filter((n) => n !== task.names[0]);
    return st ? tipsNameStreet(ds, st, { at: task.focusPoint, exclude: others, area }) : [];
  }
  return task.focusPoint ? tipsNameIntersection(ds, task.names, task.focusPoint) : [];
}

export function NetworkRunner({ ds, tasks, onDone, embedded, area }: Props) {
  const { settings, update } = useSettings();
  const [mode] = useStepState('mode', settings.seriesFeedback);
  const answerKey = useAnswerKey();
  const series = useSeries<Entry>(tasks.length, mode);
  const { idx, entries } = series;
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [pendingChoice, setPendingChoice] = useState<number | null>(null);
  const pendingCtl = useDelayedCommit();
  const saveAnswer = useAnswerSaver(series);
  const task = tasks[series.baseOf(idx)];
  const entry = entries[idx] ?? {};
  const res = entry.res;
  const locked = !!res || series.evaluated;
  const exclude = useMemo(() => new Set(task ? [...task.revealStreets, ...task.focusStreets, ...(task.subject ?? []), ...('options' in task ? task.options.flatMap((o) => o.streets ?? []) : [])] : []), [task]);
  const labels = useKnownLabels(ds, exclude);
  const [imagery, setImagery] = useState(settings.imagery);
  const shownAt = useRef<number[]>([]);
  const evaluating = useRef(new Set<number>());
  const done = useRef(false);
  const session = useSessionLog('kreuzung');
  const orient = useOrientation(handle, null);
  const allNames = useMemo(() => [...new Set(ds.streets.map((s) => s.name))].sort((a, b) => a.localeCompare(b, 'de')), [ds]);
  const tipList = useMemo(() => (task && settings.tipsEnabled ? tipsFor(ds, task, area) : []), [ds, task, settings.tipsEnabled, area]);
  const tips = makeTipsCtl(tipList, entry.tipsN ?? 0, (n) => series.patch(idx, { tipsN: n }), locked);
  const removed = new Set(tips.used.flatMap((t) => t.removeOptions ?? []));
  const inputs = entry.inputs ?? (task?.mode === 'name' ? task.names.map(() => '') : []);
  const multi = new Set(entry.multi ?? []);

  useEffect(() => {
    if (shownAt.current[idx] === undefined) shownAt.current[idx] = performance.now();
    setImagery(settings.imagery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx]);

  // Frage darstellen
  const drawQuestion = useCallback(() => {
    if (!handle || !task) return;
    handle.clear();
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
  }, [handle, task, ds, area]);

  const reveal = useCallback(
    (r: Result, e: Entry) => {
      if (!handle || !task) return;
      handle.clear();
      const streets = [...new Set(task.revealStreets)];
      const chosenM = new Set(e.multi ?? []);
      const correctSet = new Set(task.mode === 'choice' || task.mode === 'multi' ? task.options.filter((o) => o.correct).flatMap((o) => o.streets ?? []) : task.revealStreets);
      const chosenSet = new Set(task.mode === 'choice' && r.chosen !== undefined ? (task.options[r.chosen].streets ?? []) : task.mode === 'multi' ? task.options.filter((o, i) => chosenM.has(i) && !o.correct).flatMap((o) => o.streets ?? []) : []);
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
      const labelPoint = (i: number): LngLat => {
        if (task.focusPoint) {
          const arm = ds.adj[ds.intersections.find((x) => x.id === task.key.split(':')[1])?.n ?? -1]?.map((ed) => ds.edges[ed]).find((ed) => ed.street === i);
          if (arm) return arm.coords[Math.min(arm.coords.length - 1, Math.max(1, Math.floor(arm.coords.length / 3)))];
        }
        return ds.streets[i].c;
      };
      handle.setLabels('reveal', streets.map((i) => ({ p: labelPoint(i), text: ds.streets[i].name, tone: correctSet.has(i) ? 'ok' : chosenSet.has(i) ? 'bad' : 'neutral' })));
      const pts: LngLat[] = lines.flatMap((l) => l.coords.flat());
      // falsch eingegebener Name: eigene Antwort (rot gestrichelt) neben der Lösung, gemeinsamer Ausschnitt
      if (r.cmps?.length) {
        drawNameComparison(handle, ds, r.cmps, task.focusPoint ? [task.focusPoint] : []);
        return;
      }
      if (r.wrongStreets?.length) {
        handle.setLines('wrong-in', [{ coords: r.wrongStreets.flatMap((i) => ds.streetLines(ds.streets[i])), color: '#e03131', width: 5, dash: [2, 1.2], casing: true }]);
        handle.setLabels('wrong-in', r.wrongStreets.map((i) => ({ p: ds.streets[i].c, text: `deine Antwort: ${ds.streets[i].name}`, tone: 'bad' as const })));
        pts.push(...r.wrongStreets.flatMap((i) => ds.streetLines(ds.streets[i]).flat()));
      } else if (task.mode === 'name') return; // Ausschnitt beibehalten (nah an der Kreuzung)
      if (task.mode === 'tap') {
        handle.setPoints('targets', task.targets.map((p) => ({ p, color: '#2f9e44', radius: 9 })));
        if (e.tap) {
          handle.setPoints('tap', [{ p: e.tap, color: '#e8590c', radius: 7 }]);
          pts.push(e.tap);
        }
      }
      if (task.focusPoint) pts.push(task.focusPoint);
      handle.fit(bboxOf(pts), { padding: 40, maxZoom: 16, sheet: true });
    },
    [handle, task, ds],
  );

  // Darstellung je Unteraufgabe (auch beim Zurückblättern)
  const resKey = res ? 1 : 0;
  useEffect(() => {
    if (!handle || !task) return;
    if (res) reveal(res, entry);
    else {
      drawQuestion();
      if (entry.tap) handle.setPoints('answer', [{ p: entry.tap, color: '#1c7ed6', radius: 8 }]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, idx, resKey]);

  useEffect(() => {
    if (!handle || res) return;
    drawTips(handle, ds, tips.used);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, idx, tips.n, resKey]);

  /** Bewertung einer Unteraufgabe aus der gespeicherten Antwort */
  const scoreEntry = (t: NetworkTask, e: Entry, giveUp?: GiveUp): Omit<Result, 'raw'> => {
    if (giveUp) return { score: 0, giveUp, nameResults: t.mode === 'name' ? t.names.map((n) => ({ name: n, ok: false })) : undefined };
    if (t.mode === 'choice') return { score: e.chosen !== undefined && t.options[e.chosen]?.correct ? 1 : 0, chosen: e.chosen };
    if (t.mode === 'multi') return { score: scoreMulti(t.options, new Set(e.multi ?? [])) };
    if (t.mode === 'tap') {
      if (!e.tap) return { score: 0 };
      const d = Math.min(...t.targets.map((x) => haversine(x, e.tap!)));
      const tol = Math.max(40, Math.min(90, (e.mpp ?? 3) * 12));
      return { score: scoreFromDistance(d, tol), dist: d };
    }
    const ins = e.inputs ?? [];
    const { score, correct } = scoreNames(ins, t.names);
    const nameResults = t.names.map((n, i) => ({ name: n, ok: correct[i] }));
    // Eingaben, die zu keinem gesuchten Namen passen: – falls eindeutig zuordenbar – auf der Karte zeigen
    const wrong = ins.map((x) => x.trim()).filter((x) => x && !t.names.some((n) => namesMatch(x, n)));
    const wrongInputs: { input: string; text: string }[] = [];
    const cmps: NameComparison[] = [];
    const wrongStreets: number[] = [];
    if (t.names.length === 1) {
      const st = t.revealStreets.map((i) => ds.streets[i]).find((s) => s.name === t.names[0]);
      for (const w of wrong) {
        if (!st) break;
        const c = compareNames(ds, w, st);
        wrongInputs.push({ input: w, text: comparisonText(ds, c, formatDistance) });
        if (c.shown) cmps.push(c);
      }
    } else {
      for (const w of wrong) {
        const l = t.focusPoint ? locateInput(ds, w, t.focusPoint) : null;
        if (l?.shown) {
          wrongStreets.push(l.shown.idx);
          wrongInputs.push({ input: w, text: `„${l.shown.name}“ liegt ca. ${formatDistance(l.dist!)} von dieser Kreuzung entfernt.` });
        } else wrongInputs.push({ input: w, text: l?.resolution.status === 'ambiguous' ? `„${w}“ passt zu mehreren Straßennamen – keine eindeutige Zuordnung, daher keine Kartenanzeige.` : `„${w}“ konnte keiner Bielefelder Straße eindeutig zugeordnet werden – daher keine Kartenanzeige.` });
      }
    }
    return { score, nameResults, wrongInputs, cmps, wrongStreets };
  };

  /**
   * Eine Aufgabe werten (genau einmal). Rückmeldung sofort, Speichern im Hintergrund (Wiederholung,
   * Antwortschlüssel) – die Aufgabe kann nicht mehr „hängen bleiben“, wenn das Speichern stockt.
   */
  const evaluate = (i: number, e: Entry, giveUp?: GiveUp) => {
    const t = tasks[series.baseOf(i)];
    if (!t || entries[i]?.res || evaluating.current.has(i)) return;
    evaluating.current.add(i);
    try {
    const base = scoreEntry(t, e, giveUp);
    const tc = makeTipsCtl(settings.tipsEnabled ? tipsFor(ds, t, area) : [], e.tipsN ?? 0, () => {});
    const final = tc.apply(base.score);
    const ms = e.ms ?? performance.now() - (shownAt.current[i] ?? performance.now());
    series.patch(i, { ...e, res: { ...base, score: final, raw: base.score } });
    session.log(final, ms);
    saveAnswer(i, {
      id: t.key, kind: t.kind, ref: t.key, label: t.label, district: t.district, module: 'kreuzung', score: final, dedupeKey: answerKey(`q${i}`), ms, slowMs: t.mode === 'name' ? 40000 : 20000,
      errorType: final < 0.5 ? (giveUp ?? errorTypeFor(t.type)) : undefined,
      detail: { type: t.type, ...tc.detail(base.score), ...(giveUp ? { giveUp } : {}), ...(e.marked ? { marked: 'lang' } : {}), ...(entries[i]?.retry ? { retry: true } : {}) },
      streets: (t.subject ?? (t.mode === 'choice' ? [t.revealStreets[0], ...t.options.filter((o) => o.correct).flatMap((o) => o.streets ?? [])] : t.revealStreets)).map((k) => ds.streets[k].id),
    });
    } catch (err) {
      evaluating.current.delete(i);
      logError('Kreuzungen & Netz: Antwort auswerten', err);
    }
  };

  // Wiederaufnahme: eine gewählte, aber noch nicht gewertete Antwort (Unterbrechung genau dazwischen) abschließen –
  // dank Antwortschlüssel ohne doppeltes Lernereignis
  useEffect(() => {
    if (mode !== 'sofort') return;
    entries.forEach((e, i) => {
      // Auswahl und Kartenstelle werden erst beim Übernehmen gesetzt (Namen/Mehrfachauswahl schon beim Tippen –
      // dort bleibt die Eingabe erhalten und wird mit „Prüfen“ gewertet)
      if (!e?.res && (e?.chosen !== undefined || e?.tap)) evaluate(i, e);
    });
    // nur beim Start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Antwort übernehmen: sofort werten (Modus „sofort“) oder nur merken (Modus „ende“) */
  const commit = (i: number, p: Partial<Entry>) => {
    const e: Entry = { ...entries[i], ...p, ms: entries[i]?.ms ?? performance.now() - (shownAt.current[i] ?? performance.now()) };
    series.patch(i, e);
    if (mode === 'sofort') evaluate(i, e);
  };

  const onTap = (p: LngLat, mpp: number) => {
    if (!task || task.mode !== 'tap' || locked) return;
    handle?.setPoints('tap-pending', [{ p, color: '#fd7e14', radius: 9 }]);
    const i = idx;
    pendingCtl.schedule('Stelle markiert', () => {
      handle?.clear('tap-pending');
      if (mode === 'ende') handle?.setPoints('answer', [{ p, color: '#1c7ed6', radius: 8 }]);
      commit(i, { tap: p, mpp });
    }, () => handle?.clear('tap-pending'));
  };
  const chooseOption = (i: number) => {
    if (mode === 'ende') {
      commit(idx, { chosen: i });
      return;
    }
    setPendingChoice(i);
    const k = idx;
    pendingCtl.schedule('Antwort gewählt', () => {
      setPendingChoice(null);
      commit(k, { chosen: i });
    }, () => setPendingChoice(null));
  };

  /** Tipp lange gedrückt: Aufgabe als unbekannt markieren, Lösung zeigen, nach einigen Aufgaben erneut stellen */
  const markUnknown = () => {
    if (!task || locked) return;
    if (pendingCtl.isPending) pendingCtl.cancel();
    const i = idx;
    evaluate(i, { ...entry, marked: true }, 'unbekannt');
    const p = series.requeue(i);
    if (p !== null) series.patch(p, { retry: true });
  };

  const finish = async () => {
    if (done.current) return;
    done.current = true;
    await session.finish();
    const r = Array.from({ length: series.n }, (_, i) => ({ t: tasks[series.baseOf(i)], r: entries[i]?.res })).filter((x) => x.t && x.r);
    const results = r.map(({ t, r: rr }) => ({ label: t.label, score: rr!.score, detail: TASK_LABEL[t.type] }));
    onDone({ count: results.length, avgScore: results.reduce((a, b) => a + b.score, 0) / Math.max(1, results.length), results });
  };
  const evaluateAll = async () => {
    for (let i = 0; i <= series.frontier; i++) await evaluate(i, entries[i] ?? {});
    series.setEvaluated(true);
    series.go(0);
  };
  const next = () => {
    if (series.isLast) {
      if (mode === 'sofort' || series.evaluated) finish();
      return;
    }
    series.advance();
  };

  if (!task) return <p className="muted">Für diese Auswahl konnten keine eindeutigen Aufgaben erzeugt werden.</p>;
  const status: SubStatus[] = Array.from({ length: series.n }, (_t, i) => {
    const e = entries[i];
    if (e?.res) return toneOfScore(e.res.score);
    const has = e && (e.chosen !== undefined || e.tap || (e.multi && e.multi.length) || (e.inputs && e.inputs.some((x) => x.trim())));
    return has ? 'answered' : 'open';
  });
  const reviewing = mode === 'sofort' && idx < series.frontier;
  const answeredCount = status.filter((s) => s !== 'open').length;
  const showChoiceSel = mode === 'ende' ? entry.chosen : pendingChoice;
  const multiFeedback = new Set(entry.multi ?? []);
  const verdict = res ? (res.giveUp ? (res.giveUp === 'unbekannt' ? (entry.marked ? 'Als unbekannt markiert – das ist die Lösung' : 'Unbekannt – das ist die Lösung') : 'Nicht abrufbar – das ist die Lösung') : res.score >= 0.99 ? 'Richtig' : res.score >= 0.4 ? 'Teilweise richtig' : 'Leider falsch') : '';
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title={`${idx + 1}/${series.n}`}
        summary={task.question}
        className="task-bar"
        head={
          <div className="task-meta">
            <span className="pill">
              {idx + 1} / {series.n}
            </span>
            <span className="muted small">{TASK_LABEL[task.type]}</span>
            <span className="grow" />
            {!locked && <TipButton ctl={tips} onLongPress={markUnknown} />}
          </div>
        }
      >
        <SubtaskNav count={series.n} current={idx} frontier={series.frontier} status={status} onGo={series.go} />
        <div className="task-q" data-testid="net-question">
          {task.question}
          {entry.retry && !res && <span className="pill retry-pill" data-testid="retry-pill">Wiederholung</span>}
        </div>
        {task.hint && !res && <Hint>{task.hint}</Hint>}
        {mode === 'ende' && !series.evaluated && <div className="task-hint">Auswertung am Ende · {answeredCount}/{series.n} beantwortet – Antworten bis dahin änderbar.</div>}
        <TipList ctl={tips} />
      </InfoPanel>
      <MapView ds={ds} onReady={setHandle} onClick={onTap} allowRotate={orient.allowRotate} className="trainer-map" imagery={imagery} showDistricts={!imagery} streetLabels={res ? undefined : labels}>
        <OrientationBar imagery={imagery} onImagery={(v) => { setImagery(v); update({ imagery: v }); }} />
      </MapView>
      {!locked && task.mode === 'tap' && <UndoBar ctl={pendingCtl} />}
      {task.mode === 'choice' && !locked && (
        <div className={`choices ${choiceLenClass(task.options.map((o) => o.label))}`} role="group" aria-label="Antwortmöglichkeiten">
          <UndoBar ctl={pendingCtl} inline />
          {task.options.map((o, i) => (
            <button key={o.label} type="button" className={`btn choice ${showChoiceSel === i ? (mode === 'ende' ? 'selected' : 'pending') : ''} ${removed.has(i) ? 'removed' : ''}`} disabled={removed.has(i)} aria-pressed={mode === 'ende' ? entry.chosen === i : undefined} onClick={() => chooseOption(i)}>
              {o.label}
            </button>
          ))}
          {mode === 'ende' && !series.evaluated && <SeriesButtons isLast={series.isLast} answered={status[idx] === 'answered'} count={answeredCount} total={series.n} onNext={series.advance} onEvaluate={evaluateAll} />}
        </div>
      )}
      {task.mode === 'multi' && !locked && (
        <div className={`choices multi ${choiceLenClass(task.options.map((o) => o.label))}`} role="group" aria-label="Mehrfachauswahl">
          {task.options.map((o, i) => (
            <button
              key={o.label}
              type="button"
              className={`btn choice ${multi.has(i) ? 'selected' : ''} ${removed.has(i) ? 'removed' : ''}`}
              disabled={removed.has(i)}
              aria-pressed={multi.has(i)}
              onClick={() => {
                const n = new Set(multi);
                if (n.has(i)) n.delete(i);
                else n.add(i);
                series.patch(idx, { multi: [...n] });
              }}
            >
              {multi.has(i) ? '☑ ' : '☐ '}
              {o.label}
            </button>
          ))}
          {mode === 'sofort' ? (
            <button type="button" className="btn primary multi-submit" disabled={!multi.size} onClick={() => commit(idx, { multi: [...multi] })} data-testid="multi-submit">
              Prüfen
            </button>
          ) : (
            !series.evaluated && <SeriesButtons isLast={series.isLast} answered={multi.size > 0} count={answeredCount} total={series.n} onNext={series.advance} onEvaluate={evaluateAll} />
          )}
        </div>
      )}
      {task.mode === 'name' && !locked && (
        <form
          className="sheet name-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === 'sofort') commit(idx, { inputs });
            else if (!series.isLast) series.advance();
          }}
        >
          {inputs.map((v, i) => (
            <NameInput key={`${idx}-${i}`} value={v} names={allNames} placeholder={task.names.length > 1 ? `Straße ${i + 1}` : 'Straßenname'} onChange={(x) => series.patch(idx, { inputs: inputs.map((c, k) => (k === i ? x : c)) })} autoFocus={i === 0} testId={`name-input-${i}`} />
          ))}
          {mode === 'sofort' ? (
            <div className="row wrap">
              <button type="submit" className="btn primary grow" data-testid="name-submit" disabled={inputs.every((x) => !x.trim())}>
                Prüfen
              </button>
              <DontKnow onGiveUp={(g) => evaluate(idx, { ...entry, inputs }, g)} />
            </div>
          ) : (
            !series.evaluated && <SeriesButtons isLast={series.isLast} answered={inputs.some((x) => x.trim())} count={answeredCount} total={series.n} onNext={series.advance} onEvaluate={evaluateAll} />
          )}
        </form>
      )}
      {task.mode === 'tap' && !res && mode === 'ende' && !series.evaluated && !pendingCtl.isPending && (
        <div className="action-bar" data-testid="series-bar">
          <SeriesButtons isLast={series.isLast} answered={!!entry.tap} count={answeredCount} total={series.n} onNext={series.advance} onEvaluate={evaluateAll} />
        </div>
      )}
      {res && (
        <InfoPanel
          id="loesung"
          title="Lösung"
          summary={verdict}
          className={`sheet tone-${res.score >= 0.75 ? 'ok' : res.score >= 0.4 ? 'warn' : 'bad'}`}
          testId="net-feedback"
          head={
          <div className="sheet-head">
            <strong>{verdict}</strong>
            {res.dist !== undefined && <span>{formatDistance(res.dist)} entfernt</span>}
            {res.nameResults && (
              <span>
                {res.nameResults.filter((r) => r.ok).length}/{res.nameResults.length}
              </span>
            )}
          </div>
          }
          footer={
            reviewing ? (
              <button type="button" className="btn primary block" onClick={() => series.go(series.frontier)} data-testid="net-current">
                Zur aktuellen Aufgabe ({series.frontier + 1})
              </button>
            ) : (
              <NextButton key={idx} onNext={next} label={series.isLast ? 'Auswertung' : 'Nächste Aufgabe'} testId="net-next" auto={mode === 'sofort'} />
            )
          }
        >
          {task.mode === 'choice' && (
            <p>
              Richtig: <strong>{task.options.find((o) => o.correct)?.label}</strong>
              {res.chosen !== undefined && !task.options[res.chosen]?.correct && <span className="muted"> · deine Wahl: {task.options[res.chosen]?.label}</span>}
            </p>
          )}
          {task.mode === 'multi' && (
            <ul className="feedback-list">
              {task.options.map((o, i) => (
                <li key={o.label} className={o.correct === multiFeedback.has(i) ? 'tone-text-ok' : 'tone-text-bad'}>
                  {o.correct ? '✓' : '✗'} {o.label} {o.correct ? '(gehört dazu)' : '(gehört nicht dazu)'}
                  {o.correct !== multiFeedback.has(i) ? (multiFeedback.has(i) ? ' – fälschlich gewählt' : ' – übersehen') : ''}
                </li>
              ))}
            </ul>
          )}
          {res.nameResults && (
            <ul className="feedback-list">
              {res.nameResults.map((r) => (
                <li key={r.name} className={r.ok ? 'tone-text-ok' : 'tone-text-bad'}>
                  {r.ok ? '✓' : '✗'} {r.name}
                </li>
              ))}
              {res.wrongInputs?.map((w) => (
                <li key={w.input} className="note" data-testid="wrong-input">
                  {w.text}
                </li>
              ))}
            </ul>
          )}
          {res.score < res.raw && (
            <p className="muted small">
              Mit Tipp: {Math.round(res.raw * 100)} % → {Math.round(res.score * 100)} %
            </p>
          )}
          <p className="muted">{task.explain}</p>
        </InfoPanel>
      )}
    </div>
  );
}

/** Weiter/Auswerten im Modus „Auswertung am Ende“ */
function SeriesButtons({ isLast, answered, count, total, onNext, onEvaluate }: { isLast: boolean; answered: boolean; count: number; total: number; onNext: () => void; onEvaluate: () => void }) {
  return isLast ? (
    <button type="button" className="btn primary series-btn" onClick={onEvaluate} data-testid="series-evaluate">
      Serie auswerten ({count}/{total})
    </button>
  ) : (
    <button type="button" className="btn primary series-btn" onClick={onNext} data-testid="series-next">
      {answered ? 'Weiter' : 'Überspringen'} ›
    </button>
  );
}
