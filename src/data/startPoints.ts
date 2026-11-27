/**
 * Eigene Startpunkte (z. B. ein fester Ausgangsort, von dem aus Routen geübt werden).
 * Werden ausschließlich lokal im Browser gespeichert (und nur über ein eigenes Backup exportiert).
 */
import { useCallback, useEffect, useState } from 'react';
import type { LngLat } from '../geo/geo';
import { kvGet, kvSet } from '../storage/db';
import type { Dataset } from './dataset';
import { nearestNode } from '../routing/graph';
import { FLAG_CAR, FLAG_MAIN } from './dataset';
import { bearing } from '../geo/geo';
import type { SimStart } from '../tasks/routeTasks';

export interface StartPoint {
  id: string;
  name: string;
  point: LngLat;
  created: number;
}

export function useStartPoints() {
  const [points, setPoints] = useState<StartPoint[] | null>(null);
  useEffect(() => {
    kvGet<StartPoint[]>('startPoints', []).then(setPoints);
  }, []);
  const save = useCallback(async (p: StartPoint) => {
    const list = await kvGet<StartPoint[]>('startPoints', []);
    const next = [...list.filter((x) => x.id !== p.id), p].sort((a, b) => a.created - b.created);
    await kvSet('startPoints', next);
    setPoints(next);
  }, []);
  const remove = useCallback(async (id: string) => {
    const next = (await kvGet<StartPoint[]>('startPoints', [])).filter((x) => x.id !== id);
    await kvSet('startPoints', next);
    setPoints(next);
  }, []);
  return { points, save, remove };
}

/** Nächster mit dem Auto erreichbarer Knoten am Startpunkt (der Datensatz kann sich bei Updates ändern, daher zur Laufzeit) */
export function startNodeOf(ds: Dataset, sp: StartPoint): number | null {
  // bevorzugt eine benannte, normal befahrbare Straße (keine Zufahrt/Parkplatz)
  const near = ds.edgesNear(sp.point, 400, (e) => e.street >= 0 && (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service')[0];
  if (near) return near.along < near.edge.len / 2 ? near.edge.from : near.edge.to;
  return nearestNode(ds, sp.point, 800, true);
}

/** Fahrstart am Startpunkt: eine befahrbare Kante, die den Knoten verlässt (für Streckenverfolgung) */
export function simStartAt(ds: Dataset, node: number, rng: () => number = Math.random): SimStart | null {
  const outs = ds.adj[node]
    .map((eid) => ds.edges[eid])
    .filter((e) => e.street >= 0 && (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service')
    .map((e) => ({ e, forward: e.from === node }))
    .filter(({ e, forward }) => (forward ? !(e.flags & 4) : !(e.flags & 2)));
  if (!outs.length) return null;
  const { e, forward } = outs[Math.floor(rng() * outs.length)];
  const c = forward ? e.coords : e.coords.slice().reverse();
  return { edge: e, point: ds.nodes[node], heading: bearing(c[0], c[1]), forward, street: ds.streets[e.street], aheadNode: forward ? e.to : e.from, headingSource: 'strasse' };
}
