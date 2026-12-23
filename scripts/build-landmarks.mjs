#!/usr/bin/env node
/**
 * Markante Orientierungspunkte für die Orientierungshilfen zu Straßen („nahe Bahnhof …“).
 *
 * Quelle: OpenStreetMap (© OpenStreetMap-Mitwirkende, ODbL), derselbe Extrakt wie beim Straßennetz.
 * Aufgenommen werden nur allgemein bekannte, benannte Orte: Bahnhöfe, Krankenhäuser, Hochschulen, Rathäuser,
 * Stadien, Einkaufszentren sowie Kirchen, Museen, Theater, Burgen/Schlösser, Türme, Parks und Seen mit eigenem
 * Wikidata-Eintrag (Zeichen für überörtliche Bekanntheit). Alle anderen Einrichtungen bleiben außen vor.
 * Mehrfach vorkommende Namen entfallen (sonst wäre der Hinweis nicht eindeutig).
 *
 * Aufruf: node scripts/build-landmarks.mjs [--input data/raw/Bielefeld.osm.gz] [--out public/data]
 * Ausgabe: public/data/landmarks.json – { items: [{ n: Name, k: Art, p: [lon, lat], r?: halbe Ausdehnung in m (nur größere Flächen) }] }
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const input = arg('--input', 'data/raw/Bielefeld.osm.gz');
const outDir = arg('--out', 'public/data');

const decode = (v) => v.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (line, k) => {
  const key = ` ${k}="`;
  const i = line.indexOf(key);
  if (i < 0) return null;
  const from = i + key.length;
  return decode(line.slice(from, line.indexOf('"', from)));
};
const lines = () => {
  const s = fs.createReadStream(input);
  return readline.createInterface({ input: input.endsWith('.gz') ? s.pipe(zlib.createGunzip()) : s, crlfDelay: Infinity });
};

/** Art des Orientierungspunkts – oder null (nicht aufnehmen) */
function kindOf(t) {
  if (!t.name || t.disused === 'yes' || t.abandoned === 'yes') return null;
  if (/\bHaus \d+$/.test(t.name)) return null; // einzelne Gebäude einer Einrichtung
  const known = !!(t.wikidata || t.wikipedia);
  if ((t.railway === 'station' || t.railway === 'halt') && t.station !== 'miniature') return t.station === 'light_rail' || t.station === 'subway' || t.light_rail === 'yes' || t.subway === 'yes' ? 'haltestelle' : 'bahnhof';
  if (t.amenity === 'hospital') return known || /klinik|hospital|krankenhaus/i.test(t.name) ? 'krankenhaus' : null;
  // nur die Hochschule selbst, keine einzelnen Gebäude oder Campusteile
  if (t.amenity === 'university' || (t.building === 'university' && /^Universität/.test(t.name))) return /universität|hochschule/i.test(t.name) ? 'hochschule' : null;
  if (t.amenity === 'townhall' && known) return 'rathaus';
  if (t.leisure === 'stadium') return known ? 'stadion' : null;
  if (t.shop === 'mall') return 'einkaufszentrum';
  if (!known) return null;
  if (t.amenity === 'place_of_worship') return 'kirche';
  if (t.amenity === 'theatre') return 'theater';
  if (t.tourism === 'museum' || t.tourism === 'zoo') return t.tourism === 'zoo' ? 'tierpark' : 'museum';
  if (t.historic === 'castle' || t.historic === 'manor') return 'burg';
  if (t.man_made === 'tower') return 'turm';
  if (t.leisure === 'park') return 'park';
  if (t.natural === 'water' || t.water) return 'see';
  return null;
}

