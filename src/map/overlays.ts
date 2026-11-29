/** Gemeinsame Kartendarstellungen: Tipp-Eingrenzungen und Vergleich „deine Straße / gesuchte Straße“ */
import type { Dataset } from '../data/dataset';
import type { LngLat } from '../geo/geo';
import type { Tip } from '../learning/tips';
import type { NameComparison } from '../learning/streetMatch';
import { circlePolygon, type MapHandle } from './MapView';

/** Eingrenzungen aufgedeckter Tipps zeigen (Kreise, Bezirk) */
export function drawTips(handle: MapHandle | null, ds: Dataset, used: Tip[], opts: { fit?: boolean } = {}) {
  if (!handle) return;
  const areas = used.flatMap((t) => {
    if (t.circle) return [{ polys: circlePolygon(t.circle.center, t.circle.radius), color: '#f08c00', opacity: 0.12 }];
    if (t.district) {
      const d = ds.districts.find((x) => x.name === t.district);
      return d ? [{ polys: d.polys, color: '#7048e8', opacity: 0.08 }] : [];
    }
    return [];
  });
  handle.setAreas('tips', areas);
  // auf die engste Eingrenzung zoomen
  const last = [...used].reverse().find((t) => t.circle);
  if (opts.fit && last?.circle) {
    const ring = circlePolygon(last.circle.center, last.circle.radius, 16)[0][0];
    handle.fit(ring, { padding: 30, maxZoom: 16 });
  }
}

export const COLOR_CORRECT = '#2f9e44';
export const COLOR_GIVEN = '#e03131';

/** Gesuchte Straße (grün) und eingegebene Straße (rot gestrichelt) gemeinsam zeigen und auf beide zoomen */
export function drawNameComparison(handle: MapHandle | null, ds: Dataset, cmps: NameComparison[], extra: LngLat[] = [], opts: { sheet?: boolean } = { sheet: true }) {
  if (!handle) return;
  const pts: LngLat[] = [...extra];
  const correctLines = cmps.flatMap((c) => ds.streetLines(c.correct));
  handle.setLines('cmp-correct', [{ coords: correctLines, color: COLOR_CORRECT, width: 6, casing: true }]);
  pts.push(...correctLines.flat());
  const given = cmps.filter((c) => c.shown);
  handle.setLines('cmp-given', given.length ? [{ coords: given.flatMap((c) => ds.streetLines(c.shown!)), color: COLOR_GIVEN, width: 5, dash: [2, 1.2], casing: true }] : []);
  handle.setLines('cmp-gap', given.filter((c) => c.gap && !c.gap.meet).map((c) => ({ coords: [[c.gap!.pa, c.gap!.pb]], color: '#868e96', width: 2, dash: [1, 1.5] })));
  for (const c of given) pts.push(...ds.streetLines(c.shown!).flat());
  handle.setLabels('cmp', [
    ...cmps.map((c) => ({ p: c.correct.c, text: `gesucht: ${c.correct.name}`, tone: 'ok' as const })),
    ...given.map((c) => ({ p: c.shown!.c, text: `deine Antwort: ${c.shown!.name}`, tone: 'bad' as const })),
  ]);
  if (pts.length) handle.fit(pts, { padding: 40, maxZoom: 16, sheet: opts.sheet });
}

export function clearNameComparison(handle: MapHandle | null) {
  if (!handle) return;
  for (const id of ['cmp-correct', 'cmp-given', 'cmp-gap', 'cmp']) handle.clear(id);
}
