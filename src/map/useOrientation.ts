import { useCallback, useEffect, useState } from 'react';
import { useSettings, type Orientation } from '../settings/settings';
import type { MapHandle } from './MapView';

/**
 * Steuert die Kartenausrichtung:
 *  north   – Norden oben, Drehgesten gesperrt (keine versehentliche Rotation)
 *  heading – Fahrt-/Blickrichtung oben (wenn eine Richtung bekannt ist)
 *  manual  – frei drehbar (zwei Finger, Rechtsklick-Ziehen, Tasten)
 */
export function useOrientation(handle: MapHandle | null, heading: number | null, opts: { initial?: Orientation } = {}) {
  const { settings, update } = useSettings();
  const [mode, setModeState] = useState<Orientation>(opts.initial ?? settings.orientation);
  useEffect(() => {
    if (!opts.initial) setModeState(settings.orientation);
  }, [settings.orientation, opts.initial]);
  const effective: Orientation = mode === 'heading' && heading === null ? 'north' : mode;
  useEffect(() => {
    if (!handle) return;
    if (effective === 'north') handle.setBearing(0);
    else if (effective === 'heading' && heading !== null) handle.setBearing(heading);
  }, [handle, effective, heading]);
  const setMode = useCallback(
    (m: Orientation) => {
      setModeState(m);
      if (!opts.initial) update({ orientation: m });
    },
    [update, opts.initial],
  );
  const rotate = useCallback((d: number) => handle?.setBearing(handle.map.getBearing() + d, 250), [handle]);
  return { mode: effective, setMode, rotate, allowRotate: effective === 'manual' };
}
