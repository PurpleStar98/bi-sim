import type { Dataset, Street } from '../data/dataset';
import type { LngLat } from '../geo/geo';
import type { LineOverlay } from '../map/MapView';
import { LEVEL_COLOR, type Estimate, type Level } from './knowledge';

export const HEAT_LEVELS: Level[] = ['none', 'rot', 'orange', 'gelb', 'gruen'];

/** Linien-Ebenen für die Heatmap: je Stufe eine, wenige Daten gestrichelt/blasser */
export function heatOverlays(ds: Dataset, rows: { s: Street; est: Estimate }[]): Map<string, LineOverlay[]> {
  const groups = new Map<string, LngLat[][]>();
  for (const r of rows) {
    const key = `${r.est.level}-${r.est.quality === 'gering' ? 1 : 0}`;
    const g = groups.get(key) ?? [];
    for (const i of r.s.e) g.push(ds.edges[i].coords);
    groups.set(key, g);
  }
  const out = new Map<string, LineOverlay[]>();
  for (const lv of HEAT_LEVELS)
    for (const low of [0, 1]) {
      const coords = groups.get(`${lv}-${low}`) ?? [];
      out.set(`heat-${lv}-${low}`, coords.length ? [{ coords, color: LEVEL_COLOR[lv], width: lv === 'none' ? 2 : 3.5, opacity: lv === 'none' ? 0.55 : low ? 0.6 : 0.95, dash: low ? [1.5, 1] : undefined }] : []);
    }
  return out;
}
