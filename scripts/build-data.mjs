#!/usr/bin/env node
/**
 * BI-SIM Datenimport
 * -------------------
 * Liest einen OpenStreetMap-Extrakt und erzeugt die kompakten Datendateien,
 * die die App unter public/data/ lädt:
 *
 *   network.json        Straßengraph (Knoten, Kanten, Geometrien) für Karte, Routing, Map-Matching
 *   streets.json        Lernobjekte "Straße" (gleichnamige Straßen an verschiedenen Orten = getrennte Objekte)
 *   intersections.json  Kreuzungen zwischen benannten Straßen
 *   districts.geojson   Stadtbezirke (falls in den Daten vorhanden)
 *   meta.json           Quelle, Datum, Zählwerte, Prüfbericht
 *
 * Eingaben (automatisch erkannt):
 *   data/raw/Bielefeld.osm.gz          OSM-XML (z. B. BBBike-Extrakt)  -> bevorzugt, vollständig
 *   data/raw/*.geojson                 Overpass-Turbo-Export (nur Straßen, Fallback)
 *
 * Aufruf:  node scripts/build-data.mjs [--input <datei>] [--out public/data]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';

// ---------------------------------------------------------------- Konfiguration
const CITY_NAME = 'Bielefeld';
const ROAD_CLASSES = {
  // Klasse: [Rang (1 = wichtig), Standardtempo km/h, für Autos?]
  motorway: [1, 110, true], trunk: [1, 80, true], primary: [1, 50, true],
  motorway_link: [2, 60, true], trunk_link: [2, 50, true], primary_link: [2, 40, true],
  secondary: [2, 50, true], secondary_link: [3, 40, true],
  tertiary: [3, 40, true], tertiary_link: [3, 30, true],
  unclassified: [4, 40, true], road: [4, 30, true],
  residential: [4, 30, true], living_street: [5, 10, true],
  service: [5, 15, true], pedestrian: [5, 5, false],
};
export const CLASS_LIST = Object.keys(ROAD_CLASSES);
const MERGE_DISTANCE_M = 150; // gleichnamige Teilstücke näher als dies gelten als eine Straße

// ---------------------------------------------------------------- Geo-Helfer
const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
export function haversine(a, b) {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** polys: Array von Polygonen, jedes [outerRing, ...innerRings] */
function pointInMultiPolygon(pt, polys, bbox) {
  if (bbox && (pt[0] < bbox[0] || pt[0] > bbox[2] || pt[1] < bbox[1] || pt[1] > bbox[3])) return false;
  for (const poly of polys) {
    if (pointInRing(pt, poly[0]) && !poly.slice(1).some((h) => pointInRing(pt, h))) return true;
  }
  return false;
}
function bboxOf(coords) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of coords) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}
function polyBbox(polys) {
  return bboxOf(polys.flatMap((p) => p[0]));
}
function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}
/** Fügt Wegstücke (Arrays von Koordinaten) zu geschlossenen Ringen zusammen. */
export function assembleRings(lines) {
  const pool = lines.filter((l) => l.length >= 2).map((l) => l.slice());
  const rings = [];
  const key = (c) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`;
  while (pool.length) {
    let ring = pool.shift();
    let guard = 0;
    while (key(ring[0]) !== key(ring[ring.length - 1]) && guard++ < 10000) {
      const end = key(ring[ring.length - 1]);
      const idx = pool.findIndex((l) => key(l[0]) === end || key(l[l.length - 1]) === end);
      if (idx < 0) break;
      const next = pool.splice(idx, 1)[0];
      if (key(next[0]) !== end) next.reverse();
      ring = ring.concat(next.slice(1));
    }
    if (ring.length >= 4 && key(ring[0]) === key(ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}
/** Baut Polygone aus äußeren und inneren Ringen. */
function buildPolygons(outerLines, innerLines) {
  const outers = assembleRings(outerLines);
  const inners = assembleRings(innerLines);
  const polys = outers.map((o) => [o]);
  for (const inner of inners) {
    const host = polys.find((p) => pointInRing(inner[0], p[0]));
    if (host) host.push(inner);
  }
  return polys;
}

// ---------------------------------------------------------------- Einlesen OSM-XML
const decode = (s) =>
  s.replace(/&(quot|amp|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
    const map = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>' };
    if (map[e]) return map[e];
    if (e[1] === 'x' || e[1] === 'X') return String.fromCodePoint(parseInt(e.slice(2), 16));
    return String.fromCodePoint(parseInt(e.slice(1), 10));
  });
const attr = (line, name) => {
  const m = line.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decode(m[1]) : undefined;
};
function lineReader(file) {
  const stream = fs.createReadStream(file);
  const input = file.endsWith('.gz') ? stream.pipe(zlib.createGunzip()) : stream;
  return readline.createInterface({ input, crlfDelay: Infinity });
}

async function readOsmXml(file) {
  // Durchgang 1: Wege und Relationen. Knoten werden übersprungen.
  const highwayWays = [];
  const otherWays = new Map(); // Kandidaten für Grenzlinien (unmarkierte oder boundary-Wege)
  const relations = [];
  const restrictions = [];
  let cur = null;
  let maxTs = '';
  for await (const line of lineReader(file)) {
    const t = line.trimStart();
    if (t.startsWith('<node')) continue;
    if (t.startsWith('<way ')) {
      cur = { type: 'way', id: Number(attr(t, 'id')), nodes: [], tags: {} };
      const ts = attr(t, 'timestamp');
      if (ts && ts > maxTs) maxTs = ts;
      if (t.endsWith('/>')) cur = null;
    } else if (t.startsWith('<relation ')) {
      cur = { type: 'relation', id: Number(attr(t, 'id')), members: [], tags: {} };
      if (t.endsWith('/>')) cur = null;
    } else if (cur && t.startsWith('<nd ')) {
      cur.nodes.push(Number(attr(t, 'ref')));
    } else if (cur && t.startsWith('<member ')) {
      cur.members.push({ type: attr(t, 'type'), ref: Number(attr(t, 'ref')), role: attr(t, 'role') || '' });
    } else if (cur && t.startsWith('<tag ')) {
      cur.tags[attr(t, 'k')] = attr(t, 'v');
    } else if (cur && (t.startsWith('</way>') || t.startsWith('</relation>'))) {
      if (cur.type === 'way') {
        const hw = cur.tags.highway;
        const keep = hw && ROAD_CLASSES[hw] && (hw !== 'service' || cur.tags.name) && (cur.tags.area !== 'yes' || (hw === 'pedestrian' && cur.tags.name));
        if (keep) {
          highwayWays.push(cur);
        } else if (Object.keys(cur.tags).length === 0 || cur.tags.boundary === 'administrative') {
          otherWays.set(cur.id, cur.nodes);
        }
      } else {
        const tg = cur.tags;
        if (tg.boundary === 'administrative' && ['6', '9', '10'].includes(tg.admin_level)) relations.push(cur);
        else if (tg.type === 'restriction' && !tg['restriction:conditional']) {
          const kind = tg.restriction || tg['restriction:motorcar'] || tg['restriction:motor_vehicle'];
          const except = (tg.except || '').split(';').map((x) => x.trim());
          const from = cur.members.find((m) => m.role === 'from' && m.type === 'way');
          const via = cur.members.filter((m) => m.role === 'via');
          const to = cur.members.find((m) => m.role === 'to' && m.type === 'way');
          if (kind && from && to && !except.includes('motorcar')) {
            restrictions.push({ kind, from: from.ref, to: to.ref, via: via.length === 1 && via[0].type === 'node' ? via[0].ref : null });
          }
        }
      }
      cur = null;
    }
  }
  // Durchgang 1b: fehlende Grenzwege (z. B. Flüsse oder Straßen als Grenzlinie) gezielt nachladen
  const relevantRels = relations;
  const highwayIds = new Set(highwayWays.map((w) => w.id));
  const missingMembers = new Set();
  for (const r of relevantRels)
    for (const m of r.members) if (m.type === 'way' && !otherWays.has(m.ref) && !highwayIds.has(m.ref)) missingMembers.add(m.ref);
  if (missingMembers.size) {
    let w = null;
    for await (const line of lineReader(file)) {
      const t = line.trimStart();
      if (t.startsWith('<node')) continue;
      if (t.startsWith('<relation')) break;
      if (t.startsWith('<way ')) {
        const id = Number(attr(t, 'id'));
        w = missingMembers.has(id) ? { id, nodes: [] } : null;
      } else if (w && t.startsWith('<nd ')) w.nodes.push(Number(attr(t, 'ref')));
      else if (w && t.startsWith('</way>')) { otherWays.set(w.id, w.nodes); w = null; }
    }
  }
  // Benötigte Knoten bestimmen
  const needed = new Set();
  for (const w of highwayWays) for (const n of w.nodes) needed.add(n);
  for (const r of relevantRels)
    for (const m of r.members) if (m.type === 'way' && otherWays.has(m.ref)) for (const n of otherWays.get(m.ref)) needed.add(n);
  // Durchgang 2: Knotenkoordinaten
  const coords = new Map();
  for await (const line of lineReader(file)) {
    const t = line.trimStart();
    if (t.startsWith('<way')) break; // Knoten stehen in OSM-Dateien vor den Wegen
    if (!t.startsWith('<node ')) continue;
    const id = Number(attr(t, 'id'));
    if (!needed.has(id)) continue;
    coords.set(id, [Number(attr(t, 'lon')), Number(attr(t, 'lat'))]);
  }
  // Highway-Wege mit Koordinaten
  const ways = [];
  let missingNodes = 0;
  for (const w of highwayWays) {
    const pts = [];
    const keys = [];
    for (const n of w.nodes) {
      const c = coords.get(n);
      if (!c) { missingNodes++; continue; }
      pts.push(c);
      keys.push(String(n));
    }
    ways.push({ id: w.id, tags: w.tags, coords: pts, keys });
  }
  // Grenzen
  const wayCoords = (id) => {
    const nodes = otherWays.get(id) || highwayWays.find((w) => w.id === id)?.nodes;
    if (!nodes) return null;
    const pts = nodes.map((n) => coords.get(n)).filter(Boolean);
    return pts.length === nodes.length ? pts : null;
  };
  const boundaries = [];
  for (const r of relevantRels) {
    const outer = [];
    const inner = [];
    let missing = 0;
    for (const m of r.members) {
      if (m.type !== 'way') continue;
      const c = wayCoords(m.ref);
      if (!c) { missing++; continue; }
      (m.role === 'inner' ? inner : outer).push(c);
    }
    const polys = buildPolygons(outer, inner);
    boundaries.push({ id: r.id, name: r.tags.name, level: Number(r.tags.admin_level), polys, missing, tags: r.tags });
  }
  return { ways, boundaries, restrictions, osmTimestamp: maxTs, missingNodes, source: path.basename(file) };
}

// ---------------------------------------------------------------- Einlesen GeoJSON (Overpass Turbo)
function readGeoJson(file) {
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ways = [];
  const boundaries = [];
  for (const f of d.features || []) {
    const p = f.properties || {};
    const g = f.geometry;
    if (!g) continue;
    if (p.boundary === 'administrative' && (g.type === 'Polygon' || g.type === 'MultiPolygon')) {
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      boundaries.push({ id: f.id, name: p.name, level: Number(p.admin_level), polys, missing: 0, tags: p });
      continue;
    }
    if (!p.highway) continue;
    let lines = [];
    if (g.type === 'LineString') lines = [g.coordinates];
    else if (g.type === 'MultiLineString') lines = g.coordinates;
    else if (g.type === 'Polygon') lines = [g.coordinates[0]]; // z. B. Fußgängerzone als Fläche
    for (const coords of lines) {
      ways.push({
        id: Number(String(f.id || p['@id'] || '0').replace(/\D/g, '')),
        tags: p,
        coords,
        keys: coords.map((c) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`),
      });
    }
  }
  return { ways, boundaries, osmTimestamp: d.timestamp || '', missingNodes: 0, source: path.basename(file) };
}

