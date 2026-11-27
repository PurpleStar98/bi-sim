/**
 * Kartenstile.
 *  - online: Vektorkarte von OpenFreeMap (kostenlos, ohne API-Schlüssel, OSM-Daten).
 *    Alle Beschriftungen (Straßennamen, Orte, POIs) werden entfernt, damit das Training fair ist.
 *  - offline: eigene Basiskarte nur aus den mitgelieferten BI-SIM-Daten (Straßen + Bezirksgrenzen).
 */
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

const OFM = 'https://tiles.openfreemap.org/styles/';
const cache = new Map<string, StyleSpecification>();

export async function fetchOnlineStyle(dark: boolean): Promise<StyleSpecification> {
  const name = dark ? 'dark' : 'positron';
  if (cache.has(name)) return structuredClone(cache.get(name)!);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(OFM + name, { signal: ctrl.signal });
    if (!r.ok) throw new Error(String(r.status));
    const style = (await r.json()) as StyleSpecification;
    style.layers = style.layers.filter((l: LayerSpecification) => l.type !== 'symbol');
    cache.set(name, style);
    return structuredClone(style);
  } finally {
    clearTimeout(timer);
  }
}

export function offlineStyle(dark: boolean): StyleSpecification {
  return {
    version: 8,
    // Schriften für Straßennamen (werden nach dem ersten Online-Abruf offline zwischengespeichert)
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {},
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': dark ? '#1b1f24' : '#eef0ec' } }],
  };
}

export const ROAD_COLORS = {
  light: { major: '#f6c56b', minor: '#ffffff', casing: '#b9bcb6', path: '#d8d8d0' },
  dark: { major: '#8a6d33', minor: '#4a515a', casing: '#2b3036', path: '#3a3f46' },
};
