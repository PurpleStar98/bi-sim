import { useState, type ReactNode } from 'react';
import { COMPASS8, COMPASS_ABBR, COMPASS_GRID } from '../geo/heading';
import { useDelayedCommit, UndoBar } from './UndoBar';

/**
 * Richtungsfeld mit festen Plätzen (3×3): Norden oben, Osten rechts, Süden unten, Westen links, Diagonalen dazwischen.
 * `cell` liefert den Inhalt je Sektor (0 = Norden, im Uhrzeigersinn); gibt es dort nichts, bleibt der Platz als
 * ausgegrautes, nicht wählbares Feld stehen – die Anordnung ändert sich nie.
 */
export function CompassRose({ label, cell, center, className = '', testId }: { label: string; cell: (sector: number) => ReactNode; center?: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={`compass-rose ${className}`} role="group" aria-label={label} data-testid={testId}>
      {COMPASS_GRID.map((sec) =>
        sec === null ? (
          <div key="mitte" className="rose-center" aria-hidden="true">
            {center ?? <RoseEmblem />}
          </div>
        ) : (
          <div key={sec} className="rose-cell" data-dir={COMPASS_ABBR[sec]}>
            {cell(sec) ?? (
              <button type="button" className="btn rose-none" disabled aria-label={`${COMPASS8[sec]}: keine Straße`} data-testid={`rose-none-${COMPASS_ABBR[sec]}`}>
                {COMPASS_ABBR[sec]}
              </button>
            )}
          </div>
        ),
      )}
    </div>
  );
}

/** Kleiner Nordpfeil für die Mitte (Norden ist im Richtungsfeld immer oben) */
function RoseEmblem() {
  return (
    <svg viewBox="0 0 40 40" width="38" height="38">
      <path d="M20 3 26 20H14z" fill="#e03131" />
      <path d="M20 37 14 20h12z" fill="var(--text-2)" opacity="0.55" />
    </svg>
  );
}

/** Antwort aus den acht Himmelsrichtungen – feste Plätze, mit Bedenkzeit (oder sofort bei Auswertung am Ende) */
export function CompassAnswer({ onAnswer, removed, selected, deferred }: { onAnswer: (sector: number) => void; removed?: Set<number>; selected?: number; deferred?: boolean }) {
  const ctl = useDelayedCommit();
  const [pending, setPending] = useState<number | null>(null);
  const pick = (i: number) => {
    if (deferred) return onAnswer(i);
    setPending(i);
    ctl.schedule(`„${COMPASS8[i]}“ gewählt`, () => {
      setPending(null);
      onAnswer(i);
    }, () => setPending(null));
  };
  return (
    <div className="sheet compass-sheet">
      <UndoBar ctl={ctl} inline />
      <CompassRose
        label="Himmelsrichtung"
        cell={(i) => (
          <button type="button" className={`btn choice ${pending === i ? 'pending' : ''} ${deferred && selected === i ? 'selected' : ''} ${removed?.has(i) ? 'removed' : ''}`} disabled={removed?.has(i)} aria-pressed={deferred ? selected === i : undefined} onClick={() => pick(i)}>
            {COMPASS8[i]}
          </button>
        )}
      />
    </div>
  );
}
