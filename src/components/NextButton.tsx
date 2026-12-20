import { useEffect, useRef, useState } from 'react';
import { useSettings } from '../settings/settings';

/**
 * „Nächste Aufgabe“ nach der Rückmeldung – auf Wunsch mit automatischem Weiter nach einigen Sekunden
 * (Einstellung „Nach der Rückmeldung automatisch weiter“).
 *  - jede Berührung im Trainingsbereich (Karte verschieben, Rückmeldung lesen/scrollen) hält den Countdown an,
 *  - im Hintergrund (App verlassen) läuft er nicht weiter,
 *  - Antippen geht sofort weiter; doppeltes Weiterschalten (Antippen + Ablauf) ist ausgeschlossen.
 * Je Aufgabe neu einbinden (key), damit der Countdown für jede Rückmeldung von vorn beginnt.
 */
export function NextButton(props: { onNext: () => void; label: string; testId: string; auto?: boolean }) {
  const { settings } = useSettings();
  const secs = props.auto === false ? 0 : settings.autoNext;
  const [left, setLeft] = useState(secs);
  const [paused, setPaused] = useState(false);
  const fired = useRef(false);
  const cb = useRef(props.onNext);
  cb.current = props.onNext;
  const btn = useRef<HTMLButtonElement>(null);

  const go = () => {
    if (fired.current) return;
    fired.current = true;
    cb.current();
  };

  // Countdown
  useEffect(() => {
    if (!secs || paused) return;
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setLeft((l) => l - 1);
    }, 1000);
    return () => clearInterval(t);
  }, [secs, paused]);
  useEffect(() => {
    if (secs && !paused && left <= 0) go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, secs, paused]);

  // Berührung/Scrollen im Trainingsbereich hält an
  useEffect(() => {
    if (!secs) return;
    const root: EventTarget = btn.current?.closest('.trainer') ?? document;
    const stop = (e: Event) => {
      if (btn.current && e.target instanceof Node && btn.current.contains(e.target)) return;
      setPaused(true);
    };
    root.addEventListener('pointerdown', stop, true);
    root.addEventListener('wheel', stop, { capture: true, passive: true });
    root.addEventListener('keydown', stop, true);
    return () => {
      root.removeEventListener('pointerdown', stop, true);
      root.removeEventListener('wheel', stop, true);
      root.removeEventListener('keydown', stop, true);
    };
  }, [secs]);

  const counting = secs > 0 && !paused;
  return (
    <button
      ref={btn}
      type="button"
      className={`btn primary block next-btn ${counting ? 'counting' : ''}`}
      onClick={go}
      autoFocus
      data-testid={props.testId}
      data-auto={counting ? String(Math.max(0, left)) : paused && secs ? 'paused' : 'off'}
      style={counting ? ({ '--auto-p': `${Math.max(0, Math.min(1, (secs - left + 1) / secs)) * 100}%`, '--auto-d': `${secs}s` } as React.CSSProperties) : undefined}
    >
      {props.label}
      {counting && <span className="next-count"> · {Math.max(0, left)} s</span>}
      {paused && secs > 0 && <span className="next-count"> · angehalten</span>}
    </button>
  );
}
