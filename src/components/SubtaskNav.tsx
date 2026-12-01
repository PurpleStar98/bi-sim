import { useStepState } from './StepMemory';

export type SubStatus = 'open' | 'answered' | 'ok' | 'warn' | 'bad';
export type SeriesMode = 'sofort' | 'ende';

/**
 * Zustand einer Aufgabenserie mit Navigation zwischen Unteraufgaben.
 *  - frontier: höchste bereits erreichte Unteraufgabe (weiter vorn kann man nicht springen)
 *  - entries: Antworten je Unteraufgabe – bleiben beim Blättern erhalten
 *  - Modus „sofort“: Auswertung direkt nach jeder Antwort (danach nur noch ansehen)
 *  - Modus „ende“: Antworten bis zur Auswertung der Serie änderbar; gewertet wird einmal am Ende
 */
export function useSeries<E extends object>(n: number, mode: SeriesMode) {
  // in einer fortsetzbaren Sitzung (Tagestraining) wird der ganze Serienstand mitgespeichert
  const [idx, setIdx] = useStepState('series.idx', 0);
  const [frontier, setFrontier] = useStepState('series.frontier', 0);
  const [entries, setEntries] = useStepState<E[]>('series.entries', () => Array.from({ length: n }, () => ({}) as E));
  const [evaluated, setEvaluated] = useStepState('series.evaluated', false);
  const patch = (i: number, p: Partial<E>) =>
    setEntries((cur) => {
      const next = cur.slice();
      next[i] = { ...((cur[i] ?? {}) as E), ...p };
      return next;
    });
  const go = (i: number) => {
    if (i < 0 || i >= n || i > frontier) return;
    setIdx(i);
  };
  const advance = () => {
    const nx = Math.min(n - 1, idx + 1);
    setFrontier((f) => Math.max(f, nx));
    setIdx(nx);
  };
  return { idx, frontier, entries, patch, go, advance, evaluated, setEvaluated, mode, n, isLast: idx >= n - 1, setEntries };
}

/** Kompakte, nummerierte Navigation (‹ 1 2 3 … ›); noch nicht erreichte Aufgaben sind gesperrt */
export function SubtaskNav({ count, current, frontier, status, onGo, label = 'Aufgabe' }: { count: number; current: number; frontier: number; status: SubStatus[]; onGo: (i: number) => void; label?: string }) {
  if (count <= 1) return null;
  return (
    <nav className="subtask-nav" aria-label={`${label}n der Serie`} data-testid="subtask-nav">
      <button type="button" className="icon-btn sub-arrow" onClick={() => onGo(current - 1)} disabled={current <= 0} aria-label={`Vorherige ${label}`} data-testid="sub-prev">
        ‹
      </button>
      <div className="sub-dots">
        {Array.from({ length: count }, (_, i) => (
          <button
            key={i}
            type="button"
            className={`sub-dot st-${status[i] ?? 'open'} ${i === current ? 'current' : ''}`}
            onClick={() => onGo(i)}
            disabled={i > frontier}
            aria-current={i === current ? 'step' : undefined}
            aria-label={`${label} ${i + 1}${status[i] === 'ok' ? ', richtig' : status[i] === 'bad' ? ', falsch' : status[i] === 'warn' ? ', teilweise' : status[i] === 'answered' ? ', beantwortet' : ''}`}
            data-testid={`sub-dot-${i}`}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <button type="button" className="icon-btn sub-arrow" onClick={() => onGo(current + 1)} disabled={current >= frontier} aria-label={`Nächste ${label}`} data-testid="sub-next">
        ›
      </button>
    </nav>
  );
}

export const toneOfScore = (s: number): SubStatus => (s >= 0.75 ? 'ok' : s >= 0.4 ? 'warn' : 'bad');
