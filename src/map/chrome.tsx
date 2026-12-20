/**
 * Verbindung Karte ↔ Kartenleiste (ohne MapLibre-Abhängigkeit, damit Seiten ohne Karte schlank bleiben).
 * Der Vollbild-Knopf sitzt oben links in der Kartenleiste (dort, wo früher die Drehknöpfe waren);
 * Karten ohne Leiste zeigen ihn allein oben links.
 */
import { createContext, useContext, useEffect } from 'react';

export interface MapChromeValue {
  /** Vollbild möglich */
  can: boolean;
  /** Vollbild ein/aus */
  toggle: () => void;
  /** eine Kartenleiste meldet sich an (sie trägt dann den Knopf); Rückgabe meldet ab */
  register: () => () => void;
  /** Vollbild aktiv */
  fs: boolean;
}

export const MapChrome = createContext<MapChromeValue | null>(null);

const ICON_FS = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_FS_EXIT = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Vollbild-Knopf */
export function FullscreenButton() {
  const c = useContext(MapChrome);
  if (!c?.can) return null;
  return (
    <button
      type="button"
      className={`icon-btn fs-btn ${c.fs ? 'on' : ''}`}
      onClick={c.toggle}
      aria-pressed={c.fs}
      aria-label={c.fs ? 'Vollbild beenden' : 'Vollbild'}
      title={c.fs ? 'Vollbild beenden' : 'Vollbild'}
      data-testid="map-maximize"
      dangerouslySetInnerHTML={{ __html: c.fs ? ICON_FS_EXIT : ICON_FS }}
    />
  );
}

/** Kartenleiste meldet sich an, solange sie angezeigt wird */
export function useChromeBar() {
  const register = useContext(MapChrome)?.register;
  useEffect(() => register?.(), [register]);
}
