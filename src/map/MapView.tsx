/**
 * Karten-Komponente auf Basis von MapLibre GL JS (native Rotation, Touch-Gesten, Vektorkarten).
 * Funktionen: beschriftungsfreie Basiskarte, Overlays (Linien/Punkte/Beschriftungen),
 * Rotation (Norden / Fahrtrichtung / manuell), Zeichenmodus für Freihandrouten.
 */
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre-Worker als eigene Datei ausliefern (wird vom Service Worker offline gespeichert)
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FullscreenButton, MapChrome, type MapChromeValue } from './chrome';
import type { Dataset } from '../data/dataset';
import { FLAG_CAR } from '../data/dataset';
import type { LngLat } from '../geo/geo';
import { sectorOf } from '../geo/heading';
import { useIsDark, useSettings } from '../settings/settings';
import { fetchOnlineStyle, offlineStyle, ROAD_COLORS } from './style';

export interface LineOverlay {
  coords: LngLat[][];
  color: string;
  width?: number;
  opacity?: number;
  dash?: number[];
  casing?: boolean;
}
export interface PointOverlay {
  p: LngLat;
  color: string;
  radius?: number;
  stroke?: string;
}
export interface LabelOverlay {
  p: LngLat;
  text: string;
  tone?: 'ok' | 'bad' | 'info' | 'neutral';
  /** Richtung auf dem Bildschirm (Grad, 0 = oben), in die das Schild vom Punkt weg zeigt – so verdecken sich Schilder an einer Kreuzung nicht */
  towards?: number;
}
/** Ankerpunkt eines Schilds, das vom Punkt aus nach außen steht (Index = Achtelsektor, 0 = oben) */
const OUTWARD = ['bottom', 'bottom-left', 'left', 'top-left', 'top', 'top-right', 'right', 'bottom-right'] as const;
/** Fläche (z. B. Bezirk oder Tipp-Kreis): Multipolygon [Polygon[Ring[Punkt]]] */
export interface AreaOverlay {
  polys: LngLat[][][];
  color: string;
  opacity?: number;
}

/** Kreis als Polygon (Radius in Metern) */
export function circlePolygon(center: LngLat, radius: number, n = 72): LngLat[][][] {
  const kx = 111319.49 * Math.cos((center[1] * Math.PI) / 180);
  const ky = 111132.954;
  const ring: LngLat[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    ring.push([center[0] + (Math.sin(a) * radius) / kx, center[1] + (Math.cos(a) * radius) / ky]);
  }
  return [[ring]];
}

export interface MapHandle {
  map: MLMap;
  setLines(id: string, lines: LineOverlay[]): void;
  setPoints(id: string, pts: PointOverlay[]): void;
  setLabels(id: string, labels: LabelOverlay[]): void;
  /** Flächen (gefüllt, mit Umriss) – z. B. Eingrenzung durch einen Tipp */
  setAreas(id: string, areas: AreaOverlay[]): void;
  clear(id?: string): void;
  fit(points: LngLat[] | [number, number, number, number], opts?: { padding?: number; maxZoom?: number; bearing?: number; duration?: number; sheet?: boolean; bar?: boolean }): void;
  metersPerPixel(): number;
  setBearing(b: number, duration?: number): void;
  setArrow(id: string, p: LngLat | null, heading?: number): void;
}

interface Props {
  ds: Dataset | null;
  onReady?: (h: MapHandle) => void;
  onClick?: (p: LngLat, mpp: number) => void;
  drawMode?: boolean;
  onStroke?: (stroke: LngLat[]) => void;
  allowRotate?: boolean;
  onBearingChange?: (b: number) => void;
  className?: string;
  showDistricts?: boolean;
  initial?: { center: LngLat; zoom: number; bearing?: number };
  label?: string;
  children?: React.ReactNode;
  imagery?: boolean;
  /** Kompass ausblenden (z. B. wenn nach der Himmelsrichtung gefragt wird) */
  compass?: boolean;
  /** Straßen (Index), deren Namen auf der Karte stehen sollen (bekannte Straßen) */
  streetLabels?: number[];
  /** Vollbild anbieten (Standard: ja) */
  maximizable?: boolean;
}

