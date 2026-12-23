import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { formatDistance, type LngLat } from '../geo/geo';
import { ERROR_LABEL, hitTolerance, scoreStreetAnswer, type StreetAnswer } from '../learning/quiz';
import { streetItemId } from '../learning/service';
import { useSessionLog, type RunSummary } from '../learning/session';
import { statusOf, STATUS_LABEL, type LearnItem } from '../learning/srs';
import { tipsFindStreet } from '../learning/tips';
import { MapView, type MapHandle } from '../map/MapView';
import { drawTips } from '../map/overlays';
import { useOrientation } from '../map/useOrientation';
import { InfoPanel } from '../components/InfoPanel';
import { Countdown, Hint, OrientationBar } from '../components/ui';
import { NextButton } from '../components/NextButton';
import { UndoBar, useDelayedCommit } from '../components/UndoBar';
import { makeTipsCtl, TipButton, TipList } from '../components/Tips';
import { SubtaskNav, toneOfScore, useAnswerSaver, useSeries, type SaveFields, type SubStatus } from '../components/SubtaskNav';
import { logError } from '../storage/errorLog';
import { useAnswerKey, useStepState } from '../components/StepMemory';
import { useSettings } from '../settings/settings';
import { useKnownLabels } from '../map/useKnownLabels';

interface Props {
  ds: Dataset;
  streets: Street[];
  area?: AreaFilter | null;
  timeLimit?: number;
  onDone: (s: RunSummary) => void;
  embedded?: boolean;
  /** zusätzlich nicht beschriftete Straßen (z. B. die verwechselbaren Nachbarn) */
  hideLabels?: number[];
}

type Result = StreetAnswer & { tap: LngLat; timeout?: boolean; final: number; raw: number; unknown?: boolean };
interface Entry extends SaveFields {
  /** Lernstand nach dem Speichern (für die Anzeige „nächste Wiederholung“) */
  item?: LearnItem;
  tap?: LngLat;
  mpp?: number;
  ms?: number;
  timeout?: boolean;
  tipsN?: number;
  /** per langem Druck auf „Tipp“ als unbekannt markiert */
  unknown?: boolean;
  /** an dieser Stelle steht die Wiederholung einer als unbekannt markierten Straße */
  retry?: boolean;
  res?: Result;
}

/**
 * Straßenquiz als Serie. Modus „sofort“: Auflösung nach jedem Tipp. Modus „ende“: Antworten bleiben bis zur
 * Auswertung änderbar; jede Straße wird genau einmal gewertet (beim Auswerten), Zurückblättern erzeugt keine
 * neuen Lernereignisse.
 */
