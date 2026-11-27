import { useCallback, useRef } from 'react';
import { addSession } from '../storage/db';

/** Protokolliert eine Trainingseinheit (Dauer, Anzahl, Durchschnitt) für die Statistik. */
export function useSessionLog(module: string) {
  const s = useRef({ start: Date.now(), count: 0, sum: 0, activeMs: 0, saved: false });
  const log = useCallback((score: number, ms: number) => {
    s.current.count++;
    s.current.sum += score;
    s.current.activeMs += Math.min(ms, 120000);
  }, []);
  const finish = useCallback(async () => {
    const c = s.current;
    if (c.saved || c.count === 0) return;
    c.saved = true;
    await addSession({ start: c.start, end: Date.now(), module, count: c.count, avgScore: c.sum / c.count, activeMs: c.activeMs });
  }, [module]);
  const reset = useCallback(() => {
    s.current = { start: Date.now(), count: 0, sum: 0, activeMs: 0, saved: false };
  }, []);
  return { log, finish, reset, stats: () => ({ ...s.current }) };
}

export interface RunSummary {
  count: number;
  avgScore: number;
  results: { label: string; score: number; detail?: string }[];
}
