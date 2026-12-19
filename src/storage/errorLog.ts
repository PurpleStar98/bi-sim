/**
 * Fehlerprotokoll dieses Geräts: unerwartete Fehler werden nicht mehr „verschluckt“, sondern
 *  - als kurze Meldung angezeigt (Toast, siehe ErrorToast) und
 *  - mit Zeitpunkt, Ort und technischer Meldung gespeichert (kv 'errorLog', gerätebezogen, max. 40 Einträge).
 * Unter „Hilfe & Daten“ lässt sich das Protokoll ansehen und kopieren – so lassen sich Fehler auf dem eigenen
 * Gerät nachvollziehen. Es enthält keine Lerndaten.
 */
import { useEffect, useState } from 'react';
import { kvGet, kvSet } from './db';

export interface ErrorEntry {
  ts: number;
  where: string;
  message: string;
  stack?: string;
  app?: string;
  url?: string;
}

const MAX = 40;
const listeners = new Set<(e: ErrorEntry) => void>();
let chain: Promise<unknown> = Promise.resolve();

function describe(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) return { message: err.message || err.name, stack: err.stack?.split('\n').slice(0, 6).join('\n') };
  if (typeof err === 'string') return { message: err };
  try {
    return { message: JSON.stringify(err).slice(0, 300) };
  } catch {
    return { message: String(err) };
  }
}

/** Fehler protokollieren und anzeigen (wirft nie selbst) */
export function logError(where: string, err: unknown, opts: { silent?: boolean } = {}) {
  const d = describe(err);
  const entry: ErrorEntry = {
    ts: Date.now(),
    where,
    message: d.message,
    stack: d.stack,
    app: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : undefined,
    url: typeof location !== 'undefined' ? location.hash : undefined,
  };
  console.error(`[BI-SIM] ${where}:`, err);
  if (!opts.silent) for (const l of listeners) l(entry);
  // nacheinander schreiben (kein Verlust bei mehreren Fehlern kurz hintereinander)
  chain = chain
    .then(async () => {
      const list = await kvGet<ErrorEntry[]>('errorLog', []);
      await kvSet('errorLog', [...list, entry].slice(-MAX));
    })
    .catch(() => {});
}

export const readErrorLog = () => kvGet<ErrorEntry[]>('errorLog', []);
export const clearErrorLog = () => kvSet('errorLog', []);

/** Neue Fehler beobachten (für die Anzeige) */
export function onError(cb: (e: ErrorEntry) => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** harmlose Meldungen (z. B. Größenänderung der Karte, fremde Skripte ohne Details) */
const BENIGN = /ResizeObserver loop|^Script error\.?$/i;

let installed = false;
/** Globale Fehler (auch in asynchronem Code) erfassen */
export function installGlobalErrorHandlers() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => {
    // Ladefehler von Bildern/Kacheln (kein JS-Fehler) und harmlose Browser-Meldungen nicht melden
    if (!(e.error instanceof Error) && !e.message) return;
    if (BENIGN.test(e.message ?? '')) return;
    logError('Unerwarteter Fehler', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { name?: string } | undefined;
    // abgebrochene Dateiauswahl/Teilen ist kein Fehler
    if (r?.name === 'AbortError') return;
    logError('Unerwarteter Fehler (asynchron)', e.reason);
  });
}

/** Zuletzt gemeldeter Fehler (für eine kurze Anzeige) */
export function useLastError(): [ErrorEntry | null, () => void] {
  const [e, setE] = useState<ErrorEntry | null>(null);
  useEffect(() => onError(setE), []);
  // nach einigen Sekunden ausblenden (das Protokoll behält den Eintrag)
  useEffect(() => {
    if (!e) return;
    const t = setTimeout(() => setE(null), 8000);
    return () => clearTimeout(t);
  }, [e]);
  return [e, () => setE(null)];
}
