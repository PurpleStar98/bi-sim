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
import { bearing, pointAlong } from '../geo/geo';
import type { SimStart } from '../tasks/routeTasks';

export interface StartPoint {
  id: string;
  name: string;
  point: LngLat;
  created: number;
  /**
   * Startstraße für „Route im Kopf“ (erste Straße der Folge, nur Vorbelegung – jederzeit änderbar).
   * undefined = automatisch (Straße, an der der Startpunkt liegt), null = keine Vorbelegung, Text = gewählte Straße.
   */
  street?: string | null;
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

/** Nächste benannte, normal befahrbare Straße am Startpunkt (keine Zufahrt/Parkplatz) */
function startEdge(ds: Dataset, p: LngLat) {
  return ds.edgesNear(p, 400, (e) => e.street >= 0 && (e.flags & FLAG_CAR) !== 0 && (e.flags & FLAG_MAIN) !== 0 && e.cls !== 'service')[0] ?? null;
}

/** Nächster mit dem Auto erreichbarer Knoten am Startpunkt (der Datensatz kann sich bei Updates ändern, daher zur Laufzeit) */
export function startNodeOf(ds: Dataset, sp: Pick<StartPoint, 'point'>): number | null {
  const near = startEdge(ds, sp.point);
  if (near) return near.along < near.edge.len / 2 ? near.edge.from : near.edge.to;
  return nearestNode(ds, sp.point, 800, true);
}

/** Straße, an der der Startpunkt liegt (dieselbe Kante, deren Endknoten der Startknoten ist – also immer erreichbar) */
export function autoStartStreet(ds: Dataset, sp: Pick<StartPoint, 'point'>): string | null {
  const near = startEdge(ds, sp.point);
  return near ? ds.streets[near.edge.street].name : null;
}

/** Straßen am Startknoten (Auswahl für die Startstraße) */
export function streetsAtStart(ds: Dataset, sp: Pick<StartPoint, 'point'>): string[] {
  const n = startNodeOf(ds, sp);
  if (n === null) return [];
  return [...new Set(ds.adj[n].map((e) => ds.edges[e]).filter((e) => e.street >= 0 && (e.flags & FLAG_CAR) !== 0).map((e) => ds.streets[e.street].name))];
}

/** Vorbelegung der ersten Straße bei „Route im Kopf“ für diesen Startpunkt (oder null) */
export function startStreetOf(ds: Dataset, sp: StartPoint): string | null {
  if (sp.street === null) return null;
  if (typeof sp.street === 'string' && sp.street.trim()) return sp.street;
  return autoStartStreet(ds, sp);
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
  // Richtung über die ersten 40 m (das erste Teilstück kann nur wenige Meter lang sein)
  return { edge: e, point: ds.nodes[node], heading: bearing(c[0], pointAlong(c, Math.min(40, Math.max(1, e.len)))), forward, street: ds.streets[e.street], aheadNode: forward ? e.to : e.from, headingSource: 'strasse' };
}
