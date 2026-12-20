import { useEffect } from 'react';
import { useStepState } from './StepMemory';
import { persistAnswer, withKey } from '../learning/answerQueue';
import type { AnswerArgs } from '../learning/service';
import type { LearnItem } from '../learning/srs';

export type SubStatus = 'open' | 'answered' | 'ok' | 'warn' | 'bad';
export type SeriesMode = 'sofort' | 'ende';

/**
 * Zustand einer Aufgabenserie mit Navigation zwischen Unteraufgaben.
 *  - frontier: höchste bereits erreichte Unteraufgabe (weiter vorn kann man nicht springen)
 *  - entries: Antworten je Unteraufgabe – bleiben beim Blättern erhalten
 *  - Modus „sofort“: Auswertung direkt nach jeder Antwort (danach nur noch ansehen)
 *  - Modus „ende“: Antworten bis zur Auswertung der Serie änderbar; gewertet wird einmal am Ende
 */
export function useSeries<E extends object>(base: number, mode: SeriesMode) {
  // in einer fortsetzbaren Sitzung (Tagestraining) wird der ganze Serienstand mitgespeichert
  const [idx, setIdx] = useStepState('series.idx', 0);
  const [frontier, setFrontier] = useStepState('series.frontier', 0);
  const [entries, setEntries] = useStepState<E[]>('series.entries', () => Array.from({ length: base }, () => ({}) as E));
  const [evaluated, setEvaluated] = useStepState('series.evaluated', false);
  // Reihenfolge der Aufgaben (Position → Aufgabe); null = unverändert. Wiedervorlagen fügen Positionen ein.
  const [order, setOrder] = useStepState<number[] | null>('series.order', null);
  const n = order ? order.length : base;
  /** Aufgabe (Index in der ursprünglichen Liste) an einer Position */
  const baseOf = (i: number) => (order ? (order[i] ?? i) : i);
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
  /**
   * Aufgabe an Position i nach `gap` anderen Aufgaben erneut stellen (z. B. als „unbekannt“ markiert).
   * Eingefügt wird nur hinter bereits erreichten Aufgaben – deren Antworten verschieben sich nie. Jede Aufgabe wird
   * höchstens einmal wiederholt. Rückgabe: Position der Wiederholung (oder null).
   */
  const requeue = (i: number, gap = 3): number | null => {
    const cur = order ?? Array.from({ length: base }, (_, k) => k);
    const b = cur[i];
    if (b === undefined || cur.filter((x) => x === b).length >= 2) return null;
    const p = Math.min(cur.length, Math.max(frontier + 1, i + gap + 1));
    setOrder([...cur.slice(0, p), b, ...cur.slice(p)]);
    setEntries((e) => {
      const x = e.slice();
      if (x.length > p) x.splice(p, 0, {} as E);
      return x;
    });
    return p;
  };
  return { idx, frontier, entries, patch, go, advance, evaluated, setEvaluated, mode, n, baseOf, requeue, isLast: idx >= n - 1, setEntries };
}

/** Felder einer Unteraufgabe für das Speichern im Hintergrund */
export interface SaveFields {
  /** noch nicht bestätigte Speicherung (wird nach einer Unterbrechung nachgetragen) */
  save?: AnswerArgs;
  saved?: boolean;
  saveFailed?: boolean;
}

/**
 * Speichern ohne Warten: Die Rückmeldung erscheint sofort, die Antwort wird im Hintergrund verbuchen (mit
 * Wiederholung und Antwortschlüssel). Bis zur Bestätigung liegt sie im Serienstand – wird das Training
 * unterbrochen, wird sie beim Fortsetzen nachgetragen (ohne Doppelwertung).
 */
export function useAnswerSaver<E extends SaveFields>(series: { entries: E[]; patch: (i: number, p: Partial<E>) => void }) {
  const run = (i: number, a: AnswerArgs, extra?: (item: LearnItem) => Partial<E>) => {
    persistAnswer(a, {
      onSaved: (item) => series.patch(i, { save: undefined, saved: true, saveFailed: false, ...(extra?.(item) ?? {}) } as Partial<E>),
      onFailed: () => series.patch(i, { saveFailed: true } as Partial<E>),
    });
  };
  useEffect(() => {
    series.entries.forEach((e, i) => {
      if (e?.save && !e.saved) run(i, e.save);
    });
    // nur beim Start (Wiederaufnahme)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (i: number, args: AnswerArgs, extra?: (item: LearnItem) => Partial<E>) => {
    const a = withKey(args);
    series.patch(i, { save: a, saved: false } as Partial<E>);
    run(i, a, extra);
  };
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
