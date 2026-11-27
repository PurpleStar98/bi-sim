import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Orientation } from '../settings/settings';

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

/** Kompass-/Orientierungsleiste für Karten */
export function OrientationBar(props: { mode: Orientation; onMode: (m: Orientation) => void; headingAvailable: boolean; headingLabel?: string; onRotate?: (delta: number) => void; imagery?: boolean; onImagery?: (v: boolean) => void }) {
  return (
    <div className="orient-bar">
      <Segmented<Orientation>
        small
        ariaLabel="Kartenausrichtung"
        value={props.mode}
        onChange={props.onMode}
        options={[
          { value: 'north', label: 'N oben', title: 'Norden oben' },
          ...(props.headingAvailable ? [{ value: 'heading' as Orientation, label: props.headingLabel ?? 'Richtung oben', title: 'Fahrt-/Blickrichtung oben' }] : []),
          { value: 'manual', label: 'Drehen', title: 'Manuell drehen (zwei Finger oder Tasten)' },
        ]}
      />
      {props.onImagery && (
        <button type="button" className={`icon-btn imagery-btn ${props.imagery ? 'on' : ''}`} aria-pressed={!!props.imagery} onClick={() => props.onImagery!(!props.imagery)} title="Luftbild ein/aus" data-testid="imagery-toggle">
          {props.imagery ? 'Karte' : 'Luftbild'}
        </button>
      )}
      {props.mode === 'manual' && props.onRotate && (
        <span className="rot-buttons">
          <button type="button" className="icon-btn" aria-label="15° nach links drehen" onClick={() => props.onRotate!(-15)}>
            ⟲
          </button>
          <button type="button" className="icon-btn" aria-label="15° nach rechts drehen" onClick={() => props.onRotate!(15)}>
            ⟳
          </button>
        </span>
      )}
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
