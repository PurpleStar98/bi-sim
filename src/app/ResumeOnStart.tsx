import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { isActiveRun, loadRun, RUN_INFO, type RunKey, type SessionSnapshot } from '../learning/sessionStore';
import { useSettings } from '../settings/settings';

/** Ein Durchgang, der so kurz zurückliegt, wird beim Öffnen der App direkt fortgesetzt */
export const AUTO_RESUME_MS = 4 * 3600 * 1000;

/** Erster Aufruf in diesem Tab (App neu geöffnet) – nicht beim Neuladen oder Navigieren */
let coldStart: boolean | null = null;
function isColdStart() {
  if (coldStart !== null) return coldStart;
  try {
    coldStart = !sessionStorage.getItem('bisim-tab');
    sessionStorage.setItem('bisim-tab', '1');
  } catch {
    coldStart = false;
  }
  return coldStart;
}

/**
 * Beim erneuten Öffnen der App auf der Startseite: den zuletzt unterbrochenen Durchgang (Quiz, Nachbarstraßen,
 * Kreuzungen, Tagestraining …) direkt fortsetzen – dort erscheint „Fortgesetzt“. Ältere Durchgänge bleiben auf der
 * Startseite unter „Weitermachen“. Abschaltbar in den Einstellungen.
 */
export function ResumeOnStart() {
  const nav = useNavigate();
  const loc = useLocation();
  const { settings, loaded } = useSettings();
  const cold = useRef(isColdStart());
  const startPath = useRef(loc.pathname);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !loaded) return;
    done.current = true;
    if (!cold.current || !settings.resumeOnStart || startPath.current !== '/') return;
    let alive = true;
    (async () => {
      const keys = Object.keys(RUN_INFO) as RunKey[];
      const now = Date.now();
      const runs = (await Promise.all(keys.map((k) => loadRun(k).catch(() => null))))
        .filter((s): s is SessionSnapshot => isActiveRun(s, now) && now - s.updatedAt < AUTO_RESUME_MS)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const best = runs[0];
      // nur, wenn noch niemand weg-navigiert ist
      if (!alive || !best?.key || (window.location.hash || '#/') !== '#/') return;
      nav(RUN_INFO[best.key].path);
    })();
    return () => {
      alive = false;
    };
  }, [loaded, settings.resumeOnStart, nav]);
  return null;
}
