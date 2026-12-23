import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FullscreenButton, useChromeBar } from '../map/chrome';
import { useSettings } from '../settings/settings';

export function Segmented<T extends string | number>(props: { value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; ariaLabel: string; small?: boolean }) {
  return (
    <div className={`segmented ${props.small ? 'small' : ''}`} role="radiogroup" aria-label={props.ariaLabel}>
      {props.options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === props.value} className={o.value === props.value ? 'active' : ''} title={o.title} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Card(props: { title?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={`card ${props.className ?? ''}`}>
      {(props.title || props.actions) && (
        <header className="card-head">
          {props.title && <h2>{props.title}</h2>}
          {props.actions}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function Stat(props: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-value">{props.value}</div>
      <div className="stat-label">{props.label}</div>
      {props.sub && <div className="stat-sub">{props.sub}</div>}
    </div>
  );
}

export function Bar(props: { value: number; max?: number; label?: string; tone?: 'ok' | 'warn' | 'bad' | 'accent' }) {
  const pct = Math.max(0, Math.min(100, (props.value / (props.max ?? 1)) * 100));
  return (
    <div className="bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={props.label}>
      <div className={`bar-fill tone-${props.tone ?? 'accent'}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Loading({ text = 'Lade Bielefeld-Daten …' }: { text?: string }) {
  return (
    <div className="loading" role="status">
      <div className="spinner" />
      <span>{text}</span>
    </div>
  );
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <div className="error-box" role="alert">
      {children}
    </div>
  );
}

/**
 * Kartenleiste oben links: Vollbild, ggf. „Richtung oben“ und Luftbild/Karte.
 * Drehen geht mit zwei Fingern (bzw. Rechtsklick-Ziehen); der Kompass rechts stellt Norden wieder nach oben.
 */
export function OrientationBar(props: { headingLabel?: string; onHeading?: () => void; /** Umschalter statt einmaliger Aktion: Fahrtrichtung ist gerade oben */ headingOn?: boolean; imagery?: boolean; onImagery?: (v: boolean) => void }) {
  useChromeBar();
  return (
    <div className="orient-bar">
      <FullscreenButton />
      {props.onHeading && (
        <button type="button" className={`icon-btn heading-btn ${props.headingOn ? 'on' : ''}`} aria-pressed={props.headingOn} onClick={props.onHeading} title={props.headingOn ? 'Karte wieder nach Norden ausrichten' : `${props.headingLabel ?? 'Richtung'} nach oben drehen`} aria-label={`${props.headingLabel ?? 'Richtung'} oben`} data-testid="heading-up">
          ↑ {props.headingLabel ?? 'Richtung'}
        </button>
      )}
      {props.onImagery && (
        <button type="button" className={`icon-btn imagery-btn ${props.imagery ? 'on' : ''}`} aria-pressed={!!props.imagery} onClick={() => props.onImagery!(!props.imagery)} title="Luftbild ein/aus" data-testid="imagery-toggle">
          {props.imagery ? 'Karte' : 'Luftbild'}
        </button>
      )}
    </div>
  );
}

/**
 * Bedienhinweis in einer Aufgabe (z. B. „Tippe auf die Karte …“). Lässt sich in den Einstellungen oder direkt
 * mit „×“ ausblenden (gilt dann für alle Bedienhinweise, bis er in den Einstellungen wieder eingeschaltet wird).
 */
export function Hint(props: { children: ReactNode; testId?: string }) {
  const { settings, update } = useSettings();
  if (!settings.showHints) return null;
  return (
    <div className="task-hint op-hint" data-testid={props.testId ?? 'op-hint'}>
      <span>{props.children}</span>
      <button type="button" className="hint-x" aria-label="Bedienhinweise ausblenden" title="Bedienhinweise ausblenden – in den Einstellungen (Training) wieder einschaltbar" onClick={() => update({ showHints: false })}>
        ×
      </button>
    </div>
  );
}

/** Stoppuhr für Reaktionszeiten */
export function useStopwatch(running: boolean) {
  const start = useRef(performance.now());
  const [, force] = useState(0);
  useEffect(() => {
    if (!running) return;
    start.current = performance.now();
    const t = setInterval(() => force((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
  return { elapsed: () => performance.now() - start.current, reset: () => (start.current = performance.now()) };
}

export function Countdown(props: { seconds: number; running: boolean; onExpire: () => void; resetKey: unknown }) {
  const [left, setLeft] = useState(props.seconds);
  const cb = useRef(props.onExpire);
  cb.current = props.onExpire;
  useEffect(() => setLeft(props.seconds), [props.resetKey, props.seconds]);
  useEffect(() => {
    if (!props.running || props.seconds <= 0) return;
    const t = setInterval(() => {
      setLeft((l) => {
        if (l <= 1) {
          clearInterval(t);
          setTimeout(() => cb.current(), 0);
          return 0;
        }
        return l - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [props.running, props.seconds, props.resetKey]);
  if (props.seconds <= 0) return null;
  return <span className={`countdown ${left <= 5 ? 'urgent' : ''}`}>{left} s</span>;
}

export function pct(v: number) {
  return Number.isFinite(v) ? `${Math.round(v * 100)} %` : '–';
}
export function secs(ms: number) {
  return Number.isFinite(ms) && ms > 0 ? `${(ms / 1000).toFixed(1).replace('.', ',')} s` : '–';
}
