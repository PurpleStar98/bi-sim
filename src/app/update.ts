/**
 * App-Aktualisierungen ohne erzwungenes Neuladen.
 *
 * Bis v0.6 lud sich die App nach jeder neuen Version automatisch neu („autoUpdate“) – auch mitten im Training.
 * Jetzt: Die neue Version wird im Hintergrund geladen und wartet. Ein Hinweis bietet „Jetzt aktualisieren“ an;
 * sonst wird sie beim nächsten vollständigen Start der App aktiv. Laufende Trainings sind ohnehin gespeichert.
 */
import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { flushRuns } from '../learning/sessionStore';

let needRefresh = false;
let apply: ((reload?: boolean) => Promise<void>) | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export function initUpdates() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  apply = registerSW({
    immediate: true,
    onNeedRefresh() {
      needRefresh = true;
      emit();
    },
    onRegisteredSW(_url, reg) {
      // stündlich nach einer neuen Version sehen (installierte App bleibt oft lange geöffnet)
      if (reg) setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
    },
  });
}

/** Neue Version jetzt aktivieren (laufende Trainings werden vorher gespeichert) */
export async function applyUpdate() {
  await flushRuns().catch(() => {});
  await apply?.(true);
}

export function useUpdateAvailable(): boolean {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((x) => x + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return needRefresh;
}