// Durchgang 1: Objekte mit passenden Tags
const picked = [];
let cur = null;
const flush = () => {
  if (cur) {
    const k = kindOf(cur.tags);
    if (k) picked.push({ ...cur, kind: k });
  }
  cur = null;
};
for await (const raw of lines()) {
  const t = raw.trimStart();
  const open = /^<(node|way|relation) /.exec(t);
  if (open) {
    cur = t.endsWith('/>') ? null : { type: open[1], id: attr(t, 'id'), p: open[1] === 'node' ? [Number(attr(t, 'lon')), Number(attr(t, 'lat'))] : null, tags: {}, nodes: [], ways: [] };
  } else if (!cur) continue;
  else if (t.startsWith('<tag ')) cur.tags[attr(t, 'k')] = attr(t, 'v');
  else if (t.startsWith('<nd ')) cur.nodes.push(attr(t, 'ref'));
  else if (t.startsWith('<member ') && attr(t, 'type') === 'way' && attr(t, 'role') !== 'inner') cur.ways.push(attr(t, 'ref'));
  else if (/^<\/(node|way|relation)>/.test(t)) flush();
}
// Durchgang 2: Wege der Flächen-Relationen
const needWays = new Set(picked.flatMap((x) => x.ways));
const wayNodes = new Map();
if (needWays.size) {
  let id = null;
  for await (const raw of lines()) {
    const t = raw.trimStart();
    if (t.startsWith('<way ')) {
      id = attr(t, 'id');
      if (!needWays.has(id)) id = null;
      else wayNodes.set(id, []);
    } else if (id && t.startsWith('<nd ')) wayNodes.get(id).push(attr(t, 'ref'));
    else if (t.startsWith('</way>')) id = null;
  }
}
for (const x of picked) if (x.type === 'relation') x.nodes = x.ways.flatMap((w) => wayNodes.get(w) ?? []);
// Durchgang 3: Koordinaten
const need = new Set(picked.flatMap((x) => x.nodes));
const coord = new Map();
for await (const raw of lines()) {
  const t = raw.trimStart();
  if (!t.startsWith('<node ')) {
    if (t.startsWith('<way ')) break; // Knoten stehen im Extrakt vor den Wegen
    continue;
  }
  const id = attr(t, 'id');
  if (need.has(id)) coord.set(id, [Number(attr(t, 'lon')), Number(attr(t, 'lat'))]);
}

// nur innerhalb der Stadtgrenze
const city = JSON.parse(fs.readFileSync(path.join(outDir, 'districts.geojson'), 'utf8')).features.filter((f) => f.properties.level !== 6);
const inRing = (p, r) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  return c;
};
const inCity = (p) => city.some((f) => f.geometry.coordinates.some((poly) => inRing(p, poly[0])));

const out = [];
for (const x of picked) {
  let p = x.p;
  let r = 0; // halbe Ausdehnung der Fläche (Meter)
  if (!p) {
    const c = x.nodes.map((n) => coord.get(n)).filter(Boolean);
    if (!c.length) continue;
    const xs = c.map((q) => q[0]);
    const ys = c.map((q) => q[1]);
    p = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    r = Math.round(Math.hypot((Math.max(...xs) - Math.min(...xs)) * 68600, (Math.max(...ys) - Math.min(...ys)) * 111320) / 2);
  }
  if (!inCity(p)) continue;
  const n = x.tags.name.trim();
  // gleicher Name und gleiche Art innerhalb von ca. 500 m (Punkt + Fläche, mehrere Bahnsteige): nur einmal
  if (out.some((o) => o.k === x.kind && o.n === n && Math.hypot((o.p[0] - p[0]) * 68600, (o.p[1] - p[1]) * 111320) < 500)) continue;
  out.push({ n, k: x.kind, p: p.map((v) => Math.round(v * 1e5) / 1e5), ...(r >= 100 ? { r } : {}) });
}
// mehrdeutige Namen (z. B. zwei Johanneskirchen) taugen nicht als Orientierungspunkt
const count = new Map();
for (const o of out) count.set(o.n, (count.get(o.n) ?? 0) + 1);
out.splice(0, out.length, ...out.filter((o) => count.get(o.n) === 1));
out.sort((a, b) => a.k.localeCompare(b.k, 'de') || a.n.localeCompare(b.n, 'de'));
fs.writeFileSync(path.join(outDir, 'landmarks.json'), JSON.stringify({ v: 1, source: 'OpenStreetMap © OpenStreetMap-Mitwirkende (ODbL)', items: out }));
console.log(`${out.length} Orientierungspunkte`);
for (const k of [...new Set(out.map((o) => o.k))]) console.log(`  ${k}: ${out.filter((o) => o.k === k).map((o) => o.n).join(' | ')}`);