// ---------------------------------------------------------------- Aufbereitung
function onewayOf(tags) {
  const o = tags.oneway;
  if (o === 'yes' || o === '1' || o === 'true') return 1;
  if (o === '-1' || o === 'reverse') return -1;
  if (o === 'no') return 0;
  if (tags.junction === 'roundabout' || tags.junction === 'circular') return 1;
  if (tags.highway === 'motorway' || tags.highway === 'motorway_link') return 1;
  return 0;
}
function carAllowed(tags) {
  const cls = ROAD_CLASSES[tags.highway];
  if (!cls || !cls[2]) return false;
  const deny = ['no', 'private', 'agricultural', 'forestry', 'delivery'];
  if (deny.includes(tags.motor_vehicle) || deny.includes(tags.motorcar)) return false;
  if (deny.includes(tags.access) && !['yes', 'destination', 'permissive'].includes(tags.motor_vehicle || tags.motorcar)) return false;
  return true;
}
function speedOf(tags) {
  const m = String(tags.maxspeed || '').match(/^(\d+)/);
  if (m) return Math.max(5, Math.min(130, Number(m[1])));
  if (tags.maxspeed === 'DE:urban') return 50;
  if (tags.maxspeed === 'DE:rural') return 100;
  if (tags.maxspeed === 'walk' || tags.maxspeed === 'DE:living_street') return 7;
  return ROAD_CLASSES[tags.highway]?.[1] ?? 30;
}
function slug(s) {
  return s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function buildDataset(input, opts = {}) {
  const report = { source: input.source, osmTimestamp: input.osmTimestamp, warnings: [] };
  report.missingNodeRefs = input.missingNodes;

  // Stadtgrenze und Bezirke
  const city = input.boundaries.find((b) => b.level === 6 && b.name === CITY_NAME && b.polys.length);
  const cityBbox = city ? polyBbox(city.polys) : null;
  const districtsAll = input.boundaries.filter((b) => (b.level === 9 || b.level === 10) && b.polys.length && b.name);
  // nur Bezirke innerhalb der Stadt
  const inCity = (b) => !city || pointInMultiPolygon(centroidOfRing(b.polys[0][0]), city.polys, cityBbox);
  const bezirke = districtsAll.filter((b) => b.level === 9 && inCity(b));
  let stadtteile = districtsAll.filter((b) => b.level === 10 && inCity(b));
  if (stadtteile.length && city) {
    const cover = stadtteile.reduce((a, b) => a + b.polys.reduce((x, p) => x + ringArea(p[0]), 0), 0) / city.polys.reduce((x, p) => x + ringArea(p[0]), 0);
    if (cover < 0.9) {
      report.warnings.push(`Stadtteilgrenzen (admin_level 10) decken nur ${Math.round(cover * 100)} % der Stadt ab und werden daher nicht verwendet: ${stadtteile.map((b) => b.name).join(', ')}`);
      stadtteile = [];
    }
  }
  for (const b of [...bezirke, ...stadtteile]) b.bbox = polyBbox(b.polys);
  if (!city) report.warnings.push('Keine Stadtgrenze in den Daten – es werden alle Straßen der Eingabedatei verwendet.');
  if (!bezirke.length) report.warnings.push('Keine Stadtbezirksgrenzen (admin_level 9) gefunden – Bezirkszuordnung nicht möglich.');
  const incomplete = [...bezirke, ...stadtteile].filter((b) => b.missing > 0).map((b) => b.name);
  if (incomplete.length) report.warnings.push(`Grenzen mit fehlenden Teilstücken: ${incomplete.join(', ')}`);

  // Wege filtern
  let invalid = 0;
  let outside = 0;
  const ways = [];
  for (const w of input.ways) {
    const valid = w.coords.length >= 2 && w.coords.every((c) => Number.isFinite(c[0]) && Number.isFinite(c[1]));
    if (!valid) { invalid++; continue; }
    if (city && !w.coords.some((c, i) => (i % 3 === 0 || i === w.coords.length - 1) && pointInMultiPolygon(c, city.polys, cityBbox))) { outside++; continue; }
    if (!ROAD_CLASSES[w.tags.highway]) continue;
    ways.push(w);
  }
  // Wege direkt an der Stadtgrenze ergänzen, die an behaltene Wege anschließen (Fortsetzung ins Umland)
  if (city) {
    const keptKeys = new Set(ways.flatMap((w) => w.keys));
    const kept = new Set(ways);
    let border = 0;
    for (const w of input.ways) {
      if (kept.has(w) || w.coords.length < 2 || !ROAD_CLASSES[w.tags.highway]) continue;
      if (w.keys.some((k) => keptKeys.has(k))) { ways.push(w); border++; outside--; }
    }
    report.waysAtCityBorder = border;
  }
  report.waysInput = input.ways.length;
  report.waysInvalidGeometry = invalid;
  report.waysOutsideCity = outside;
  report.waysUsed = ways.length;
  report.waysWithoutName = ways.filter((w) => !w.tags.name).length;

  // Knoten-Gebrauch zählen -> Graphknoten
  const use = new Map();
  for (const w of ways) w.keys.forEach((k, i) => {
    const isEnd = i === 0 || i === w.keys.length - 1;
    use.set(k, (use.get(k) || 0) + (isEnd ? 2 : 1));
  });
  const nodeIndex = new Map();
  const nodes = [];
  const getNode = (k, c) => {
    let i = nodeIndex.get(k);
    if (i === undefined) { i = nodes.length; nodeIndex.set(k, i); nodes.push(c); }
    return i;
  };
  // Kanten
  const edges = [];
  const nameOfEdge = [];
  for (const w of ways) {
    const t = w.tags;
    const cls = CLASS_LIST.indexOf(t.highway);
    const flags = (carAllowed(t) ? 1 : 0) | (onewayOf(t) === 1 ? 2 : 0) | (onewayOf(t) === -1 ? 4 : 0) | (t.junction === 'roundabout' ? 8 : 0);
    const speed = speedOf(t);
    let start = 0;
    for (let i = 1; i < w.keys.length; i++) {
      const isVertex = i === w.keys.length - 1 || (use.get(w.keys[i]) || 0) > 1;
      if (!isVertex) continue;
      const seg = w.coords.slice(start, i + 1);
      const keys = w.keys.slice(start, i + 1);
      if (keys[0] !== keys[keys.length - 1] || seg.length > 2) {
        let len = 0;
        for (let j = 1; j < seg.length; j++) len += haversine(seg[j - 1], seg[j]);
        if (len > 0.05) {
          edges.push({ from: getNode(keys[0], seg[0]), to: getNode(keys[keys.length - 1], seg[seg.length - 1]), cls, flags, speed, len, geom: seg, wayId: w.id, ref: t.ref || '' });
          nameOfEdge.push(t.name || '');
        }
      }
      start = i;
    }
  }
  report.nodes = nodes.length;
  report.edges = edges.length;

  // ---- Abbiegeverbote (OSM-Relationen type=restriction, nur mit Knoten als "via")
  const restrOut = [];
  let restrSkipped = 0;
  if (input.restrictions?.length) {
    const edgesByWay = new Map();
    edges.forEach((e, i) => { if (!edgesByWay.has(e.wayId)) edgesByWay.set(e.wayId, []); edgesByWay.get(e.wayId).push(i); });
    const atNode = (wayId, n) => (edgesByWay.get(wayId) ?? []).filter((i) => edges[i].from === n || edges[i].to === n);
    for (const r of input.restrictions) {
      if (r.via === null) { restrSkipped++; continue; }
      const n = nodeIndex.get(String(r.via));
      if (n === undefined) continue; // außerhalb des Datensatzes
      const fromE = atNode(r.from, n);
      const toE = atNode(r.to, n);
      if (fromE.length !== 1 || !toE.length) { restrSkipped++; continue; }
      const only = r.kind.startsWith('only_');
      if (!only && !r.kind.startsWith('no_')) continue;
      // Bei Wegen, die am Via-Knoten durchlaufen (to-Weg mit 2 Kanten), gilt das Verbot/Gebot für die passende Kante:
      // bei "no_u_turn" (from == to) die Rückrichtung derselben Kante, sonst alle Kanten des to-Wegs an diesem Knoten.
      for (const t of r.from === r.to ? fromE : toE) restrOut.push([fromE[0], n, t, only ? 1 : 0]);
    }
  }
  report.turnRestrictions = restrOut.length;
  report.turnRestrictionsSkipped = restrSkipped;

  // Zusammenhang prüfen (größte Komponente)
  const parent = nodes.map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (const e of edges) { const a = find(e.from), b = find(e.to); if (a !== b) parent[a] = b; }
  const compSize = new Map();
  for (let i = 0; i < nodes.length; i++) { const r = find(i); compSize.set(r, (compSize.get(r) || 0) + 1); }
  const mainComp = [...compSize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  report.components = compSize.size;
  report.mainComponentShare = mainComp !== undefined ? +(compSize.get(mainComp) / nodes.length).toFixed(3) : 0;
  edges.forEach((e) => { e.main = find(e.from) === mainComp; });

  // Bezirkszuordnung für einen Punkt
  const districtOf = (pt) => bezirke.find((b) => pointInMultiPolygon(pt, b.polys, b.bbox))?.name || null;
  const stadtteilOf = (pt) => stadtteile.find((b) => pointInMultiPolygon(pt, b.polys, b.bbox))?.name || null;

  // ---- Straßen (Lernobjekte) bilden
  const byName = new Map();
  edges.forEach((e, i) => {
    const n = nameOfEdge[i];
    if (!n) return;
    if (!byName.has(n)) byName.set(n, []);
    byName.get(n).push(i);
  });
  const streets = [];
  const extStreets = []; // überwiegend außerhalb der Stadt: kein Lernobjekt, Name nur zur Anzeige
  const edgeStreet = new Int32Array(edges.length).fill(-1);
  for (const [name, eIdx] of byName) {
    // Union-Find über gemeinsame Knoten
    const p = new Map();
    const f = (x) => { while (p.get(x) !== x) { p.set(x, p.get(p.get(x))); x = p.get(x); } return x; };
    const add = (x) => { if (!p.has(x)) p.set(x, x); };
    for (const i of eIdx) { const e = edges[i]; add(e.from); add(e.to); const a = f(e.from), b = f(e.to); if (a !== b) p.set(a, b); }
    const groups = new Map();
    for (const i of eIdx) { const r = f(edges[i].from); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
    let clusters = [...groups.values()].map((list) => ({ edges: list, pts: list.flatMap((i) => edges[i].geom) }));
    // nahe Teilstücke zusammenführen (Richtungsfahrbahnen, Unterbrechungen)
    let merged = true;
    while (merged && clusters.length > 1) {
      merged = false;
      outer: for (let a = 0; a < clusters.length; a++) for (let b = a + 1; b < clusters.length; b++) {
        if (minDistance(clusters[a].pts, clusters[b].pts) < MERGE_DISTANCE_M) {
          clusters[a] = { edges: clusters[a].edges.concat(clusters[b].edges), pts: clusters[a].pts.concat(clusters[b].pts) };
          clusters.splice(b, 1);
          merged = true;
          break outer;
        }
      }
    }
    clusters.forEach((c) => {
      const len = c.edges.reduce((s, i) => s + edges[i].len, 0);
      const rank = Math.min(...c.edges.map((i) => ROAD_CLASSES[CLASS_LIST[edges[i].cls]][0]));
      // Bezirksanteile nach Länge (Kantenmittelpunkte)
      const share = new Map();
      const shareSt = new Map();
      for (const i of c.edges) {
        const g = edges[i].geom;
        const mid = g[Math.floor(g.length / 2)];
        const d = districtOf(mid) || '?';
        share.set(d, (share.get(d) || 0) + edges[i].len);
        if (stadtteile.length) { const st = stadtteilOf(mid) || '?'; shareSt.set(st, (shareSt.get(st) || 0) + edges[i].len); }
      }
      const insideLen = bezirke.length ? len - (share.get('?') || 0) : len;
      if (insideLen / len < 0.5) { extStreets.push({ name, edges: c.edges }); return; }
      const districts = [...share.entries()].filter(([d]) => d !== '?').sort((a, b) => b[1] - a[1]).map(([d, l]) => ({ n: d, s: +(l / len).toFixed(2) }));
      const center = centerPoint(c.pts);
      streets.push({ name, edges: c.edges, len, rank, pts: c.pts, districts, center, nameCount: clusters.length,
        stadtteile: [...shareSt.entries()].filter(([d]) => d !== '?').sort((a, b) => b[1] - a[1]).map(([d, l]) => ({ n: d, s: +(l / len).toFixed(2) })) });
    });
  }
  streets.sort((a, b) => a.name.localeCompare(b.name, 'de') || a.center[0] - b.center[0]);
  const usedIds = new Set();
  const streetOut = streets.map((s, idx) => {
    for (const i of s.edges) edgeStreet[i] = idx;
    let id = `${slug(s.name)}@${s.center[1].toFixed(3)},${s.center[0].toFixed(3)}`;
    while (usedIds.has(id)) id += '+';
    usedIds.add(id);
    const bb = bboxOf(s.pts);
    const axis = principalAxis(s.pts);
    const endA = s.pts.reduce((m, p) => (proj(p, axis.dir, s.center) < proj(m, axis.dir, s.center) ? p : m), s.pts[0]);
    const endB = s.pts.reduce((m, p) => (proj(p, axis.dir, s.center) > proj(m, axis.dir, s.center) ? p : m), s.pts[0]);
    const span = haversine(endA, endB);
    // Sackgasse: ein Endknoten des Straßenzugs mit Grad 1 im Gesamtnetz
    return {
      id, name: s.name,
      d: s.districts, st: s.stadtteile.length ? s.stadtteile : undefined,
      len: Math.round(s.len), rank: s.rank,
      bbox: bb.map((v) => +v.toFixed(6)), c: s.center.map((v) => +v.toFixed(6)),
      e: s.edges,
      dup: s.nameCount > 1 ? s.nameCount : undefined,
      ax: Math.round(axis.bearing), str: +Math.min(1, span / Math.max(s.len / countParallel(s, edges), 1)).toFixed(2),
    };
  });
  // Sackgassen
  const degree = new Uint16Array(nodes.length);
  for (const e of edges) { degree[e.from]++; degree[e.to]++; }
  streetOut.forEach((s) => {
    const ends = new Map();
    for (const i of s.e) { const e = edges[i]; if (CLASS_LIST[e.cls] === 'service') continue; ends.set(e.from, (ends.get(e.from) || 0) + 1); ends.set(e.to, (ends.get(e.to) || 0) + 1); }
    s.cul = s.rank >= 4 && [...ends.keys()].some((n) => degree[n] === 1 && (!city || pointInMultiPolygon(nodes[n], city.polys, cityBbox))) ? 1 : undefined;
  });
  report.streets = streetOut.length;
  report.streetNames = byName.size;
  report.duplicateNames = streetOut.filter((s) => s.dup).length;
  report.streetsWithoutDistrict = streetOut.filter((s) => !s.d.length).length;
  report.streetsMultiDistrict = streetOut.filter((s) => s.d.length > 1).length;

  // ---- Kreuzungen
  const incident = new Map();
  edges.forEach((e, i) => {
    const s = edgeStreet[i];
    if (s < 0) return;
    for (const n of [e.from, e.to]) { if (!incident.has(n)) incident.set(n, new Set()); incident.get(n).add(s); }
  });
  const rawInts = [];
  for (const [n, set] of incident) if (set.size >= 2) rawInts.push({ n, s: [...set].sort((a, b) => a - b) });
  // gleiche Straßenkombination innerhalb von 80 m nur einmal
  const seen = new Map();
  const intersections = [];
  for (const it of rawInts) {
    const k = it.s.join('|');
    const list = seen.get(k) || [];
    if (list.some((m) => haversine(nodes[m], nodes[it.n]) < 80)) continue;
    list.push(it.n);
    seen.set(k, list);
    const pt = nodes[it.n];
    intersections.push({ id: `k${it.n}`, n: it.n, s: it.s, d: districtOf(pt) || undefined });
  }
  // stabile IDs: OSM-Knoten-ID, falls vorhanden
  const nodeKeyOf = [];
  for (const [k, i] of nodeIndex) nodeKeyOf[i] = k;
  intersections.forEach((it) => { const k = nodeKeyOf[it.n]; it.id = /^\d+$/.test(k) ? `n${k}` : `k${slug(it.s.map((i) => streetOut[i].name).join('-'))}`; });
  report.intersections = intersections.length;

  // ---- Ausgabe Netz
  const q = (v) => Math.round(v * 1e6);
  const nodeArr = [];
  for (const c of nodes) nodeArr.push(q(c[0]), q(c[1]));
  const edgeArr = edges.map((e, i) => {
    const inner = [];
    let px = q(e.geom[0][0]), py = q(e.geom[0][1]);
    for (let j = 1; j < e.geom.length - 1; j++) {
      const x = q(e.geom[j][0]), y = q(e.geom[j][1]);
      inner.push(x - px, y - py);
      px = x; py = y;
    }
    return [e.from, e.to, edgeStreet[i], e.cls, e.flags | (e.main ? 16 : 0), Math.round(e.len * 10) / 10, e.speed, inner];
  });
  // Namen/Bezeichnungen von Kanten ohne Lernobjekt (Straßen außerhalb, Autobahnen mit ref)
  const extNames = {};
  for (const x of extStreets) for (const i of x.edges) extNames[i] = x.name;
  edges.forEach((e, i) => { if (e.ref && edgeStreet[i] < 0 && !extNames[i]) extNames[i] = e.ref; });
  report.streetsMostlyOutside = extStreets.length;

  const districtsGeo = {
    type: 'FeatureCollection',
    features: [...bezirke, ...stadtteile].map((b) => ({
      type: 'Feature',
      properties: { name: b.name, level: b.level, complete: b.missing === 0 },
      geometry: { type: 'MultiPolygon', coordinates: b.polys.map((p) => p.map((r) => r.map((c) => [+c[0].toFixed(6), +c[1].toFixed(6)]))) },
    })),
  };
  if (city) districtsGeo.features.push({ type: 'Feature', properties: { name: city.name, level: 6, complete: city.missing === 0 },
    geometry: { type: 'MultiPolygon', coordinates: city.polys.map((p) => p.map((r) => r.map((c) => [+c[0].toFixed(6), +c[1].toFixed(6)]))) } });

  const allBbox = bboxOf(nodes);
  const meta = {
    version: 1,
    city: CITY_NAME,
    builtAt: opts.builtAt || new Date().toISOString(),
    source: input.source,
    osmDataTimestamp: input.osmTimestamp,
    attribution: '© OpenStreetMap-Mitwirkende, Daten unter ODbL (openstreetmap.org/copyright)',
    bbox: allBbox.map((v) => +v.toFixed(6)),
    classes: CLASS_LIST,
    districts: bezirke.map((b) => b.name).sort((a, b) => a.localeCompare(b, 'de')),
    stadtteile: stadtteile.map((b) => b.name).sort((a, b) => a.localeCompare(b, 'de')),
    report,
  };
  return { meta, network: { nodes: nodeArr, edges: edgeArr, names: extNames, turns: restrOut }, streets: streetOut, intersections, districtsGeo };
}

function centroidOfRing(ring) {
  let x = 0, y = 0;
  for (const c of ring) { x += c[0]; y += c[1]; }
  // Schwerpunkt der Eckpunkte; für die Prüfung "liegt in Stadt" ausreichend, außer bei sehr konkaven Formen
  const c = [x / ring.length, y / ring.length];
  if (pointInRing(c, ring)) return c;
  return ring[0];
}
/** Punkt der Geometrie, der dem Mittelwert am nächsten liegt (liegt garantiert auf der Straße). */
function centerPoint(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p[0]; y += p[1]; }
  const m = [x / pts.length, y / pts.length];
  let best = pts[0], bd = Infinity;
  for (const p of pts) { const d = (p[0] - m[0]) ** 2 + ((p[1] - m[1]) * 1.6) ** 2; if (d < bd) { bd = d; best = p; } }
  return best;
}
function minDistance(a, b) {
  // grobe Vorprüfung über Bounding-Boxen
  const ba = bboxOf(a), bb = bboxOf(b);
  const deg = MERGE_DISTANCE_M / 68000;
  if (ba[0] > bb[2] + deg || bb[0] > ba[2] + deg || ba[1] > bb[3] + deg || bb[1] > ba[3] + deg) return Infinity;
  let m = Infinity;
  for (const p of a) for (const q of b) { const d = haversine(p, q); if (d < m) m = d; }
  return m;
}
/** Hauptachse (PCA) in lokaler Projektion; bearing 0..180 Grad (0 = Nord-Süd) */
function principalAxis(pts) {
  const lat0 = pts[0][1];
  const kx = Math.cos(toRad(lat0));
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0] * kx; my += p[1]; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) { const dx = p[0] * kx - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy); // Winkel zur x-Achse (Ost)
  const dir = [Math.cos(theta), Math.sin(theta)];
  let bearing = 90 - (theta * 180) / Math.PI; // zu Kompasswinkel
  bearing = ((bearing % 180) + 180) % 180;
  return { dir, bearing, kx };
}
function proj(p, dir, c) {
  const kx = Math.cos(toRad(c[1]));
  return (p[0] - c[0]) * kx * dir[0] + (p[1] - c[1]) * dir[1];
}
/** Anzahl paralleler Fahrbahnen grob schätzen (Richtungsfahrbahnen verdoppeln die Länge) */
function countParallel(s, edges) {
  const oneway = s.edges.filter((i) => edges[i].flags & 6).reduce((a, i) => a + edges[i].len, 0);
  return oneway / s.len > 0.6 ? 2 : 1;
}