export function QuizRunner({ ds, streets, area, timeLimit = 0, onDone, embedded, hideLabels }: Props) {
  const { settings, update } = useSettings();
  const [mode] = useStepState('mode', settings.seriesFeedback);
  const answerKey = useAnswerKey();
  const series = useSeries<Entry>(streets.length, mode);
  const { idx, entries } = series;
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const shownAt = useRef<number[]>([]);
  const session = useSessionLog('quiz');
  const orient = useOrientation(handle, null);
  const street = streets[series.baseOf(idx)];
  const entry = entries[idx] ?? {};
  const undo = useDelayedCommit();
  const saveAnswer = useAnswerSaver(series);
  const done = useRef(false);
  const evaluating = useRef(new Set<number>());
  const labels = useKnownLabels(ds, street ? new Set([...(ds.byStreetName.get(street.name) ?? []).map((s) => s.idx), ...(hideLabels ?? [])]) : undefined);
  const known = useMemo(() => new Set(labels ?? []), [labels]);
  const tipList = useMemo(() => (street && settings.tipsEnabled ? tipsFindStreet(ds, street, { areaDistricts: area?.districts, known, area }) : []), [ds, street, area, known, settings.tipsEnabled]);
  const locked = !!entry.res || series.evaluated;
  const tips = makeTipsCtl(tipList, entry.tipsN ?? 0, (n) => series.patch(idx, { tipsN: n }), locked);

  const startView = useMemo(() => area?.bbox ?? ds.meta.bbox, [ds, area]);
  useEffect(() => {
    if (shownAt.current[idx] === undefined) shownAt.current[idx] = performance.now();
  }, [idx]);

  const drawReveal = useCallback(
    (s: Street, res: Result) => {
      if (!handle) return;
      const lines = ds.streetLines(s);
      handle.setLines('target', [{ coords: lines, color: '#2f9e44', width: 6, casing: true }]);
      const others = (ds.byStreetName.get(s.name) ?? []).filter((x) => x.idx !== s.idx);
      if (others.length) {
        handle.setLines('same', [{ coords: others.flatMap((x) => ds.streetLines(x)), color: '#7048e8', width: 5, dash: [2, 1.5], casing: true }]);
        handle.setLabels('same', others.map((x) => ({ p: x.c, text: `gleichnamig: ${x.name} (${ds.primaryDistrict(x) ?? '?'})`, tone: 'info' as const })));
      }
      if (!res.timeout) {
        handle.setLines('gap', [{ coords: [[res.tap, res.nearest]], color: '#e8590c', width: 2, dash: [2, 2] }]);
        handle.setPoints('tap', [{ p: res.tap, color: '#e8590c', radius: 7 }]);
      }
      handle.setLabels('lbl', [{ p: s.c, text: ds.streetLabel(s), tone: 'ok' }]);
      const pts: LngLat[] = lines.flat();
      if (!res.timeout) pts.push(res.tap);
      handle.fit(pts, { padding: 40, maxZoom: 16, sheet: true });
    },
    [ds, handle],
  );

  // Ansicht der aktuellen Unteraufgabe: Auflösung, eigene (noch änderbare) Antwort oder neue Frage
  const resKey = entry.res ? 1 : 0;
  useEffect(() => {
    if (!handle || !street) return;
    handle.clear();
    if (entry.res) drawReveal(street, entry.res);
    else {
      if (entry.tap) handle.setPoints('answer', [{ p: entry.tap, color: '#1c7ed6', radius: 8 }]);
      handle.fit(startView, { padding: 20, duration: 300 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, idx, resKey, startView]);

  useEffect(() => {
    if (!handle || entry.res) return;
    drawTips(handle, ds, tips.used);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, idx, tips.n, resKey]);

  /**
   * Eine Unteraufgabe werten (genau einmal je Straße). Die Rückmeldung erscheint sofort; gespeichert wird im
   * Hintergrund (mit Wiederholung und Antwortschlüssel) – ein langsames oder gestörtes Speichern hält die Aufgabe
   * nicht mehr fest.
   */
  const evaluate = (i: number, e: Entry): void => {
    const s = streets[series.baseOf(i)];
    if (!s || entries[i]?.res || evaluating.current.has(i)) return;
    evaluating.current.add(i);
    try {
      const ms = e.ms ?? 20000;
      const tol = hitTolerance(e.mpp ?? 3);
      const base: StreetAnswer & { tap: LngLat; timeout?: boolean; unknown?: boolean } = e.unknown
        ? { dist: Infinity, nearest: s.c, score: 0, grade: 'daneben', gradeLabel: 'Als unbekannt markiert – hier liegt die Straße', tap: s.c, timeout: true, unknown: true, errorType: 'unbekannt' }
        : e.tap
          ? { ...scoreStreetAnswer(ds, s, e.tap, tol), tap: e.tap }
          : { dist: Infinity, nearest: s.c, score: 0, grade: 'daneben', gradeLabel: e.timeout ? 'Zeit abgelaufen – nicht rechtzeitig beantwortet' : 'Nicht beantwortet', tap: s.c, timeout: true, errorType: e.timeout ? 'zeit' : 'ausgelassen' };
      const t = makeTipsCtl(settings.tipsEnabled ? tipsFindStreet(ds, s, { areaDistricts: area?.districts, known, area }) : [], e.tipsN ?? 0, () => {});
      const final = t.apply(base.score);
      series.patch(i, { ...(e.tap ? { tap: e.tap, mpp: e.mpp, ms } : {}), res: { ...base, final, raw: base.score } });
      session.log(final, ms);
      saveAnswer(
        i,
        {
          id: streetItemId(s.id), kind: 'street', ref: s.id, label: ds.streetLabel(s), district: ds.primaryDistrict(s) ?? undefined,
          module: 'quiz', score: final, dedupeKey: answerKey(`q${i}`), ms, slowMs: 20000, errorType: base.errorType, detail: { dist: Number.isFinite(base.dist) ? Math.round(base.dist) : null, ...t.detail(base.score), ...(e.unknown ? { giveUp: 'unbekannt', marked: 'lang' } : {}), ...(entries[i]?.retry ? { retry: true } : {}) },
        },
        (item) => ({ item }),
      );
    } catch (err) {
      evaluating.current.delete(i);
      logError('Straßenquiz: Antwort auswerten', err);
    }
  };

  const onMapTap = (p: LngLat, mpp: number) => {
    if (!street || locked) return;
    const ms = performance.now() - (shownAt.current[idx] ?? performance.now());
    handle?.setPoints('tap-pending', [{ p, color: '#fd7e14', radius: 9 }]);
    const i = idx;
    const cur = entry;
    undo.schedule(mode === 'ende' ? 'Antwort gesetzt' : 'Tipp gesetzt', () => {
      handle?.clear('tap-pending');
      // Antwortzeit: die erste Antwort zählt, spätere Änderungen verlängern sie nicht
      const e: Entry = { ...cur, tap: p, mpp, ms: cur.ms ?? ms };
      if (mode === 'sofort') evaluate(i, e);
      else {
        series.patch(i, { tap: p, mpp, ms: e.ms });
        handle?.setPoints('answer', [{ p, color: '#1c7ed6', radius: 8 }]);
      }
    }, () => handle?.clear('tap-pending'));
  };

  /** Tipp lange gedrückt: Straße als unbekannt markieren, Lösung zeigen, nach einigen Aufgaben erneut fragen */
  const markUnknown = () => {
    if (!street || locked) return;
    if (undo.isPending) undo.cancel();
    handle?.clear('tap-pending');
    const i = idx;
    const ms = performance.now() - (shownAt.current[i] ?? performance.now());
    evaluate(i, { ...entry, tap: undefined, unknown: true, ms: entry.ms ?? ms });
    const p = series.requeue(i);
    if (p !== null) series.patch(p, { retry: true });
  };

  const finish = async () => {
    if (done.current) return;
    done.current = true;
    await session.finish();
    const r = Array.from({ length: series.n }, (_, i) => ({ s: streets[series.baseOf(i)], res: entries[i]?.res })).filter((x) => x.s && x.res);
    const results = r.map(({ s, res }) => ({ label: ds.streetLabel(s), score: res!.final, detail: res!.timeout ? res!.gradeLabel : formatDistance(res!.dist) }));
    onDone({ count: results.length, avgScore: results.reduce((a, b) => a + b.score, 0) / Math.max(1, results.length), results });
  };

  /** Modus „ende“: alle Antworten werten (nicht erreichte Aufgaben bleiben ungewertet) */
  const evaluateAll = async () => {
    for (let i = 0; i < series.n; i++) if (i <= series.frontier) await evaluate(i, entries[i] ?? {});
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

  if (!street) return <p className="muted">Keine Straßen für diese Auswahl gefunden.</p>;
  const toneOf = (g: string) => (g === 'treffer' || g === 'sehr-nah' ? 'ok' : g === 'nah' || g === 'gegend' ? 'warn' : 'bad');
  const status: SubStatus[] = Array.from({ length: series.n }, (_, i) => {
    const e = entries[i];
    if (e?.res) return toneOfScore(e.res.final);
    return e?.tap ? 'answered' : 'open';
  });
  const reviewing = mode === 'sofort' && idx < series.frontier;
  const answered = entries.filter((e) => e?.tap || e?.res).length;
  // als unbekannt markierte Straße wird später in der Serie wiederholt
  const again = Array.from({ length: series.n }, (_, k) => k).some((k) => k > idx && series.baseOf(k) === series.baseOf(idx));
  const res = entry.res;
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <InfoPanel
        id="aufgabe"
        title={`${idx + 1}/${series.n}`}
        summary={<>Wo liegt {ds.streetLabel(street)}?</>}
        className="task-bar"
        always={
          timeLimit > 0 && mode === 'sofort' && !reviewing && (
            <Countdown seconds={timeLimit} running={!res} resetKey={idx} onExpire={() => {
                // Antwort bereits gegeben (läuft noch in der Bedenkzeit) → sie war rechtzeitig und wird gewertet
                if (undo.isPending) undo.now();
                else evaluate(idx, { ...entry, timeout: true, tap: undefined, ms: timeLimit * 1000 });
              }} />
          )
        }
        head={
          <div className="task-meta">
            <span className="pill">
              {idx + 1} / {series.n}
            </span>
            {mode === 'ende' && !series.evaluated && <span className="muted small">Auswertung am Ende · {answered}/{series.n} beantwortet</span>}
            <span className="grow" />
            {!locked && <TipButton ctl={tips} onLongPress={markUnknown} />}
          </div>
        }
      >
        <SubtaskNav count={series.n} current={idx} frontier={series.frontier} status={status} onGo={series.go} label="Aufgabe" />
        <div className="task-q">
          <span className="muted">Wo liegt</span> <strong data-testid="quiz-street">{ds.streetLabel(street)}</strong>?
          {entry.retry && !res && <span className="pill retry-pill" data-testid="retry-pill">Wiederholung</span>}
        </div>
        {!locked && !entry.tap && <Hint testId="tap-hint">Tippe auf die Karte, wo du die Straße vermutest. Danach kurz Zeit für „Rückgängig“ – oder einfach neu tippen.</Hint>}
        {!locked && entry.tap && mode === 'ende' && <div className="task-hint">Deine Antwort (blau) ist gespeichert. Neu tippen ändert sie – bis zur Auswertung.</div>}
        <TipList ctl={tips} />
      </InfoPanel>
      <MapView ds={ds} onReady={setHandle} onClick={onMapTap} allowRotate={orient.allowRotate} className="trainer-map" imagery={settings.imagery} streetLabels={res ? undefined : labels}>
        <OrientationBar imagery={settings.imagery} onImagery={(v) => update({ imagery: v })} />
      </MapView>
      {!locked && <UndoBar ctl={undo} />}
      {!res && mode === 'ende' && !series.evaluated && !undo.isPending && (
        <div className="action-bar" data-testid="series-bar">
          {!series.isLast && (
            <button type="button" className="btn primary grow" onClick={series.advance} data-testid="series-next">
              {entry.tap ? 'Weiter' : 'Überspringen'} ›
            </button>
          )}
          {series.isLast && (
            <button type="button" className="btn primary grow" onClick={evaluateAll} data-testid="series-evaluate">
              Serie auswerten ({answered}/{series.n})
            </button>
          )}
        </div>
      )}
      {res && (
        <InfoPanel
          id="loesung"
          title="Lösung"
          summary={`${res.gradeLabel}${!res.timeout ? ` · ${res.dist < 1 ? 'direkt getroffen' : `${formatDistance(res.dist)} entfernt`}` : ''}`}
          className={`sheet tone-${toneOf(res.grade)}`}
          testId="quiz-feedback"
          head={
          <div className="sheet-head">
            <strong>{res.gradeLabel}</strong>
            {!res.timeout && <span>{res.dist < 1 ? 'direkt getroffen' : `${formatDistance(res.dist)} entfernt`}</span>}
            {res.unknown && <span data-testid="marked-unknown">{again ? 'kommt nach einigen Aufgaben noch einmal' : 'markiert'}</span>}
          </div>
          }
          footer={
            reviewing ? (
              <button type="button" className="btn primary block" onClick={() => series.go(series.frontier)} data-testid="quiz-current">
                Zur aktuellen Aufgabe ({series.frontier + 1})
              </button>
            ) : (
              <NextButton key={idx} onNext={next} label={series.isLast ? 'Auswertung' : 'Nächste Straße'} testId="quiz-next" auto={mode === 'sofort'} />
            )
          }
        >
          <ul className="feedback-list">
            <li>
              <span className="swatch" style={{ background: '#2f9e44' }} /> {ds.streetLabel(street)} – {street.d.map((d) => `${d.n}${street.d.length > 1 ? ` (${Math.round(d.s * 100)} %)` : ''}`).join(', ') || 'Bezirk unbekannt'}, {formatDistance(street.len)}
            </li>
            {!res.timeout && res.grade !== 'treffer' && (
              <li>
                <span className="swatch" style={{ background: '#e8590c' }} /> Dein Tipp: {res.tappedStreet ? <em>{res.tappedStreet}</em> : 'abseits einer Straße'}
                {res.tappedDistrict ? ` (${res.tappedDistrict})` : ''}
              </li>
            )}
            {res.sameName && <li>Das war die gleichnamige Straße in {ds.primaryDistrict(res.sameName) ?? 'einem anderen Bezirk'} – halbe Punkte.</li>}
            {res.errorType && ERROR_LABEL[res.errorType] && <li className="muted">Fehlerart: {ERROR_LABEL[res.errorType]}</li>}
            {res.final < res.raw && (
              <li className="muted">
                Mit {entry.tipsN} Tipp(s): {Math.round(res.raw * 100)} % → {Math.round(res.final * 100)} %
              </li>
            )}
            {street.dup && !res.sameName && (
              <li className="muted">
                Den Namen gibt es {street.dup}× in Bielefeld (violett gestrichelt).{' '}
                <button type="button" className="link-btn small" onClick={() => handle?.fit((ds.byStreetName.get(street.name) ?? []).flatMap((s) => ds.streetLines(s)).flat(), { padding: 40, maxZoom: 15, sheet: true })} data-testid="show-same">
                  Alle zeigen
                </button>
              </li>
            )}
            {entry.item && (
              <li className="muted">
                Lernstand: {STATUS_LABEL[statusOf(entry.item)]} · nächste Wiederholung {entry.item.interval >= 1 ? `in ${Math.round(entry.item.interval)} Tag(en)` : 'in 10 Minuten'}
              </li>
            )}
          </ul>
        </InfoPanel>
      )}
    </div>
  );
}
