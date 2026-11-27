#!/usr/bin/env node
/**
 * Lädt den aktuellen OpenStreetMap-Extrakt für Bielefeld herunter.
 * Quelle: BBBike-Extrakte (https://download.bbbike.org/osm/bbbike/Bielefeld/), wöchentlich aus OSM erzeugt.
 * Lizenz der Daten: ODbL, © OpenStreetMap-Mitwirkende.
 *
 * Alternativ kann jede OSM-XML-Datei (.osm oder .osm.gz) oder ein Overpass-Turbo-GeoJSON-Export
 * nach data/raw/ gelegt werden; danach "npm run data:build".
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const URL_OSM = process.env.BISIM_OSM_URL ?? 'https://download.bbbike.org/osm/bbbike/Bielefeld/Bielefeld.osm.gz';
const target = path.join('data', 'raw', 'Bielefeld.osm.gz');
fs.mkdirSync(path.dirname(target), { recursive: true });
console.log(`Lade ${URL_OSM} …`);
const res = await fetch(URL_OSM, { headers: { 'User-Agent': 'BI-SIM data updater (personal training app)' } });
if (!res.ok || !res.body) {
  console.error(`Download fehlgeschlagen: HTTP ${res.status}`);
  process.exit(1);
}
const tmp = `${target}.part`;
await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
fs.renameSync(tmp, target);
console.log(`Gespeichert: ${target} (${(fs.statSync(target).size / 1e6).toFixed(1)} MB). Weiter mit "npm run data:build".`);
