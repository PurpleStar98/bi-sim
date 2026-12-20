#!/usr/bin/env node
/**
 * Gesicherte Zusatzinformationen zu Straßennamen für „Straße des Tages“.
 *
 * Quelle 1: OpenStreetMap-Tags der Straßenabschnitte (© OpenStreetMap-Mitwirkende, ODbL)
 *   name:etymology:wikidata  – Wikidata-Objekt, nach dem die Straße benannt ist
 *   name:etymology           – Namensherkunft als Text
 *   old_name                 – frühere Namen
 * Quelle 2: Wikidata (CC0) – Bezeichnung, Kurzbeschreibung, Lebensdaten, Geburts-/Sterbeort, Beruf des
 *   Namensgebers; eigene Wikidata-Einträge von Straßen/Plätzen („benannt nach“ P138, Entstehung P571)
 * Quelle 3 (optional): Kurzfassung des deutschen Wikipedia-Artikels (CC BY-SA 4.0), mit Quellenangabe
 *
 * Herkunft der Namensgeber-Angabe (Feld qs): fehlt = OSM-Tag (belegt), 'wd' = Wikidata-Straßeneintrag
 * (belegt), 'name' = nur über den Personennamen im Straßennamen zugeordnet – eindeutiger Treffer mit
 * Bielefeld-Bezug oder sehr bekannte Person; in der App ausdrücklich als „vermutlich“ gekennzeichnet.
 *
 * Es wird nichts erfunden: Fehlt eine Angabe oder ist sie widersprüchlich (verschiedene Wikidata-Objekte
 * für dieselbe Straße ohne klare Mehrheit), bleibt sie leer. Die App zeigt dann nur geografische Fakten.
 *
 * Aufruf: node scripts/build-street-info.mjs [--input data/raw/Bielefeld.osm.gz] [--no-wikidata] [--no-guess] [--no-wikipedia]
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

// ---------------------------------------------------------------------------------------------- Wikidata
// Abruf einzelner Einträge über Special:EntityData (zuverlässig), Suche über die API (gedrosselt, mit Pausen).
// Alle Antworten werden in data/raw/wikidata-cache.json zwischengespeichert (erneuter Lauf ohne Netz möglich).
const UA = 'street-dataset-build/0.8 (non-commercial offline build)';
const cacheFile = arg('--cache', 'data/raw/wikidata-cache.json');
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : { e: {}, s: {}, w: {} };
cache.w ??= {};
const saveCache = () => fs.writeFileSync(cacheFile, JSON.stringify(cache));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const KEEP = ['P31', 'P106', 'P19', 'P20', 'P569', 'P570', 'P937', 'P551', 'P138', 'P571', 'P131', 'P39'];
/** Eintrag verkleinern: nur benötigte Bezeichnungen, Aussagen und den deutschen Wikipedia-Artikel */
const trim = (e) => ({
  l: e.labels?.de?.value ?? e.labels?.en?.value ?? null,
  d: e.descriptions?.de?.value ?? null,
  al: (e.aliases?.de ?? []).map((a) => a.value).slice(0, 5),
  c: Object.fromEntries(
    KEEP.filter((p) => e.claims?.[p]).map((p) => [
      p,
      e.claims[p]
        .filter((c) => c.rank !== 'deprecated')
        .map((c) => {
          const v = c.mainsnak?.datavalue?.value;
          return v?.id ?? (v?.time ? { t: v.time, p: v.precision } : null);
        })
        .filter(Boolean),
    ]),
  ),
  w: e.sitelinks?.dewiki?.title ?? null,
  n: Object.keys(e.sitelinks ?? {}).length,
});
async function entity(q) {
  if (q in cache.e) return cache.e[q];
  if (!useWikidata) return null;
  for (let k = 0; k < 5; k++) {
    try {
      const r = await fetch(`https://www.wikidata.org/wiki/Special:EntityData/${q}.json`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
      if (r.ok) {
        const j = await r.json();
        const e = Object.values(j.entities ?? {})[0];
        cache.e[q] = e && e.missing === undefined ? trim(e) : null;
        await sleep(700);
        return cache.e[q];
      }
      if (r.status === 404) return (cache.e[q] = null);
    } catch {
      /* erneut versuchen */
    }
    await sleep(4000 * (k + 1));
  }
  return null;
}
async function search(text) {
  if (text in cache.s) return cache.s[text];
  if (!useWikidata) return [];
  const u = new URL('https://www.wikidata.org/w/api.php');
  Object.entries({ action: 'wbsearchentities', search: text, language: 'de', uselang: 'de', type: 'item', limit: '7', format: 'json' }).forEach(([k, v]) => u.searchParams.set(k, v));
  for (let k = 0; k < 6; k++) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
      if (r.ok) {
        cache.s[text] = ((await r.json()).search ?? []).map((x) => ({ id: x.id, l: x.label ?? null, m: x.match?.text ?? null }));
        await sleep(3500);
        return cache.s[text];
      }
      if (r.status === 429) await sleep(30000 * (k + 1));
    } catch {
      /* erneut versuchen */
    }
    await sleep(3000);
  }
  return null; // nicht abrufbar – beim nächsten Lauf erneut
}
const ids = (e, p) => (e?.c?.[p] ?? []).filter((v) => typeof v === 'string');
const times = (e, p) => (e?.c?.[p] ?? []).filter((v) => typeof v === 'object');
const isHuman = (e) => ids(e, 'P31').includes('Q5');
const label = async (q) => (await entity(q))?.l ?? null;
/** Datum mit Genauigkeit: Tag (11), Monat (10), Jahr (9) – gröber wird nicht angezeigt */
function dateOf(e, p) {
  const v = times(e, p)[0];
  const m = v?.t?.match(/^([+-])(\d{1,4})-(\d\d)-(\d\d)/);
  if (!m || v.p < 9) return null;
  const y = Number(m[1] === '-' ? -m[2] : m[2]);
  return v.p >= 11 ? `${y}-${m[3]}-${m[4]}` : v.p === 10 ? `${y}-${m[3]}` : `${y}`;
}
/** Liegt ein Ort in Bielefeld (selbst, Stadtbezirk/-teil, bis zwei Ebenen tief)? */
const BI = 'Q2112';
async function inBielefeld(q, depth = 2) {
  if (q === BI) return true;
  if (depth <= 0) return false;
  const e = await entity(q);
  for (const p of ids(e, 'P131')) if (await inBielefeld(p, depth - 1)) return true;
  return false;
}
async function bielefeldRelation(e) {
  if (/Bielefeld/.test(e.d ?? '')) return true;
  for (const p of ['P19', 'P20', 'P937', 'P551']) for (const q of ids(e, p).slice(0, 3)) if (await inBielefeld(q)) return true;
  return false;
}