// ---------------------------------------------------------------- CLI
async function main() {
  const args = process.argv.slice(2);
  const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const outDir = get('--out', 'public/data');
  let input = get('--input');
  if (!input) {
    const raw = 'data/raw';
    const cands = fs.existsSync(raw) ? fs.readdirSync(raw) : [];
    const osm = cands.find((f) => /\.osm(\.gz)?$/.test(f));
    const gj = cands.find((f) => /\.geojson$/.test(f));
    input = osm ? path.join(raw, osm) : gj ? path.join(raw, gj) : null;
    if (!osm && gj) console.warn('HINWEIS: Es wird ein GeoJSON-Export verwendet. Dieser enthält meist nur einen Ausschnitt ohne Stadtbezirksgrenzen.');
  }
  if (!input || !fs.existsSync(input)) {
    console.error('Keine Eingabedatei gefunden. Zuerst "npm run data:download" ausführen oder eine Datei in data/raw/ ablegen.');
    process.exit(1);
  }
  console.log(`Lese ${input} …`);
  const t0 = Date.now();
  const parsed = /\.geojson$/.test(input) ? readGeoJson(input) : await readOsmXml(input);
  console.log(`  ${parsed.ways.length} Straßenwege, ${parsed.boundaries.length} Grenzrelationen (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const ds = buildDataset(parsed);
  fs.mkdirSync(outDir, { recursive: true });
  const write = (name, obj) => {
    const s = JSON.stringify(obj);
    fs.writeFileSync(path.join(outDir, name), s);
    console.log(`  ${name}: ${(s.length / 1024).toFixed(0)} KB`);
  };
  write('network.json', ds.network);
  write('streets.json', ds.streets);
  write('intersections.json', ds.intersections);
  write('districts.geojson', ds.districtsGeo);
  write('meta.json', ds.meta);
  console.log('Prüfbericht:', JSON.stringify(ds.meta.report, null, 2));
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
