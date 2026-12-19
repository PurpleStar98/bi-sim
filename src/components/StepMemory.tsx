import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

/**
 * Gedächtnis des aktuellen Trainingsschritts in einer fortsetzbaren Sitzung (Tagestraining).
 * Außerhalb einer solchen Sitzung (Kontext fehlt) verhalten sich die Hooks wie useState/useRef.
 */
export interface StepMemory {
  /** eindeutiger Schlüssel des Schritts (Sitzung + Schritt) – Basis der Antwortschlüssel */
  key: string;
  get<T>(name: string): T | undefined;
  set(name: string, v: unknown): void;
  /** Werte, die ohne neues Rendern geändert werden (Refs), beim Speichern mitnehmen */
  track(name: string, getter: () => unknown): () => void;
}

const Ctx = createContext<StepMemory | null>(null);
export const StepMemoryProvider = Ctx.Provider;

/** Schlüssel für doppelt-sichere Antworten: `${Schritt}:${Unteraufgabe}` – oder undefined außerhalb einer Sitzung */
export function useAnswerKey(): (sub: string | number) => string | undefined {
  const mem = useContext(Ctx);
  return (sub) => (mem ? `${mem.key}:${sub}` : undefined);
}

/**
 * Wie useState – in einer fortsetzbaren Sitzung mit gespeichertem Anfangswert. Jede Änderung wird sofort (synchron)
 * ins Gedächtnis geschrieben, nicht erst nach dem Rendern: So bleibt auch eine Antwort erhalten, die nach dem
 * Verlassen der Seite noch gewertet wird (Ablauf der Bedenkzeit).
 */
export function useStepState<T>(name: string, init: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const mem = useContext(Ctx);
  const [v, setV] = useState<T>(() => {
    const m = mem?.get<T>(name);
    if (m !== undefined) return m;
    return typeof init === 'function' ? (init as () => T)() : init;
  });
  const ref = useRef(v);
  // Anfangswert einmal festhalten (z. B. gewählter Auswertungsmodus)
  useEffect(() => {
    mem?.set(name, ref.current);
  }, [mem, name]);
  const set = useCallback(
    (u: SetStateAction<T>) => {
      const next = typeof u === 'function' ? (u as (p: T) => T)(ref.current) : u;
      ref.current = next;
      mem?.set(name, next);
      setV(next);
    },
    [mem, name],
  );
  return [v, set];
}

/** Wie useRef – Inhalt wird beim Speichern der Sitzung mitgenommen */
export function useStepRef<T>(name: string, init: T): MutableRefObject<T> {
  const mem = useContext(Ctx);
  const first = useRef(true);
  const ref = useRef<T>(init);
  if (first.current) {
    first.current = false;
    const m = mem?.get<T>(name);
    if (m !== undefined) ref.current = m;
  }
  useEffect(() => mem?.track(name, () => ref.current), [mem, name]);
  return ref;
}