const BI_CENTER: LngLat = [8.532, 52.022];
type FitRequest = { b: [number, number, number, number]; padding?: number; maxZoom?: number; bearing: number; until: number };
function fitTo(map: MLMap, el: HTMLElement | null, f: FitRequest, duration: number) {
  const w = el?.clientWidth ?? 400;
  const h = el?.clientHeight ?? 600;
  const pad = Math.min(f.padding ?? 50, w / 5, h / 6);
  // Antworten/Rückmeldungen liegen neben bzw. unter der Karte (auch im Vollbild) – oben Platz für die Kartenleiste
  const padding = { top: pad + 44, left: pad, right: pad, bottom: pad };
  map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
  map.fitBounds([[f.b[0], f.b[1]], [f.b[2], f.b[3]]], { padding, maxZoom: f.maxZoom ?? 17, bearing: f.bearing, duration });
}
/** Zoom-Knöpfe und Nordpfeil: Das Symbol (styles.css) dreht MapLibre gegen die Kartendrehung – die rote Spitze zeigt immer nach Norden */
const navControl = (compass: boolean) => new maplibregl.NavigationControl({ showCompass: compass, visualizePitch: false, showZoom: true });
/** Wartezeit, ob auf einen Tipp ein zweiter folgt (Doppeltipp = Zoom, keine Antwort) */
const TAP_DELAY = 320;

/**
 * Doppeltippen und halten, dann senkrecht ziehen = zoomen (Ein-Finger-Zoom, in MapLibre eingebaut).
 * MapLibre vergrößert beim Ziehen nach unten; mit `up` vergrößert Ziehen nach oben.
 */
function setDragZoomDirection(map: MLMap, up: boolean) {
  const h = (map.touchZoomRotate as unknown as { _tapDragZoom?: { setZoomRate?: (r: number) => void } })._tapDragZoom;
  h?.setZoomRate?.(up ? -1 : 1);
}

maplibregl.setWorkerUrl(workerUrl);

/**
 * Luftbilder (Digitale Orthophotos, Geobasis NRW, Lizenz dl-de/zero-2-0, kostenlos, ohne Schlüssel).
 * Der WMTS-Dienst zählt seine Zoomstufen ab Stufe 5; die Umrechnung übernimmt dieses eigene Protokoll.
 */
export const DOP_ATTRIBUTION = 'Luftbild: © <a href="https://www.bezreg-koeln.nrw.de/geobasis-nrw" target="_blank" rel="noopener">Geobasis NRW</a> (dl-de/zero-2-0)';
let protocolAdded = false;
function ensureDopProtocol() {
  if (protocolAdded) return;
  protocolAdded = true;
  maplibregl.addProtocol('nrwdop', async (params, abort) => {
    const m = params.url.match(/nrwdop:\/\/(\d+)\/(\d+)\/(\d+)/);
    if (!m) throw new Error('Ungültige Luftbild-Adresse');
    const z = Number(m[1]);
    const url = `https://www.wmts.nrw.de/geobasis/wmts_nw_dop/tiles/nw_dop/EPSG_3857_16/${String(z - 5).padStart(2, '0')}/${m[2]}/${m[3]}`;
    const r = await fetch(url, { signal: abort.signal });
    if (!r.ok) throw new Error(`Luftbild nicht verfügbar (${r.status})`);
    return { data: await r.arrayBuffer() };
  });
}
let roadsCache: GeoJSON.FeatureCollection | null = null;

/** Quelle des eigenen Straßennetzes (einmal je Karte; Kacheln bis Zoom 15, darüber vergrößert – spart Rechenzeit) */
function ensureRoadsSource(map: MLMap, ds: Dataset) {
  if (!map.getSource('bisim-roads')) map.addSource('bisim-roads', { type: 'geojson', data: roadsGeoJson(ds), maxzoom: 15 });
}

/**
 * Straßennetz ÜBER dem Luftbild (nicht statt): helle Linie mit dunkler Kontur – auf hellen und dunklen Bildpartien
 * erkennbar, schmal genug, um Fahrbahnen und Kreuzungen im Bild nicht zu verdecken. Keine Namen.
 * Liegt direkt über dem Luftbild und unter Bezirksgrenzen und Aufgabenmarkierungen.
 */
