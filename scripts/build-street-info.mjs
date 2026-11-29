#!/usr/bin/env node
/**
 * Gesicherte Zusatzinformationen zu Straßennamen für „Straße des Tages“.
 *
 * Quelle 1: OpenStreetMap-Tags der Straßenabschnitte (© OpenStreetMap-Mitwirkende, ODbL)
 *   name:etymology:wikidata  – Wikidata-Objekt, nach dem die Straße benannt ist
 *   name:etymology           – Namensherkunft als Text
 *   old_name                 – frühere Namen
 * Quelle 2: Wikidata (CC0) – Bezeichnung, Kurzbeschreibung, Lebensdaten des Namensgebers
 *
 * Es wird nichts erfunden: Fehlt eine Angabe oder ist sie widersprüchlich (verschiedene Wikidata-Objekte
 * für dieselbe Straße ohne klare Mehrheit), bleibt sie leer. Die App zeigt dann nur geografische Fakten.
 *
 * Aufruf: node scripts/build-street-info.mjs [--input data/raw/Bielefeld.osm.gz] [--no-wikidata]
 * Ausgabe: public/data/street-info.json (die Straßen-IDs stammen aus public/data/streets.json)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const input = arg('--input', 'data/raw/Bielefeld.osm.gz');
const outDir = arg('--out', 'public/data');
const useWikidata = !args.includes('--no-wikidata');

const decode = (v) => v.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (line, k) => {
  const m = line.match(new RegExp(`\\s${k}="([^"]*)"`));
  return m ? decode(m[1]) : null;
};
function lines(file) {
  const s = fs.createReadStream(file);
  return readline.createInterface({ input: file.endsWith('.gz') ? s.pipe(zlib.createGunzip()) : s, crlfDelay: Infinity });
}

const streets = JSON.parse(fs.readFileSync(path.join(outDir, 'streets.json'), 'utf8'));
const byName = new Map();
for (const s of streets) {
  const l = byName.get(s.name) ?? [];
  l.push(s);
  byName.set(s.name, l);
}

// Durchgang 1: Straßenwege mit Namensangaben
const ways = [];
let cur = null;
for await (const raw of lines(input)) {
  const t = raw.trimStart();
  if (t.startsWith('<node')) continue;
  if (t.startsWith('<way ')) cur = t.endsWith('/>') ? null : { nodes: [], tags: {} };
  else if (cur && t.startsWith('<nd ')) cur.nodes.push(Number(attr(t, 'ref')));
  else if (cur && t.startsWith('<tag ')) cur.tags[attr(t, 'k')] = attr(t, 'v');
  else if (cur && t.startsWith('</way>')) {
    const g = cur.tags;
    if (g.highway && g.name && byName.has(g.name) && (g['name:etymology:wikidata'] || g['name:etymology'] || g.old_name)) {
      const n = cur.nodes;
      ways.push({ name: g.name, sample: [n[0], n[Math.floor(n.length / 2)], n[n.length - 1]], qid: g['name:etymology:wikidata'], ety: g['name:etymology'], old: g.old_name });
    }
    cur = null;
  } else if (t.startsWith('<relation')) break;
}
console.log(`Straßenabschnitte mit Namensangaben: ${ways.length}`);

// Durchgang 2: Koordinaten der Stichprobenknoten
const need = new Set(ways.flatMap((w) => w.sample));
const coords = new Map();
for await (const raw of lines(input)) {
  const t = raw.trimStart();
  if (t.startsWith('<way')) break;
  if (!t.startsWith('<node ')) continue;
  const id = Number(attr(t, 'id'));
  if (need.has(id)) coords.set(id, [Number(attr(t, 'lon')), Number(attr(t, 'lat'))]);
}

// Zuordnung zu den Lernobjekten: gleicher Name, Abschnitt liegt im (erweiterten) Umriss der Straße
const PAD = 0.0015;
const agg = new Map();
for (const w of ways) {
  const pts = w.sample.map((n) => coords.get(n)).filter(Boolean);
  if (!pts.length) continue;
  const cands = byName.get(w.name).filter((s) => pts.some((p) => p[0] >= s.bbox[0] - PAD && p[0] <= s.bbox[2] + PAD && p[1] >= s.bbox[1] - PAD && p[1] <= s.bbox[3] + PAD));
  if (cands.length !== 1) continue; // nicht eindeutig zuordenbar → weglassen
  const s = cands[0];
  const a = agg.get(s.id) ?? { qids: new Map(), ety: new Map(), old: new Set(), n: 0 };
  a.n++;
  if (w.qid) for (const q of w.qid.split(';').map((x) => x.trim()).filter((x) => /^Q\d+$/.test(x))) a.qids.set(q, (a.qids.get(q) ?? 0) + 1);
  if (w.ety) a.ety.set(w.ety.trim(), (a.ety.get(w.ety.trim()) ?? 0) + 1);
  if (w.old) for (const o of w.old.split(';').map((x) => x.trim()).filter(Boolean)) if (o !== w.name) a.old.add(o);
  agg.set(s.id, a);
}

/** Mehrheit: nur übernehmen, wenn ein Wert ≥ 70 % der Angaben stellt (sonst widersprüchlich) */
const majority = (m) => {
  const total = [...m.values()].reduce((x, y) => x + y, 0);
  const best = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] / total >= 0.7 ? best[0] : null;
};

