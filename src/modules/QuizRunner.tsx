import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { formatDistance, type LngLat } from '../geo/geo';
import { ERROR_LABEL, hitTolerance, scoreStreetAnswer, type StreetAnswer } from '../learning/quiz';
import { recordAnswer, streetItemId } from '../learning/service';
import { useSessionLog, type RunSummary } from '../learning/session';
import { statusOf, STATUS_LABEL, type LearnItem } from '../learning/srs';
import { MapView, type MapHandle } from '../map/MapView';
import { useOrientation } from '../map/useOrientation';
import { Countdown, OrientationBar } from '../components/ui';
import { UndoBar, useDelayedCommit } from '../components/UndoBar';
import { useSettings } from '../settings/settings';
import { useKnownLabels } from '../map/useKnownLabels';

interface Props {
  ds: Dataset;
  streets: Street[];
  area?: AreaFilter | null;
  timeLimit?: number;
  onDone: (s: RunSummary) => void;
  embedded?: boolean;
}

export function QuizRunner({ ds, streets, area, timeLimit = 0, onDone, embedded }: Props) {
  const [idx, setIdx] = useState(0);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [answer, setAnswer] = useState<(StreetAnswer & { tap: LngLat; item?: LearnItem; timeout?: boolean }) | null>(null);
  const results = useRef<RunSummary['results']>([]);
  const startT = useRef(performance.now());
  const session = useSessionLog('quiz');
  const orient = useOrientation(handle, null);
  const street = streets[idx];
  const undo = useDelayedCommit();
  const { settings, update } = useSettings();
  // bekannte Straßen beschriften – nie die gesuchte (und gleichnamige)
  const labels = useKnownLabels(ds, street ? new Set((ds.byStreetName.get(street.name) ?? []).map((s) => s.idx)) : undefined);

  const startView = useMemo(() => area?.bbox ?? ds.meta.bbox, [ds, area]);

  // Neue Frage: Karte zurücksetzen
  useEffect(() => {
    if (!handle || !street) return;
    handle.clear();
    handle.fit(startView, { padding: 20, duration: 300 });
    startT.current = performance.now();
  }, [handle, street, startView]);

  const submit = useCallback(
    async (tap: LngLat | null, mpp: number, msAtTap?: number) => {
      if (!street || answer) return;
      handle?.clear('tap-pending');
      const ms = msAtTap ?? performance.now() - startT.current;
      const tol = hitTolerance(mpp);
      const res: StreetAnswer & { tap: LngLat; timeout?: boolean } = tap
        ? { ...scoreStreetAnswer(ds, street, tap, tol), tap }
        : { dist: Infinity, nearest: street.c, score: 0, grade: 'daneben', gradeLabel: 'Zeit abgelaufen', tap: street.c, timeout: true, errorType: 'zeit' };
      const item = await recordAnswer({
        id: streetItemId(street.id), kind: 'street', ref: street.id, label: ds.streetLabel(street), district: ds.primaryDistrict(street) ?? undefined,
        module: 'quiz', score: res.score, ms, slowMs: 20000, errorType: res.errorType, detail: { dist: Math.round(res.dist) },
      });
      session.log(res.score, ms);
      results.current.push({ label: ds.streetLabel(street), score: res.score, detail: tap ? formatDistance(res.dist) : 'Zeit abgelaufen' });
      setAnswer({ ...res, item });
      // Auflösung zeigen
      if (handle) {
        const lines = ds.streetLines(street);
        handle.setLines('target', [{ coords: lines, color: '#2f9e44', width: 6, casing: true }]);
        const others = (ds.byStreetName.get(street.name) ?? []).filter((s) => s.idx !== street.idx);
        if (others.length) {
          handle.setLines('same', [{ coords: others.flatMap((s) => ds.streetLines(s)), color: '#7048e8', width: 5, dash: [2, 1.5], casing: true }]);
          handle.setLabels('same', others.map((s) => ({ p: s.c, text: `gleichnamig: ${s.name} (${ds.primaryDistrict(s) ?? '?'})`, tone: 'info' as const })));
        }
        if (tap) {
          handle.setLines('gap', [{ coords: [[tap, res.nearest]], color: '#e8590c', width: 2, dash: [2, 2] }]);
          handle.setPoints('tap', [{ p: tap, color: '#e8590c', radius: 7 }]);
        }
        handle.setLabels('lbl', [{ p: street.c, text: ds.streetLabel(street), tone: 'ok' }]);
        const pts: LngLat[] = lines.flat();
        if (tap) pts.push(tap);
        handle.fit(pts, { padding: 40, maxZoom: 16, sheet: true });
      }
    },
    [answer, ds, handle, session, street],
  );

  const showSame = () => {
    if (!handle || !street) return;
    const all = (ds.byStreetName.get(street.name) ?? []).flatMap((s) => ds.streetLines(s)).flat();
    handle.fit(all, { padding: 40, maxZoom: 15, sheet: true });
  };

  const onMapTap = (p: LngLat, mpp: number) => {
    if (!street || answer) return;
    const ms = performance.now() - startT.current;
    handle?.setPoints('tap-pending', [{ p, color: '#fd7e14', radius: 9 }]);
    undo.schedule('Tipp gesetzt', () => submit(p, mpp, ms), () => handle?.clear('tap-pending'));
  };

  const next = async () => {
    setAnswer(null);
    if (idx + 1 >= streets.length) {
      await session.finish();
      const r = results.current;
      onDone({ count: r.length, avgScore: r.reduce((a, b) => a + b.score, 0) / Math.max(1, r.length), results: r });
    } else setIdx(idx + 1);
  };

  if (!street) return <p className="muted">Keine Straßen für diese Auswahl gefunden.</p>;
  const toneOf = (g: string) => (g === 'treffer' || g === 'sehr-nah' ? 'ok' : g === 'nah' || g === 'gegend' ? 'warn' : 'bad');
  return (
    <div className={`trainer ${embedded ? 'embedded' : ''}`}>
      <div className="task-bar">
        <div className="task-meta">
          <span className="pill">
            {idx + 1} / {streets.length}
          </span>
          {timeLimit > 0 && <Countdown seconds={timeLimit} running={!answer} resetKey={idx} onExpire={() => submit(null, 0)} />}
        </div>
        <div className="task-q">
          <span className="muted">Wo liegt</span> <strong data-testid="quiz-street">{ds.streetLabel(street)}</strong>?
        </div>
        {!answer && <div className="task-hint">Tippe auf die Karte, wo du die Straße vermutest. Danach kurz Zeit für „Rückgängig“ – oder einfach neu tippen.</div>}
      </div>
      <MapView ds={ds} onReady={setHandle} onClick={onMapTap} allowRotate={orient.allowRotate} className="trainer-map" imagery={settings.imagery} streetLabels={answer ? undefined : labels}>
        <OrientationBar mode={orient.mode} onMode={orient.setMode} headingAvailable={false} onRotate={orient.rotate} imagery={settings.imagery} onImagery={(v) => update({ imagery: v })} />
      </MapView>
      {!answer && <UndoBar ctl={undo} />}
      {answer && (
        <div className={`sheet tone-${toneOf(answer.grade)}`} data-testid="quiz-feedback">
          <div className="sheet-head">
            <strong>{answer.gradeLabel}</strong>
            {!answer.timeout && <span>{answer.dist < 1 ? 'direkt getroffen' : `${formatDistance(answer.dist)} entfernt`}</span>}
          </div>
          <ul className="feedback-list">
            <li>
              <span className="swatch" style={{ background: '#2f9e44' }} /> {ds.streetLabel(street)} – {street.d.map((d) => `${d.n}${street.d.length > 1 ? ` (${Math.round(d.s * 100)} %)` : ''}`).join(', ') || 'Bezirk unbekannt'}, {formatDistance(street.len)}
            </li>
            {!answer.timeout && answer.grade !== 'treffer' && (
              <li>
                <span className="swatch" style={{ background: '#e8590c' }} /> Dein Tipp: {answer.tappedStreet ? <em>{answer.tappedStreet}</em> : 'abseits einer Straße'}
                {answer.tappedDistrict ? ` (${answer.tappedDistrict})` : ''}
              </li>
            )}
            {answer.sameName && <li>Das war die gleichnamige Straße in {ds.primaryDistrict(answer.sameName) ?? 'einem anderen Bezirk'} – halbe Punkte.</li>}
            {answer.errorType && ERROR_LABEL[answer.errorType] && <li className="muted">Fehlerart: {ERROR_LABEL[answer.errorType]}</li>}
            {street.dup && !answer.sameName && (
              <li className="muted">
                Den Namen gibt es {street.dup}× in Bielefeld (violett gestrichelt).{' '}
                <button type="button" className="link-btn small" onClick={showSame} data-testid="show-same">
                  Alle zeigen
                </button>
              </li>
            )}
            {answer.item && (
              <li className="muted">
                Lernstand: {STATUS_LABEL[statusOf(answer.item)]} · nächste Wiederholung {answer.item.interval >= 1 ? `in ${Math.round(answer.item.interval)} Tag(en)` : 'in 10 Minuten'}
              </li>
            )}
          </ul>
          <button type="button" className="btn primary block" onClick={next} data-testid="quiz-next" autoFocus>
            {idx + 1 >= streets.length ? 'Auswertung' : 'Nächste Straße'}
          </button>
        </div>
      )}
    </div>
  );
}