function ensureImageryRoads(map: MLMap, ds: Dataset, visibility: 'visible' | 'none') {
  ensureRoadsSource(map, ds);
  if (map.getLayer('bisim-roads-img')) return;
  const before = map.getLayer('bisim-districts') ? 'bisim-districts' : undefined;
  const layout = { 'line-cap': 'round', 'line-join': 'round', visibility } as const;
  // Stadtübersicht: nur Hauptstraßen (übersichtlich und schnell); ab Zoom 13 das ganze Netz
  for (const [suffix, filter, minzoom] of [
    ['-major', ['==', ['get', 'k'], 2], 0],
    ['', ['<', ['get', 'k'], 2], 13],
  ] as const) {
    map.addLayer(
      {
        id: `bisim-roads-img${suffix}-case`, type: 'line', source: 'bisim-roads', minzoom, filter: filter as never, layout,
        paint: { 'line-color': '#101418', 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'k'], 2, 2.2, 1, 1, 0], 14, ['match', ['get', 'k'], 2, 4.2, 1, 2.8, 1.4], 17, ['match', ['get', 'k'], 2, 8, 1, 6, 3], 19, ['match', ['get', 'k'], 2, 11, 1, 8.5, 4]] },
      },
      before,
    );
    map.addLayer(
      {
        id: `bisim-roads-img${suffix}`, type: 'line', source: 'bisim-roads', minzoom, filter: filter as never, layout,
        paint: {
          'line-color': ['match', ['get', 'k'], 2, '#ffd43b', 1, '#ffffff', '#dee2e6'],
          'line-opacity': ['match', ['get', 'k'], 0, 0.75, 0.92],
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'k'], 2, 1.1, 1, 0.45, 0], 14, ['match', ['get', 'k'], 2, 2.4, 1, 1.5, 0.7], 17, ['match', ['get', 'k'], 2, 5, 1, 3.6, 1.6], 19, ['match', ['get', 'k'], 2, 7, 1, 5, 2.2]],
        },
      },
      before,
    );
  }
}
const IMAGERY_ROAD_LAYERS = ['bisim-roads-img-major-case', 'bisim-roads-img-major', 'bisim-roads-img-case', 'bisim-roads-img'];

function roadsGeoJson(ds: Dataset): GeoJSON.FeatureCollection {
  if (roadsCache) return roadsCache;
  const major = new Set(['motorway', 'trunk', 'primary', 'secondary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link']);
  roadsCache = {
    type: 'FeatureCollection',
    features: ds.edges.map((e) => ({
      type: 'Feature',
      properties: { k: major.has(e.cls) ? 2 : e.flags & FLAG_CAR ? 1 : 0 },
      geometry: { type: 'LineString', coordinates: e.coords },
    })),
  };
  return roadsCache;
}