/** Kompakter Eintrag für die App */
async function compact(q) {
  const e = await entity(q);
  if (!e?.l) return null;
  const clean = (v) => (v ? v.replace(/[\u200b-\u200f\u202a-\u202e]/g, '').trim() : v);
  const out = { l: clean(e.l) };
  if (e.d) out.d = clean(e.d);
  if (e.w) out.w = e.w;
  if (isHuman(e)) {
    out.h = 1;
    const bd = dateOf(e, 'P569');
    const xd = dateOf(e, 'P570');
    if (bd) {
      out.b = Number(bd.split('-')[0]);
      out.bd = bd;
    }
    if (xd) {
      out.x = Number(xd.split('-')[0]);
      out.xd = xd;
    }
    const bp = ids(e, 'P19')[0];
    const xp = ids(e, 'P20')[0];
    if (bp) out.bp = await label(bp);
    if (xp) out.xp = await label(xp);
    const occ = [];
    for (const o of ids(e, 'P106').slice(0, 3)) {
      const l = await label(o);
      if (l) occ.push(l);
    }
    if (occ.length) out.o = occ;
    for (const k of ['bp', 'xp']) if (!out[k]) delete out[k];
  } else {
    const inc = dateOf(e, 'P571');
    if (inc) out.inc = Number(inc.split('-')[0]);
  }
  return out;
}

