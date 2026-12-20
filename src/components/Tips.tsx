import { useEffect, useMemo, useRef, useState } from 'react';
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

/** Dauer des langen Drückens (ms) */
export const LONG_PRESS_MS = 900;

/**
 * Schaltfläche „Tipp“: zeigt den Abzug des nächsten Tipps an.
 * Mit `onLongPress`: ca. 1 Sekunde gedrückt halten markiert die Aufgabe als „unbekannt“ (Fortschrittsring zeigt
 * die Haltezeit). Kurzes Antippen bleibt der normale Tipp; nach dem langen Drücken wird kein Tipp ausgelöst,
 * und es gibt kein Kontextmenü/keine Textauswahl.
 */
export function TipButton({ ctl, disabled, onLongPress }: { ctl: TipsCtl; disabled?: boolean; onLongPress?: () => void }) {
  const [pressing, setPressing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const cb = useRef(onLongPress);
  cb.current = onLongPress;
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  if (!ctl.count && !onLongPress) return null;
  const next = ctl.next;
  const canLong = !!onLongPress && !disabled;
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPressing(false);
  };
  const down = (e: React.PointerEvent) => {
    if (!canLong || e.button > 0) return;
    fired.current = false;
    setPressing(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      fired.current = true;
      setPressing(false);
      try {
        navigator.vibrate?.(30);
      } catch {
        /* ohne Vibration */
      }
      cb.current?.();
    }, LONG_PRESS_MS);
  };
  const click = () => {
    // Klick nach langem Drücken: kein zusätzlicher Tipp
    if (fired.current) {
      fired.current = false;
      return;
    }
    ctl.reveal();
  };
  const title = [next ? `${KIND_LABEL[next.kind]}: ${next.title} (−${Math.round(next.cost * 100)} %)` : ctl.count ? 'Keine weiteren Tipps' : 'Keine Tipps', canLong ? 'Lange drücken: als „unbekannt“ markieren' : ''].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      className={`btn tip-btn ${pressing ? 'pressing' : ''} ${canLong ? 'has-long' : ''}`}
      onClick={click}
      onPointerDown={down}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => {
        if (canLong) e.preventDefault();
      }}
      disabled={disabled || (!next && !canLong)}
      aria-disabled={!next}
      data-testid="tip-btn"
      title={title}
      style={{ '--lp': `${LONG_PRESS_MS}ms` } as React.CSSProperties}
    >
      <span aria-hidden="true">💡</span> Tipp{ctl.n ? ` ${ctl.n}/${ctl.count}` : ''}
      {next && <span className="tip-cost">−{Math.round(next.cost * 100)} %</span>}
      {canLong && <span className="lp-ring" aria-hidden="true" />}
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