export function MapView(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const navCtl = useRef<{ ctl: maplibregl.NavigationControl; compass: boolean } | null>(null);
  const overlays = useRef(new Map<string, { kind: 'line' | 'point' | 'area'; data: LineOverlay[] | PointOverlay[] | AreaOverlay[] }>());
  const labels = useRef(new Map<string, maplibregl.Marker[]>());
  /** letzter „auf Ausschnitt zoomen“-Wunsch (wird bei Größenänderung kurz danach neu berechnet) */
  const lastFit = useRef<FitRequest | null>(null);
  const fitNow = (map: MLMap, f: FitRequest, duration: number) => fitTo(map, container.current, f, duration);
  const propsRef = useRef(props);
  propsRef.current = props;
  const { settings } = useSettings();
  const dark = useIsDark();
  const [styleKind, setStyleKind] = useState<'online' | 'offline' | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  /** Vollbild: der ganze Trainingsbereich (Frage, Karte, Antworten) füllt den Bildschirm */
  const [fs, setFs] = useState(false);
  /** Anzahl eingebundener Kartenleisten (OrientationBar) – sie tragen den Vollbild-Knopf */
  const [bars, setBars] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const chrome = useMemo(
    (): Omit<MapChromeValue, 'fs'> => ({
      can: props.maximizable !== false,
      toggle: () => setFs((v) => !v),
      register: () => {
        setBars((n) => n + 1);
        return () => setBars((n) => n - 1);
      },
    }),
    [props.maximizable],
  );
  const chromeValue = useMemo(() => ({ ...chrome, fs }), [chrome, fs]);

  // ---- Overlay-Hilfen
  const applyLine = (map: MLMap, id: string, lines: LineOverlay[]) => {
    const src = `ov-${id}`;
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: lines.flatMap((l, i) =>
        l.coords.map((c) => ({ type: 'Feature' as const, properties: { i, color: l.color, width: l.width ?? 5, opacity: l.opacity ?? 0.9, casing: l.casing ? 1 : 0 }, geometry: { type: 'LineString' as const, coordinates: c } })),
      ),
    };
    const dash = lines.find((l) => l.dash)?.dash;
    if (map.getSource(src)) (map.getSource(src) as GeoJSONSource).setData(fc);
    else {
      map.addSource(src, { type: 'geojson', data: fc });
      map.addLayer({ id: `${src}-case`, type: 'line', source: src, filter: ['==', ['get', 'casing'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['+', ['get', 'width'], 4], 'line-opacity': 0.9 } });
      map.addLayer({ id: src, type: 'line', source: src, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': ['get', 'opacity'], ...(dash ? { 'line-dasharray': dash } : {}) } });
    }
  };
  const applyPoints = (map: MLMap, id: string, pts: PointOverlay[]) => {
    const src = `ov-${id}`;
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: pts.map((p) => ({ type: 'Feature', properties: { color: p.color, r: p.radius ?? 7, stroke: p.stroke ?? '#ffffff' }, geometry: { type: 'Point', coordinates: p.p } })),
    };
    if (map.getSource(src)) (map.getSource(src) as GeoJSONSource).setData(fc);
    else {
      map.addSource(src, { type: 'geojson', data: fc });
      map.addLayer({ id: src, type: 'circle', source: src, paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['get', 'r'], 'circle-stroke-color': ['get', 'stroke'], 'circle-stroke-width': 2.5 } });
    }
  };
  const applyAreas = (map: MLMap, id: string, areas: AreaOverlay[]) => {
    const src = `ov-${id}`;
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: areas.map((a) => ({ type: 'Feature', properties: { color: a.color, opacity: a.opacity ?? 0.14 }, geometry: { type: 'MultiPolygon', coordinates: a.polys } })),
    };
    if (map.getSource(src)) (map.getSource(src) as GeoJSONSource).setData(fc);
    else {
      map.addSource(src, { type: 'geojson', data: fc });
      map.addLayer({ id: `${src}-fill`, type: 'fill', source: src, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['get', 'opacity'] } });
      map.addLayer({ id: src, type: 'line', source: src, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
    }
  };
  const addBaseLayers = (map: MLMap, kind: 'online' | 'offline') => {
    const ds = propsRef.current.ds;
    ensureDopProtocol();
    if (!map.getSource('nrw-dop')) {
      map.addSource('nrw-dop', { type: 'raster', tiles: ['nrwdop://{z}/{x}/{y}'], tileSize: 256, minzoom: 5, maxzoom: 20, attribution: DOP_ATTRIBUTION });
      map.addLayer({ id: 'nrw-dop', type: 'raster', source: 'nrw-dop', layout: { visibility: propsRef.current.imagery ? 'visible' : 'none' } });
    }
    const col = dark ? ROAD_COLORS.dark : ROAD_COLORS.light;
    // Offline: eigenes Straßennetz als Basiskarte. Online + dunkel: zusätzlich darüber, weil die
    // dunkle Online-Karte Straßen in der Nahansicht nur sehr kontrastarm zeigt.
    if (ds && (kind === 'offline' || dark) && !map.getLayer('bisim-roads')) {
      ensureRoadsSource(map, ds);
      map.addLayer({ id: 'bisim-roads-case', type: 'line', source: 'bisim-roads', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': col.casing, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'k'], 2, 3, 1, 1.5, 0.8], 17, ['match', ['get', 'k'], 2, 16, 1, 11, 4]] } });
      map.addLayer({ id: 'bisim-roads', type: 'line', source: 'bisim-roads', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'k'], 2, col.major, 1, col.minor, col.path], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'k'], 2, 2, 1, 0.8, 0.4], 17, ['match', ['get', 'k'], 2, 13, 1, 9, 2.5]] } });
    }
    // Straßennetz über dem Luftbild: erst anlegen, wenn es gebraucht wird (spart Rechenzeit bei reinen Kartenansichten)
    if (ds && propsRef.current.imagery && settings.imageryRoads) ensureImageryRoads(map, ds, 'visible');
    if (ds && !map.getSource('bisim-districts')) {
      const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: ds.districts.map((d) => ({ type: 'Feature', properties: { name: d.name }, geometry: { type: 'MultiPolygon', coordinates: d.polys } })) };
      map.addSource('bisim-districts', { type: 'geojson', data: fc });
      map.addLayer({ id: 'bisim-districts', type: 'line', source: 'bisim-districts', layout: { visibility: settings.showDistrictBorders ? 'visible' : 'none' }, paint: { 'line-color': dark ? '#8d7bd6' : '#7a5fc9', 'line-width': 1.6, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } });
    }
  };
  const baseRef = useRef(addBaseLayers);
  baseRef.current = addBaseLayers;
  const reapplyOverlays = (map: MLMap) => {
    for (const [id, o] of overlays.current) {
      if (o.kind === 'line') applyLine(map, id, o.data as LineOverlay[]);
      else if (o.kind === 'area') applyAreas(map, id, o.data as AreaOverlay[]);
      else applyPoints(map, id, o.data as PointOverlay[]);
    }
  };

  // ---- Karte erzeugen
  useEffect(() => {
    if (!container.current) return;
    let map: MLMap;
    try {
      map = new maplibregl.Map({
        container: container.current,
        style: offlineStyle(dark),
        center: props.initial?.center ?? BI_CENTER,
        zoom: props.initial?.zoom ?? 11.5,
        bearing: props.initial?.bearing ?? 0,
        minZoom: 9,
        maxZoom: 19,
        maxBounds: [[8.2, 51.82], [8.85, 52.22]],
        attributionControl: { compact: true, customAttribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-Mitwirkende</a> (ODbL)' },
        dragRotate: true,
        pitchWithRotate: false,
        touchPitch: false,
        locale: {
          'NavigationControl.ResetBearing': 'Nordpfeil – die rote Spitze zeigt nach Norden. Antippen: Norden nach oben',
          'NavigationControl.ZoomIn': 'Vergrößern',
          'NavigationControl.ZoomOut': 'Verkleinern',
        },
      });
    } catch (e) {
      setMapError(`Die Karte konnte nicht gestartet werden (WebGL nicht verfügbar?): ${(e as Error).message}`);
      return;
    }
    navCtl.current = { ctl: navControl(props.compass !== false), compass: props.compass !== false };
    map.addControl(navCtl.current.ctl, 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    setDragZoomDirection(map, settings.zoomDragUp);
    mapRef.current = map;
    // für automatische Tests: Kartenzustand (Ebenen) prüfbar
    (container.current as HTMLDivElement & { __bisimMap?: MLMap }).__bisimMap = map;
    const handle: MapHandle = {
      map,
      setLines(id, lines) {
        overlays.current.set(id, { kind: 'line', data: lines });
        if (map.isStyleLoaded() || map.getStyle()) applyLine(map, id, lines);
      },
      setPoints(id, pts) {
        overlays.current.set(id, { kind: 'point', data: pts });
        if (map.getStyle()) applyPoints(map, id, pts);
      },
      setAreas(id, areas) {
        overlays.current.set(id, { kind: 'area', data: areas });
        if (map.getStyle()) applyAreas(map, id, areas);
      },
      setLabels(id, list) {
        labels.current.get(id)?.forEach((m) => m.remove());
        const markers = list.map((l) => {
          const el = document.createElement('div');
          el.className = `map-label tone-${l.tone ?? 'neutral'}`;
          el.textContent = l.text;
          const place = l.towards === undefined ? { anchor: 'bottom' as const, offset: [0, -8] as [number, number] } : { anchor: OUTWARD[sectorOf(l.towards)] };
          return new maplibregl.Marker({ element: el, ...place }).setLngLat(l.p).addTo(map);
        });
        labels.current.set(id, markers);
      },
      clear(id) {
        const ids = id ? [id] : [...overlays.current.keys()];
        for (const i of ids) {
          overlays.current.delete(i);
          const src = `ov-${i}`;
          for (const l of [`${src}-case`, `${src}-fill`, src]) if (map.getLayer(l)) map.removeLayer(l);
          if (map.getSource(src)) map.removeSource(src);
        }
        const lids = id ? [id] : [...labels.current.keys()];
        for (const i of lids) {
          labels.current.get(i)?.forEach((m) => m.remove());
          labels.current.delete(i);
        }
      },
      fit(points, opts = {}) {
        let b: [number, number, number, number];
        if (points.length === 4 && typeof points[0] === 'number') b = points as [number, number, number, number];
        else {
          const pts = points as LngLat[];
          if (!pts.length) return;
          b = [Infinity, Infinity, -Infinity, -Infinity];
          for (const [x, y] of pts) b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
        }
        const bearing = opts.bearing ?? map.getBearing();
        const duration = opts.duration ?? 500;
        lastFit.current = { b, padding: opts.padding, maxZoom: opts.maxZoom, bearing, until: performance.now() + duration + 300 };
        fitNow(map, lastFit.current, duration);
      },
      metersPerPixel() {
        const lat = map.getCenter().lat;
        return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
      },
      setBearing(b, duration = 450) {
        map.easeTo({ bearing: b, duration });
      },
      setArrow(id, p, heading = 0) {
        // vorhandenen Pfeil verschieben statt neu anlegen (flüssige Animation)
        const ex = labels.current.get(`arrow-${id}`);
        if (p && ex?.length === 1) {
          ex[0].setLngLat(p).setRotation(heading);
          return;
        }
        ex?.forEach((m) => m.remove());
        labels.current.delete(`arrow-${id}`);
        if (!p) return;
        const el = document.createElement('div');
        el.className = 'map-arrow';
        el.innerHTML = '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><circle cx="20" cy="20" r="17" fill="rgba(232,89,12,.18)"/><path d="M20 4 L30 30 L20 24 L10 30 Z" fill="#e8590c" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
        const m = new maplibregl.Marker({ element: el, rotation: heading, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(p).addTo(map);
        labels.current.set(`arrow-${id}`, [m]);
      },
    };
    // Antippen wird erst nach kurzer Wartezeit als Antwort weitergegeben: folgt ein zweiter Tipp (Doppeltipp-Zoom,
    // Doppeltipp-und-Ziehen) oder beginnt eine Zoom-/Drehbewegung, ist es eine Kartengeste – keine Antwort.
    // Ein Doppeltipp liegt nur vor, wenn der zweite Tipp nah am ersten ist (wie MapLibre: 30 px); zwei schnelle Tipps
    // an verschiedenen Stellen (z. B. Zwischenpunkte setzen) sind zwei Antworten.
    let pendingTap: ReturnType<typeof setTimeout> | null = null;
    let pendingFire: (() => void) | null = null;
    let tapAt = 0;
    let tapPt = { x: 0, y: 0 };
    const NEAR = 30;
    const cancelTap = () => {
      if (pendingTap) clearTimeout(pendingTap);
      pendingTap = null;
      pendingFire = null;
    };
    const flushTap = () => {
      const f = pendingFire;
      cancelTap();
      f?.();
    };
    map.on('click', (e) => {
      if (propsRef.current.drawMode) return;
      if (pendingTap) {
        if (Math.hypot(e.point.x - tapPt.x, e.point.y - tapPt.y) <= NEAR) {
          cancelTap(); // zweiter Tipp an derselben Stelle: Doppeltipp
          return;
        }
        flushTap(); // weit entfernt: erster Tipp war eine eigene Antwort
      }
      const p: LngLat = [e.lngLat.lng, e.lngLat.lat];
      const mpp = handle.metersPerPixel();
      tapAt = Date.now();
      tapPt = { x: e.point.x, y: e.point.y };
      pendingFire = () => propsRef.current.onClick?.(p, mpp);
      pendingTap = setTimeout(flushTap, TAP_DELAY);
    });
    container.current.addEventListener('pointerdown', (ev) => {
      if (!pendingTap || Date.now() - tapAt >= TAP_DELAY || !container.current) return;
      const r = container.current.getBoundingClientRect();
      if (Math.hypot(ev.clientX - r.left - tapPt.x, ev.clientY - r.top - tapPt.y) <= NEAR) cancelTap();
    });
    map.on('dblclick', cancelTap);
    // Ändert sich die Kartengröße während/kurz nach einem Zoom auf einen Ausschnitt (z. B. weil die Rückmeldung
    // erscheint), bricht MapLibre die Kamerafahrt ab – dann den Ausschnitt für die neue Größe sofort setzen.
    map.on('resize', () => {
      const f = lastFit.current;
      if (f && performance.now() < f.until) fitNow(map, f, 0);
    });
    // Eine Kartengeste beendet den Wunsch (kein Zurückspringen danach)
    const userMove = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) lastFit.current = null;
    };
    map.on('dragstart', userMove);
    map.on('zoomstart', userMove);
    map.on('rotatestart', userMove);
    // nur Gesten des Nutzers – ein gerade laufender automatischer Zoom (z. B. auf die Aufgabe) verwirft keinen Tipp
    map.on('zoomstart', (e) => {
      if (e.originalEvent) cancelTap();
    });
    map.on('rotatestart', (e) => {
      if (e.originalEvent) cancelTap();
    });
    map.on('rotate', () => propsRef.current.onBearingChange?.(map.getBearing()));
    map.on('style.load', () => {
      baseRef.current(map, (map as unknown as { _bisimKind?: 'online' | 'offline' })._bisimKind ?? 'offline');
      reapplyOverlays(map);
      knownRef.current(map);
    });
    // Quellenangabe auf schmalen Karten eingeklappt halten (über ⓘ jederzeit aufklappbar)
    let attribTouched = false;
    const collapseAttrib = () => {
      if (attribTouched || (container.current?.clientWidth ?? 0) >= 640) return;
      const el = container.current?.querySelector('.maplibregl-ctrl-attrib');
      el?.classList.remove('maplibregl-compact-show');
      el?.removeAttribute('open');
    };
    container.current.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest?.('.maplibregl-ctrl-attrib-button')) attribTouched = true;
    });
    map.on('styledata', () => setTimeout(collapseAttrib, 0));
    map.once('load', () => {
      collapseAttrib();
      propsRef.current.onReady?.(handle);
    });
    return () => {
      map.remove();
      mapRef.current = null;
      overlays.current.clear();
      labels.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Stil wählen (online mit Rückfall auf offline)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let alive = true;
    const want = settings.basemap === 'offline' || (settings.basemap === 'auto' && typeof navigator !== 'undefined' && !navigator.onLine) ? 'offline' : 'online';
    (async () => {
      let style = offlineStyle(dark);
      let kind: 'online' | 'offline' = 'offline';
      if (want === 'online') {
        try {
          style = await fetchOnlineStyle(dark);
          kind = 'online';
        } catch {
          kind = 'offline';
        }
      }
      if (!alive) return;
      (map as unknown as { _bisimKind?: string })._bisimKind = kind;
      setStyleKind(kind);
      map.setStyle(style, { diff: false });
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.basemap, dark, props.ds]);

  // ---- Sichtbare Höhe des Trainingsbereichs für das Layout (Seitenleiste scrollt, Karte bleibt stehen)
  useEffect(() => {
    const tr = wrapRef.current?.closest('.trainer') as HTMLElement | null;
    if (!tr || typeof ResizeObserver === 'undefined') return;
    const set = () => tr.style.setProperty('--trainer-h', `${tr.clientHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(tr);
    return () => ro.disconnect();
  }, []);

  // ---- Doppeltippen-und-Ziehen: Richtung nach Einstellung
  useEffect(() => {
    if (mapRef.current) setDragZoomDirection(mapRef.current, settings.zoomDragUp);
  }, [settings.zoomDragUp]);

  // ---- Vollbild: Trainingsbereich (Frage, Karte, Antworten, Rückmeldung) füllt den Bildschirm. Kartenausschnitt,
  // Zoom, Drehung und der ganze Trainingszustand bleiben erhalten (dieselbe Karte, nichts wird neu aufgebaut).
  useEffect(() => {
    const map = mapRef.current;
    requestAnimationFrame(() => map?.resize());
    if (!fs) return;
    const target = (wrapRef.current?.closest('.trainer') as HTMLElement | null) ?? wrapRef.current;
    target?.classList.add('fs-active');
    document.body.classList.add('app-fullscreen');
    // Browser-Vollbild (Android: Statusleiste und Browserleiste weg) – wo erlaubt; sonst reicht die Darstellung
    let docFs = false;
    try {
      if (document.fullscreenEnabled && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement
          .requestFullscreen({ navigationUI: 'hide' })
          .then(() => {
            docFs = true;
          })
          .catch(() => {});
      }
    } catch {
      /* nicht unterstützt */
    }
    // Zurück-Taste (Android) beendet das Vollbild statt die Seite zu verlassen
    let pushed = false;
    try {
      history.pushState({ ...(history.state ?? {}), bisimMapMax: true }, '');
      pushed = true;
    } catch {
      /* ohne History weiter */
    }
    const onPop = () => {
      pushed = false;
      setFs(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFs(false);
    };
    const onFsChange = () => {
      if (docFs && !document.fullscreenElement) setFs(false);
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      target?.classList.remove('fs-active');
      document.body.classList.remove('app-fullscreen');
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      if (pushed && history.state?.bisimMapMax) history.back();
      requestAnimationFrame(() => map?.resize());
    };
  }, [fs]);

  // ---- Beschriftung bekannter Straßen (Symbol-Ebene entlang der Linie)
  const labelsFc = useRef<GeoJSON.FeatureCollection>({ type: 'FeatureCollection', features: [] });
  const applyKnownLabels = (map: MLMap) => {
    if (!map.getStyle()?.glyphs) return;
    if (map.getSource('known-labels')) (map.getSource('known-labels') as GeoJSONSource).setData(labelsFc.current);
    else {
      map.addSource('known-labels', { type: 'geojson', data: labelsFc.current });
      map.addLayer({
        id: 'known-labels', type: 'symbol', source: 'known-labels', minzoom: 13,
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'symbol-spacing': 350, 'text-max-angle': 40 },
        paint: { 'text-color': dark ? '#d6e4ff' : '#1d3557', 'text-halo-color': dark ? '#10151c' : '#ffffff', 'text-halo-width': 1.6 },
      });
    }
  };
  const knownRef = useRef(applyKnownLabels);
  knownRef.current = applyKnownLabels;
  useEffect(() => {
    const map = mapRef.current;
    const ds = props.ds;
    if (!map || !ds) return;
    labelsFc.current = {
      type: 'FeatureCollection',
      features: (props.streetLabels ?? []).flatMap((i) =>
        ds.streets[i].e.map((eid) => ({ type: 'Feature' as const, properties: { name: ds.streets[i].name }, geometry: { type: 'LineString' as const, coordinates: ds.edges[eid].coords } })),
      ),
    };
    if (map.isStyleLoaded()) knownRef.current(map);
    // sonst übernimmt das style.load-Ereignis
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.streetLabels, props.ds]);

  // ---- Luftbild ein/aus; Straßennetz auf Wunsch (Standard) als schmale Linien darüber
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const vis = props.imagery ? 'visible' : 'none';
    if (map.getLayer('nrw-dop')) map.setLayoutProperty('nrw-dop', 'visibility', vis);
    // flächige Basis-Straßen (Offline-/Dunkelkarte) würden das Bild verdecken → dort die schmalen Luftbild-Linien
    for (const l of ['bisim-roads-case', 'bisim-roads']) if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', props.imagery ? 'none' : 'visible');
    const roadsVis = props.imagery && settings.imageryRoads ? 'visible' : 'none';
    if (roadsVis === 'visible' && props.ds) {
      try {
        ensureImageryRoads(map, props.ds, 'visible');
      } catch {
        /* Stil lädt noch – wird beim Laden des Stils angelegt */
      }
    }
    for (const l of IMAGERY_ROAD_LAYERS) if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', roadsVis);
  }, [props.imagery, styleKind, settings.imageryRoads]);

  // ---- Bezirksgrenzen ein/aus
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer('bisim-districts')) map.setLayoutProperty('bisim-districts', 'visibility', settings.showDistrictBorders && props.showDistricts !== false ? 'visible' : 'none');
  }, [settings.showDistrictBorders, props.showDistricts, styleKind]);

  // ---- Rotation erlauben/sperren
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (props.allowRotate) {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
    }
  }, [props.allowRotate]);

  // ---- Nordpfeil ein-/ausblenden (z. B. erst nach der Antwort auf die Frage nach der Himmelsrichtung)
  useEffect(() => {
    const map = mapRef.current;
    const want = props.compass !== false;
    if (!map || !navCtl.current || navCtl.current.compass === want) return;
    map.removeControl(navCtl.current.ctl);
    navCtl.current = { ctl: navControl(want), compass: want };
    map.addControl(navCtl.current.ctl, 'top-right');
  }, [props.compass]);

  // ---- Zeichenmodus
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const el = map.getCanvasContainer();
    if (!props.drawMode) {
      map.dragPan.enable();
      map.touchZoomRotate.enable();
      if (!propsRef.current.allowRotate) map.touchZoomRotate.disableRotation();
      map.doubleClickZoom.enable();
      el.style.cursor = '';
      el.style.touchAction = '';
      return;
    }
    // Ein Finger zeichnet, zwei Finger verschieben/zoomen die Karte weiterhin
    map.dragPan.disable();
    map.touchZoomRotate.enable();
    if (!propsRef.current.allowRotate) map.touchZoomRotate.disableRotation();
    map.doubleClickZoom.disable();
    el.style.cursor = 'crosshair';
    el.style.touchAction = 'none';
    let pointer: number | null = null;
    const active = new Set<number>();
    let multi = false;
    let stroke: LngLat[] = [];
    let lastPx: [number, number] | null = null;
    const pos = (e: PointerEvent): [number, number] => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const clearLive = () => {
      overlays.current.delete('draw-live');
      if (map.getSource('ov-draw-live')) (map.getSource('ov-draw-live') as GeoJSONSource).setData({ type: 'FeatureCollection', features: [] });
    };
    const live = (st: LngLat[]) => {
      const data: LineOverlay[] = [{ coords: [st], color: '#e8590c', width: 5, opacity: 0.9 }];
      overlays.current.set('draw-live', { kind: 'line', data });
      applyLine(map, 'draw-live', data);
    };
    const down = (e: PointerEvent) => {
      if (e.button > 0) return; // nur linke Maustaste / Finger / Stift
      active.add(e.pointerId);
      if (active.size > 1) {
        // zweiter Finger: Strich verwerfen, Karte bewegen lassen
        multi = true;
        pointer = null;
        stroke = [];
        clearLive();
        return;
      }
      if (multi || pointer !== null) return;
      pointer = e.pointerId;
      el.setPointerCapture?.(e.pointerId);
      const px = pos(e);
      lastPx = px;
      const ll = map.unproject(px);
      stroke = [[ll.lng, ll.lat]];
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer || multi) return;
      const px = pos(e);
      if (lastPx && Math.hypot(px[0] - lastPx[0], px[1] - lastPx[1]) < 4) return;
      lastPx = px;
      const ll = map.unproject(px);
      stroke.push([ll.lng, ll.lat]);
      live(stroke);
    };
    const up = (e: PointerEvent) => {
      active.delete(e.pointerId);
      if (!active.size) multi = false;
      if (e.pointerId !== pointer) return;
      pointer = null;
      if (stroke.length > 1) propsRef.current.onStroke?.(stroke);
      stroke = [];
      clearLive();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [props.drawMode]);

  return (
    <MapChrome.Provider value={chromeValue}>
    <div ref={wrapRef} className={`map-wrap ${props.className ?? ''} ${fs ? 'fs-on' : ''}`}>
      <div ref={container} className="map" aria-label={props.label ?? 'Karte'} data-testid="map" data-style={styleKind ?? ''} data-imagery={props.imagery ? '1' : '0'} />
      {mapError && <div className="map-error">{mapError}</div>}
      {chrome.can && bars === 0 && (
        <div className="map-tl">
          <FullscreenButton />
        </div>
      )}
      {props.children}
      {styleKind === 'offline' && settings.basemap !== 'offline' && <div className="map-badge" title="Online-Karte nicht erreichbar">Offline-Karte</div>}
    </div>
    </MapChrome.Provider>
  );
}
