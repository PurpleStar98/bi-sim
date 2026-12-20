import { useCallback, useEffect } from 'react';
import type { Orientation } from '../settings/settings';
import type { MapHandle } from './MapView';

/**
 * Kartenausrichtung zu Beginn einer Aufgabe:
 *  north   – Norden oben
 *  heading – Fahrt-/Blickrichtung oben (wenn eine Richtung bekannt ist)
 * Drehen ist immer mit zwei Fingern (bzw. Rechtsklick-Ziehen) möglich; der Kompass stellt Norden wieder nach oben,
 * `alignHeading` dreht die bekannte Richtung wieder nach oben.
 */
export function useOrientation(handle: MapHandle | null, heading: number | null, opts: { initial?: Orientation } = {}) {
  const effective: Orientation = opts.initial === 'heading' && heading !== null ? 'heading' : 'north';
  useEffect(() => {
    if (!handle) return;
    if (effective === 'heading' && heading !== null) handle.setBearing(heading);
    else handle.setBearing(0);
  }, [handle, effective, heading]);
  const align = useCallback(() => {
    if (handle && heading !== null) handle.setBearing(heading, 350);
  }, [handle, heading]);
  return { mode: effective, allowRotate: true, alignHeading: heading !== null ? align : undefined };
}
