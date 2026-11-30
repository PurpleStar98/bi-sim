import { useMemo, useState } from 'react';
import { applyTips, KIND_LABEL, tipCost, tipDetail, type Tip } from '../learning/tips';

/** Tipps mit außen gehaltenem Zähler (z. B. je Unteraufgabe einer Serie gespeichert) */
export function makeTipsCtl(tips: Tip[], n: number, setN: (n: number) => void, locked = false) {
  const used = tips.slice(0, n);
  return {
    used,
    next: locked ? null : (tips[n] ?? null),
    count: tips.length,
    n,
    reveal: () => {
      if (!locked && n < tips.length) setN(n + 1);
    },
    cost: tipCost(used),
    apply: (score: number) => applyTips(score, used),
    detail: (raw: number) => tipDetail(raw, used),
  };
}

/** Zustand der Tipps einer Aufgabe (wird bei neuem resetKey zurückgesetzt) */
export function useTips(tips: Tip[], resetKey: unknown, locked = false) {
  const [state, setState] = useState<{ key: unknown; n: number }>({ key: resetKey, n: 0 });
  const n = state.key === resetKey ? state.n : 0;
  const ctl = useMemo(() => makeTipsCtl(tips, n, (k) => setState({ key: resetKey, n: k }), locked), [tips, n, resetKey, locked]);
  return ctl;
}
export type TipsCtl = ReturnType<typeof useTips>;

/** Schaltfläche „Tipp“: zeigt den Abzug des nächsten Tipps an */
export function TipButton({ ctl, disabled }: { ctl: TipsCtl; disabled?: boolean }) {
  if (!ctl.count) return null;
  const next = ctl.next;
  return (
    <button type="button" className="btn tip-btn" onClick={ctl.reveal} disabled={disabled || !next} data-testid="tip-btn" title={next ? `${KIND_LABEL[next.kind]}: ${next.title} (−${Math.round(next.cost * 100)} %)` : 'Keine weiteren Tipps'}>
      <span aria-hidden="true">💡</span> Tipp{ctl.n ? ` ${ctl.n}/${ctl.count}` : ''}
      {next && <span className="tip-cost">−{Math.round(next.cost * 100)} %</span>}
    </button>
  );
}

/** Aufgedeckte Tipps: der neueste ausgeschrieben, frühere auf Wunsch (spart Platz über der Karte) */
export function TipList({ ctl }: { ctl: TipsCtl }) {
  const [all, setAll] = useState(false);
  if (!ctl.used.length) return null;
  const shown = all ? ctl.used : ctl.used.slice(-1);
  const hidden = ctl.used.length - shown.length;
  return (
    <ul className="tip-list" data-testid="tip-list" aria-live="polite">
      {shown.map((t) => (
        <li key={t.id} className={`tip tip-${t.kind}`}>
          <span className="tip-kind">{t.title}:</span> <span className={t.kind === 'name' ? 'tip-mask' : ''}>{t.text}</span>
        </li>
      ))}
      <li className="tip-sum muted small">
        {hidden > 0 && (
          <button type="button" className="tip-more" onClick={() => setAll(true)} data-testid="tip-more">
            +{hidden} frühere{hidden === 1 ? 'r' : ''} Tipp{hidden === 1 ? '' : 's'} ·{' '}
          </button>
        )}
        zählt höchstens {Math.round((1 - ctl.cost) * 100)} % · nicht als „selbstständig“
      </li>
    </ul>
  );
}
