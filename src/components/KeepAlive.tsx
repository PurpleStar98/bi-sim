import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Hält eine Seite nach dem ersten Öffnen im Speicher, auch wenn ein anderer Menüpunkt angezeigt wird.
 * Verwendet für das Tagestraining: Ein versehentlicher Tipp auf die Navigation verwirft weder Eingaben noch
 * Kartenansicht – beim Zurückkehren ist alles genau wie vorher. (Dauerhaft gesichert wird der Zwischenstand
 * zusätzlich in der Datenbank, siehe sessionStore.ts – das schützt auch vor Neuladen und geschlossenem Tab.)
 */
export function KeepAlive({ path, children }: { path: string; children: ReactNode }) {
  const loc = useLocation();
  const here = loc.pathname === path;
  const [mounted, setMounted] = useState(here);
  useEffect(() => {
    if (here) setMounted(true);
  }, [here]);
  if (!mounted && !here) return null;
  return (
    <div className="keep-alive" hidden={!here} inert={!here} data-keepalive={path}>
      {children}
    </div>
  );
}