const result = {};
const qids = new Set();
let conflicts = 0;
for (const [id, a] of agg) {
  const q = a.qids.size ? majority(a.qids) : null;
  if (a.qids.size && !q) conflicts++;
  const ety = a.ety.size ? majority(a.ety) : null;
  const old = [...a.old].slice(0, 3);
  if (!q && !ety && !old.length) continue;
  result[id] = { ...(q ? { q } : {}), ...(ety ? { et: ety } : {}), ...(old.length ? { old } : {}) };
  if (q) qids.add(q);
}
console.log(`Straßen mit Angaben: ${Object.keys(result).length}, Wikidata-Objekte: ${qids.size}, widersprüchlich verworfen: ${conflicts}`);

// Wikidata: Bezeichnung, Beschreibung, Lebensdaten (P569/P570) und „ist ein Mensch“ (P31 = Q5)
const entities = {};
if (useWikidata && qids.size) {
  const list = [...qids];
  const UA = 'street-dataset-build/0.4 (non-commercial offline build)';
  // Einzelabruf über Special:EntityData (zuverlässiger als die Sammel-API bei gedrosselter Ausgangsadresse)
  const get = async (q) => {
    for (let k = 0; k < 4; k++) {
      try {
        const r = await fetch(`https://www.wikidata.org/wiki/Special:EntityData/${q}.json`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
        if (r.ok) return (await r.json()).entities?.[q] ?? null;
        if (r.status === 404) return null;
      } catch {
        /* erneut versuchen */
      }
      await new Promise((res) => setTimeout(res, 4000 * (k + 1)));
    }
    return null;
  };
  for (let i = 0; i < list.length; i += 50) {
    const j = { entities: {} };
    for (const q of list.slice(i, i + 50)) {
      const e = await get(q);
      if (e) j.entities[q] = e;
      process.stdout.write(`\rWikidata: ${Object.keys(entities).length + Object.keys(j.entities).length}/${list.length}`);
      await new Promise((res) => setTimeout(res, 1000));
    }
    for (const [q, e] of Object.entries(j.entities)) {
      if (e.missing !== undefined) continue;
      const year = (p) => {
        const v = e.claims?.[p]?.[0]?.mainsnak?.datavalue?.value?.time;
        const m = v && v.match(/^([+-])(\d{1,4})-/);
        return m ? Number(m[1] === '-' ? -m[2] : m[2]) : undefined;
      };
      const human = (e.claims?.P31 ?? []).some((c) => c.mainsnak?.datavalue?.value?.id === 'Q5');
      const clean = (v) => (v ? v.replace(/[\u200b-\u200f\u202a-\u202e]/g, '').trim() : v);
      const label = clean(e.labels?.de?.value ?? e.labels?.en?.value);
      if (!label) continue;
      entities[q] = { l: label, ...(e.descriptions?.de?.value ? { d: clean(e.descriptions.de.value) } : {}), ...(human ? { h: 1 } : {}), ...(year('P569') ? { b: year('P569') } : {}), ...(year('P570') ? { x: year('P570') } : {}) };
    }
    process.stdout.write(`\rWikidata: ${Math.min(i + 50, list.length)}/${list.length}`);
    await new Promise((res) => setTimeout(res, 800));
  }
  console.log();
}

// Straßen ohne verwertbare Angaben entfernen (z. B. Wikidata-Objekt nicht abrufbar und sonst nichts)
for (const [id, v] of Object.entries(result)) {
  if (v.q && !entities[v.q]) delete v.q;
  if (!v.q && !v.et && !v.old) delete result[id];
}
const out = {
  v: 1,
  builtAt: new Date().toISOString(),
  source: 'OpenStreetMap (name:etymology:wikidata, name:etymology, old_name) © OpenStreetMap-Mitwirkende (ODbL); Wikidata (CC0)',
  entities,
  streets: result,
};
fs.writeFileSync(path.join(outDir, 'street-info.json'), JSON.stringify(out));
console.log(`geschrieben: ${path.join(outDir, 'street-info.json')} (${Object.keys(result).length} Straßen, ${(fs.statSync(path.join(outDir, 'street-info.json')).size / 1024).toFixed(0)} KB)`);