const entities = {};
if (useWikidata || Object.keys(cache.e).length) {
  // 1) Eigene Wikidata-Einträge für Straßen/Plätze in Bielefeld: „benannt nach“ (P138) ist dort belegt
  const STREET_TYPES = ['Q79007', 'Q174782', 'Q34442', 'Q1251403', 'Q7543083', 'Q54114'];
  const streetItems = new Set();
  for (const t of STREET_TYPES) {
    const u = `haswbstatement:P31=${t} Bielefeld`;
    if (!(u in cache.s) && useWikidata) {
      const api = new URL('https://www.wikidata.org/w/api.php');
      Object.entries({ action: 'query', list: 'search', srsearch: u, srlimit: '200', format: 'json' }).forEach(([k, v]) => api.searchParams.set(k, v));
      for (let k = 0; k < 6 && !(u in cache.s); k++) {
        try {
          const r = await fetch(api, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
          if (r.ok) cache.s[u] = ((await r.json()).query?.search ?? []).map((x) => x.title);
          else if (r.status === 429) await sleep(30000 * (k + 1));
        } catch {
          /* erneut */
        }
        await sleep(3500);
      }
    }
    for (const q of cache.s[u] ?? []) streetItems.add(q);
  }
  let viaItem = 0;
  for (const q of streetItems) {
    const e = await entity(q);
    if (!e?.l || !(await inBielefeld(q, 3))) continue;
    const cands = (byName.get(e.l) ?? []).filter((s) => s.bbox);
    if (cands.length !== 1) continue; // gleichnamige Straßen: Zuordnung nicht eindeutig
    const s = cands[0];
    const r = (result[s.id] ??= {});
    r.wd = q;
    qids.add(q);
    const named = ids(e, 'P138');
    if (named.length === 1 && !r.q) {
      r.q = named[0];
      r.qs = 'wd';
      qids.add(named[0]);
      viaItem++;
    }
  }
  console.log(`Wikidata-Straßeneinträge: ${streetItems.size}, zugeordnet: ${Object.values(result).filter((r) => r.wd).length}, Namensgeber daraus: ${viaItem}`);

  // 2) Straßen mit Personennamen ohne Beleg: nur eindeutige Treffer, ausdrücklich als „vermutet“ gekennzeichnet
  if (!args.includes('--no-guess')) {
    const CAP = /^[A-ZÄÖÜ][a-zäöüß]+\.?$/;
    const PARTICLE = /^(von|van|de|der|den|vom|zu|zur|und)$/;
    /** „Vorname-(von-)Nachname-Straße“ → „Vorname (von) Nachname“, sonst null */
    const personName = (name) => {
      const m = name.match(/^(.+)-(Straße|Weg|Platz|Allee|Ring|Pfad|Damm|Promenade)$/);
      if (!m) return null;
      const parts = m[1].split('-');
      if (parts.length < 2 || parts.length > 5) return null;
      if (!CAP.test(parts[0]) || !CAP.test(parts[parts.length - 1])) return null;
      if (!parts.every((x) => CAP.test(x) || PARTICLE.test(x))) return null;
      return parts.join(' ');
    };
    const TITLES = /^(Dr\.|Prof\.|Pastor|Pfarrer|Amtmann|Bischof|Kantor|Lehrer|Bürgermeister|Graf|Gräfin|Freiherr|Kaiser|König|Königin|Prinz|Herzog|Sankt|St\.)\s+/;
    let guessed = 0;
    let checked = 0;
    for (const [name, list] of byName) {
      const full = personName(name);
      if (!full || list.length !== 1) continue;
      const s = list[0];
      if (result[s.id]?.q) continue;
      const variants = [...new Set([full, full.replace(TITLES, '')])];
      if (++checked % 10 === 0) {
        saveCache();
        process.stdout.write(`\rPersonennamen geprüft: ${checked}, vermutet: ${guessed}   `);
      }
      const hits = [];
      for (const v of variants) {
        const found = await search(v);
        if (!found) continue;
        for (const f of found) {
          // nur exakte Namensgleichheit (Bezeichnung oder Alias) weiter prüfen
          if (f.l !== v && f.m !== v && f.l !== full && f.m !== full) continue;
          const q = f.id;
          const e = await entity(q);
          if (!e || !isHuman(e)) continue;
          const labels = [e.l, ...(e.al ?? [])].filter(Boolean);
          if (!labels.some((l) => l === v || l === full)) continue;
          if (!hits.some((h) => h.q === q)) hits.push({ q, e });
        }
      }
      if (!hits.length) continue;
      const rel = [];
      for (const h of hits) if (await bielefeldRelation(h.e)) rel.push(h);
      let pick = null;
      let why = null;
      if (rel.length === 1) {
        pick = rel[0];
        why = 'bielefeld';
      } else if (rel.length === 0) {
        // sehr bekannte Person: deutlich bekannter als alle gleichnamigen
        const sorted = hits.slice().sort((a, b) => b.e.n - a.e.n);
        if (sorted[0].e.n >= 15 && (sorted.length === 1 || sorted[1].e.n * 5 <= sorted[0].e.n)) {
          pick = sorted[0];
          why = 'bekannt';
        }
      }
      if (!pick) continue;
      const r = (result[s.id] ??= {});
      r.q = pick.q;
      r.qs = 'name';
      r.why = why;
      qids.add(pick.q);
      guessed++;
    }
    console.log(`\nPersonennamen geprüft: ${checked}, vermutete Namensgeber: ${guessed}`);
  }

  // 3) Kompakte Einträge für alle verwendeten Objekte
  let i = 0;
  for (const q of qids) {
    const c = await compact(q);
    if (c) entities[q] = c;
    if (++i % 20 === 0) {
      saveCache();
      process.stdout.write(`\rWikidata: ${i}/${qids.size}`);
    }
  }
  console.log(`\rWikidata: ${qids.size}/${qids.size}`);

  // 4) Kurzfassung aus der deutschen Wikipedia (CC BY-SA 4.0), sofern erreichbar – gesammelt je 20 Artikel
  //    (Node: mit NODE_USE_ENV_PROXY=1 starten, falls ein Proxy nötig ist)
  if (!args.includes('--no-wikipedia')) {
    const want = [...new Set(Object.values(entities).map((c) => c.w).filter((t) => t && !(t in cache.w)))];
    for (let i = 0; i < want.length; i += 20) {
      const batch = want.slice(i, i + 20);
      const u = new URL('https://de.wikipedia.org/w/api.php');
      Object.entries({ action: 'query', prop: 'extracts', exintro: '1', explaintext: '1', exlimit: '20', redirects: '1', format: 'json', formatversion: '2', titles: batch.join('|') }).forEach(([k, v]) => u.searchParams.set(k, v));
      let j = null;
      for (let k = 0; k < 5 && !j; k++) {
        try {
          const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
          if (r.ok) j = await r.json();
          else if (r.status === 403 || r.status === 407) break;
          else await sleep(30000 * (k + 1)); // 429 o. Ä.: warten
        } catch {
          break;
        }
      }
      if (!j) {
        console.log('Wikipedia nicht erreichbar – Kurzfassungen (teilweise) übersprungen');
        break;
      }
      const map = new Map();
      for (const n of j.query?.normalized ?? []) map.set(n.from, n.to);
      const redir = new Map((j.query?.redirects ?? []).map((r) => [r.from, r.to]));
      const pages = new Map((j.query?.pages ?? []).map((pg) => [pg.title, pg]));
      for (const t of batch) {
        let x = map.get(t) ?? t;
        x = redir.get(x) ?? x;
        const pg = pages.get(x);
        if (pg) cache.w[t] = pg.missing ? null : (pg.extract ?? null);
      }
      saveCache();
      process.stdout.write(`\rWikipedia: ${Math.min(i + 20, want.length)}/${want.length}`);
      await sleep(3000);
    }
    let ok = 0;
    for (const c of Object.values(entities)) {
      const ex = c.w ? cache.w[c.w] : null;
      if (ex) {
        c.wx = shortExtract(ex);
        if (c.wx) ok++;
        else delete c.wx;
      }
    }
    console.log(`\nWikipedia-Kurzfassungen: ${ok}`);
  }
  saveCache();
}

/**
 * Die ersten ein bis zwei Sätze (bis ca. 320 Zeichen). Klammern mit Lebensdaten/Aussprache werden entfernt
 * (stehen in der App ohnehin getrennt); Abkürzungen („Dr.“, „z. B.“, „1. Juli“) beenden keinen Satz.
 */
export function shortExtract(t) {
  let s = t.split('\n')[0].replace(/\s+/g, ' ').trim();
  s = s.replace(/\s*\((?:[^()]|\([^()]*\))*\)/g, (m) => (/[*†;[\]]|geb\.|gest\./.test(m) ? '' : m)).replace(/\s+([,.;])/g, '$1');
  const ABBR = /(?:^|[\s(])(?:[a-zäöü]{1,4}|Dr|Prof|St|Nr|Jh|Chr|Hl|Gebr|Hrsg|Mio|Mrd|Abt|[A-ZÄÖÜ]|\d+)$/;
  const ends = [];
  const re = /[.!?](?=\s+[A-ZÄÖÜ„"(]|\s*$)/g;
  let m;
  while ((m = re.exec(s))) if (m[0] !== '.' || !ABBR.test(s.slice(0, m.index))) ends.push(m.index + 1);
  if (!ends.length) ends.push(s.length);
  let cut = ends[0];
  for (const e of ends) if (e <= 320) cut = e;
  let out = s.slice(0, cut).trim();
  if (out.length > 450) out = out.slice(0, 440).replace(/\s+\S*$/, '') + ' …';
  return out;
}

// Straßen ohne verwertbare Angaben entfernen (z. B. Wikidata-Objekt nicht abrufbar und sonst nichts)
for (const [id, v] of Object.entries(result)) {
  if (v.q && !entities[v.q]) {
    delete v.q;
    delete v.qs;
    delete v.why;
  }
  if (v.wd && !entities[v.wd]) delete v.wd;
  if (!v.q && !v.et && !v.old && !v.wd) delete result[id];
}
const out = {
  v: 1,
  builtAt: new Date().toISOString(),
  source: `OpenStreetMap (name:etymology:wikidata, name:etymology, old_name) © OpenStreetMap-Mitwirkende (ODbL); Wikidata (CC0)${Object.values(entities).some((e) => e.wx) ? '; Kurzfassungen: Wikipedia (CC BY-SA 4.0)' : ''}`,
  entities,
  streets: result,
};
fs.writeFileSync(path.join(outDir, 'street-info.json'), JSON.stringify(out));
console.log(`geschrieben: ${path.join(outDir, 'street-info.json')} (${Object.keys(result).length} Straßen, ${(fs.statSync(path.join(outDir, 'street-info.json')).size / 1024).toFixed(0)} KB)`);
