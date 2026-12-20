/**
 * Antworten speichern, ohne die Oberfläche zu blockieren.
 *
 * Bisher wartete jede Aufgabe mit der Rückmeldung, bis die Antwort in der Datenbank stand – hing oder scheiterte
 * das Speichern, blieb die Aufgabe „hängen“ (Auswahl weg, keine Rückmeldung, weitere Antworten ignoriert).
 * Jetzt: Die Trainingsbausteine zeigen das Ergebnis sofort; gespeichert wird im Hintergrund
 *  - mit Zeitlimit und bis zu vier Versuchen,
 *  - mit eindeutigem Antwortschlüssel (doppelte Verbuchung ausgeschlossen, auch bei Wiederholung),
 *  - und schlägt alles fehl: Ablage im Ausgangskorb (localStorage), der beim nächsten Start automatisch
 *    nachgetragen wird. Keine Antwort geht verloren.
 */
import { useEffect, useState } from 'react';
import { recordAnswer, type AnswerArgs } from './service';
import type { LearnItem } from './srs';
import { logError } from '../storage/errorLog';

const OUTBOX = 'bisim-outbox';
let pending = 0;
let failed = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

function readOutbox(): AnswerArgs[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(OUTBOX) : null;
    return raw ? (JSON.parse(raw) as AnswerArgs[]) : [];
  } catch {
    return [];
  }
}
function writeOutbox(list: AnswerArgs[]) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (list.length) localStorage.setItem(OUTBOX, JSON.stringify(list));
    else localStorage.removeItem(OUTBOX);
  } catch {
    /* Speicher voll oder gesperrt – bleibt im Speicher, bis die Seite geschlossen wird */
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`Speichern dauerte länger als ${ms / 1000} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        res(v);
      },
      (e) => {
        clearTimeout(t);
        rej(e);
      },
    );
  });
}

/** Eindeutigen Schlüssel ergänzen, falls keiner übergeben wurde (macht jede Wiederholung unschädlich) */
export function withKey(args: AnswerArgs): AnswerArgs & { ts: number; dedupeKey: string } {
  const ts = args.ts ?? Date.now();
  return { ...args, ts, dedupeKey: args.dedupeKey ?? `a:${ts.toString(36)}:${Math.random().toString(36).slice(2, 8)}` };
}

/** Antworten, deren Speichern gerade läuft (stehen schon im Ausgangskorb) */
const inFlight = new Set<string>();
function outboxAdd(a: AnswerArgs & { dedupeKey: string }) {
  const list = readOutbox();
  if (!list.some((x) => x.dedupeKey === a.dedupeKey)) writeOutbox([...list, a]);
}
function outboxRemove(key: string) {
  const list = readOutbox();
  const rest = list.filter((x) => x.dedupeKey !== key);
  if (rest.length !== list.length) writeOutbox(rest);
}
/** Antworten im Ausgangskorb, die nicht gerade gespeichert werden (= warten auf Nachtrag) */
function waiting() {
  return readOutbox().filter((x) => !x.dedupeKey || !inFlight.has(x.dedupeKey)).length;
}

/**
 * Antwort im Hintergrund verbuchen. Die Rückgabe dient nur der Statusanzeige – die Oberfläche wartet nicht darauf.
 * Vorab wird die Antwort synchron im Ausgangskorb vorgemerkt („write-ahead“): Wird die Seite verlassen oder
 * geschlossen, während das Speichern noch läuft, wird sie beim nächsten Start nachgetragen. Der eindeutige
 * Antwortschlüssel verhindert eine doppelte Wertung.
 */
export function persistAnswer(input: AnswerArgs, cb: { onSaved?: (item: LearnItem) => void; onFailed?: (e: unknown) => void } = {}): Promise<LearnItem | null> {
  const args = withKey(input);
  outboxAdd(args);
  inFlight.add(args.dedupeKey);
  pending++;
  emit();
  return (async () => {
    let last: unknown;
    for (let k = 0; k < 4; k++) {
      try {
        const item = await withTimeout(recordAnswer(args), 10000);
        inFlight.delete(args.dedupeKey);
        outboxRemove(args.dedupeKey);
        pending--;
        emit();
        try {
          cb.onSaved?.(item);
        } catch (e) {
          logError('Nach dem Speichern', e, { silent: true });
        }
        return item;
      } catch (e) {
        last = e;
        await sleep(400 * (k + 1));
      }
    }
    inFlight.delete(args.dedupeKey);
    pending--;
    failed = waiting();
    emit();
    logError('Antwort konnte nicht gespeichert werden – sie wird beim nächsten Start nachgetragen', last);
    cb.onFailed?.(last);
    return null;
  })();
}

/** Ausgangskorb nachtragen (beim Start und auf Wunsch) – gleichzeitig neu hinzukommende Antworten bleiben erhalten */
export async function flushOutbox(): Promise<{ saved: number; left: number }> {
  const list = readOutbox().filter((x) => !x.dedupeKey || !inFlight.has(x.dedupeKey));
  if (!list.length) return { saved: 0, left: 0 };
  let saved = 0;
  for (const a of list) {
    const args = withKey(a);
    try {
      await withTimeout(recordAnswer(args), 10000);
      saved++;
      if (a.dedupeKey) outboxRemove(a.dedupeKey);
      else writeOutbox(readOutbox().filter((x) => JSON.stringify(x) !== JSON.stringify(a)));
    } catch {
      /* bleibt im Ausgangskorb */
    }
  }
  failed = waiting();
  emit();
  return { saved, left: failed };
}

export const outboxCount = () => waiting();

/** Status für die Anzeige: Antworten, die gerade gespeichert werden bzw. auf Nachtrag warten */
export function useSaveStatus(): { pending: number; failed: number } {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((x) => x + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return { pending, failed: Math.max(failed, outboxCount()) };
}
