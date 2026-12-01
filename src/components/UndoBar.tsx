import { useCallback, useEffect, useRef, useState } from 'react';
import { useSettings } from '../settings/settings';

interface Pending {
  label: string;
  dur: number;
  key: number;
}

/**
 * Verzögerte Auswertung mit Rückgängig: Eine Antwort wird erst nach kurzer Bedenkzeit gewertet.
 * Innerhalb dieser Zeit kann sie zurückgenommen oder durch eine andere ersetzt werden (keine Doppelbestätigung nötig).
 */
export function useDelayedCommit() {
  const { settings } = useSettings();
  const delay = settings.undoDelay;
  const [pending, setPending] = useState<Pending | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fn = useRef<(() => void) | null>(null);
  const undoFn = useRef<(() => void) | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const schedule = useCallback(
    (label: string, commit: () => void, onUndo?: () => void) => {
      clear();
      // eine noch offene Antwort wird einfach ersetzt (z. B. andere Option/Stelle angetippt);
      // die neue Markierung überschreibt die alte, daher kein Zurücksetzen nötig
      if (!delay) {
        fn.current = null;
        undoFn.current = null;
        setPending(null);
        commit();
        return;
      }
      fn.current = commit;
      undoFn.current = onUndo ?? null;
      setPending({ label, dur: delay, key: Date.now() });
      timer.current = setTimeout(() => {
        const f = fn.current;
        fn.current = null;
        undoFn.current = null;
        setPending(null);
        f?.();
      }, delay);
    },
    [delay],
  );
  const cancel = useCallback(() => {
    clear();
    undoFn.current?.();
    fn.current = null;
    undoFn.current = null;
    setPending(null);
  }, []);
  const now = useCallback(() => {
    clear();
    const f = fn.current;
    fn.current = null;
    undoFn.current = null;
    setPending(null);
    f?.();
  }, []);
  useEffect(() => clear, []);
  return { pending, schedule, cancel, now, isPending: !!pending };
}

export function UndoBar({ ctl, inline }: { ctl: ReturnType<typeof useDelayedCommit>; inline?: boolean }) {
  if (!ctl.pending) return null;
  return (
    <div className={`undo-bar ${inline ? 'inline' : ''}`} role="status" data-testid="undo-bar">
      <div className="undo-progress" key={ctl.pending.key} style={{ animationDuration: `${ctl.pending.dur}ms` }} />
      <span className="grow">{ctl.pending.label} – wird gleich gewertet</span>
      <button type="button" className="btn" onClick={ctl.cancel} data-testid="undo">
        ↶ Rückgängig
      </button>
      <button type="button" className="btn primary" onClick={ctl.now} data-testid="undo-now">
        Jetzt werten
      </button>
    </div>
  );
}

/** Auswahlknöpfe mit kurzer Bedenkzeit: Tippen markiert, nach der Bedenkzeit wird gewertet (Rückgängig/andere Wahl möglich) */
/** Längenklasse der Antwortfelder: lange Texte (z. B. mehrere Straßennamen) einspaltig statt eng umbrochen */
export function choiceLenClass(labels: string[]): string {
  const max = Math.max(0, ...labels.map((l) => l.length));
  return max > 32 ? 'long xlong' : max > 20 ? 'long' : '';
}

export function DelayedChoices({ options, onPick, className = 'choices', label = 'Antwortmöglichkeiten', columns, disabled }: { options: string[]; onPick: (o: string, i: number) => void; className?: string; label?: string; columns?: number; /** durch Tipps ausgeblendete Optionen */ disabled?: Set<number> }) {
  const ctl = useDelayedCommit();
  const [pending, setPending] = useState<number | null>(null);
  return (
    <>
      <div className={`${className} ${columns ? '' : choiceLenClass(options)}`} role="group" aria-label={label} style={columns ? { gridTemplateColumns: `repeat(${columns}, 1fr)` } : undefined}>
        {options.map((o, i) => (
          <button
            key={o}
            type="button"
            className={`btn choice ${pending === i ? 'pending' : ''} ${disabled?.has(i) ? 'removed' : ''}`}
            disabled={disabled?.has(i)}
            onClick={() => {
              setPending(i);
              ctl.schedule(`„${o}“ gewählt`, () => {
                setPending(null);
                onPick(o, i);
              }, () => setPending(null));
            }}
          >
            {o}
          </button>
        ))}
        <UndoBar ctl={ctl} inline />
      </div>
    </>
  );
}
