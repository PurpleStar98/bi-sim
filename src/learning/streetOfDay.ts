/**
 * „Straße des Tages“: jeden Tag eine Straße aus dem Datenbestand – für den ganzen Tag gleich, ohne baldige Wiederholung.
 *
 * Auswahl: aus sinnvollen Straßen (mind. 250 m, befahrbar, Rang ≤ 4); Straßen mit belegter Namensherkunft
 * werden bevorzugt (etwa jeden dritten Tag, solange vorhanden). Bereits gezeigte Straßen (letzte 365 Tage)
 * werden übersprungen, bis alle einmal dran waren. Die Wahl wird gespeichert und bleibt so stabil.
 *
 * Inhalte: nur Fakten aus den Daten – Lage, Länge, Verlauf, Querstraßen, Einbahnstraße/Sackgasse (OSM) und,
 * falls vorhanden, die Namensherkunft: OSM-Tag name:etymology(:wikidata) bzw. Wikidata-Eintrag der Straße
 * („benannt nach“) gelten als belegt; eine nur über den Personennamen gefundene Zuordnung (qs = 'name') wird
 * ausdrücklich als „vermutlich“ gekennzeichnet. Lebensdaten, Orte und Berufe stammen aus Wikidata, die
 * Kurzbiografie (falls vorhanden) aus der deutschen Wikipedia. Nichts wird erfunden.
 */
import { dataUrl, FLAG_CAR, FLAG_ONEWAY, FLAG_ONEWAY_REV, FLAG_ROUNDABOUT, type Dataset, type Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { axisName } from '../geo/heading';
import { kvGet, kvSet } from '../storage/db';
import { cityRelation } from './tips';

/** Wikidata-Objekt (kompakt): Bezeichnung, Beschreibung, Person ja/nein, Lebensdaten, Orte, Berufe, Wikipedia */
export interface InfoEntity {
  l: string;
  d?: string;
  h?: 1;
  /** Geburts-/Sterbejahr */
  b?: number;
  x?: number;
  /** Geburts-/Sterbedatum mit Genauigkeit: „1880“, „1880-03“ oder „1880-03-12“ */
  bd?: string;
  xd?: string;
  /** Geburts-/Sterbeort */
  bp?: string;
  xp?: string;
  /** Berufe */
  o?: string[];
  /** Titel des deutschen Wikipedia-Artikels und dessen Kurzfassung */
  w?: string;
  wx?: string;
  /** Entstehung/Gründung (bei Nicht-Personen) */
  inc?: number;
}

export interface StreetInfoFile {
  v: number;
  builtAt?: string;
  source?: string;
  entities: Record<string, InfoEntity>;
  /**
   * q: Namensgeber, qs: Herkunft dieser Angabe (fehlt = OSM-Tag, 'wd' = Wikidata-Eintrag der Straße,
   * 'name' = nur über den Personennamen ermittelt → vermutlich), why: Grund der Vermutung,
   * wd: Wikidata-Eintrag der Straße selbst, et: Namensherkunft als Text (OSM), old: frühere Namen (OSM)
   */
  streets: Record<string, { q?: string; qs?: 'wd' | 'name'; why?: 'bielefeld' | 'bekannt'; wd?: string; et?: string; old?: string[] }>;
}

let infoCache: Promise<StreetInfoFile | null> | null = null;
export function loadStreetInfo(): Promise<StreetInfoFile | null> {
  if (!infoCache)
    infoCache = fetch(dataUrl('street-info.json'))
      .then((r) => (r.ok ? (r.json() as Promise<StreetInfoFile>) : null))
      .catch(() => null);
  return infoCache;
}

/** Lokales Datum als Schlüssel (der Tag wechselt um Mitternacht Ortszeit) */
export function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function hasNameInfo(info: StreetInfoFile | null, s: Street): boolean {
  const x = info?.streets[s.id];
  return !!x && (!!(x.q && info!.entities[x.q]) || !!x.et);
}

export interface DayPick {
  day: string;
  id: string;
  /** Trainingsgebiet, für das die Straße gewählt wurde ('' = ganz Bielefeld) */
  area?: string;
}

/** Kandidaten: sinnvolle, befahrbare Straßen im Trainingsgebiet; feste Reihenfolge (unabhängig von Ladereihenfolge) */
export function candidatePool(ds: Dataset, area?: AreaFilter | null): Street[] {
  return ds.streets.filter((s) => s.len >= 250 && s.rank <= 4 && s.e.some((i) => ds.edges[i].flags & FLAG_CAR) && (!area || area.hasStreet(s))).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Straße für einen Tag und ein Gebiet (rein, deterministisch; ohne Speicherzugriff) */
export function pickStreetOfDay(ds: Dataset, info: StreetInfoFile | null, day: string, history: DayPick[], area?: AreaFilter | null): Street | null {
  const areaKey = area?.key ?? '';
  const prev = history.find((h) => h.day === day && (h.area ?? '') === areaKey);
  if (prev) {
    const s = ds.streets.find((x) => x.id === prev.id);
    if (s && (!area || area.hasStreet(s))) return s;
  }
  let all = candidatePool(ds, area);
  // sehr kleine Gebiete: auch kürzere Straßen zulassen (immer innerhalb des Gebiets)
  if (all.length < 10 && area) all = ds.streets.filter((s) => area.hasStreet(s) && s.e.some((i) => ds.edges[i].flags & FLAG_CAR)).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (!all.length) return null;
  const recent = new Set(history.filter((h) => h.day !== day).slice(-365).map((h) => h.id));
  const fresh = all.filter((s) => !recent.has(s.id));
  const pool = fresh.length ? fresh : all;
  const withInfo = pool.filter((s) => hasNameInfo(info, s));
  const h = hash(`${day}|${areaKey}`);
  const src = withInfo.length && h % 3 === 0 ? withInfo : pool;
  return src[hash(`${day}#${areaKey}`) % src.length];
}

/** Gespeicherte Wahl laden bzw. für heute (und dieses Gebiet) festlegen */
export async function streetOfToday(ds: Dataset, info: StreetInfoFile | null, area?: AreaFilter | null, now = new Date()): Promise<Street | null> {
  const day = localDay(now);
  const hist = await kvGet<DayPick[]>('streetOfDay', []);
  const s = pickStreetOfDay(ds, info, day, hist, area);
  const areaKey = area?.key ?? '';
  if (s && !hist.some((h) => h.day === day && (h.area ?? '') === areaKey && h.id === s.id)) await kvSet('streetOfDay', [...hist.filter((h) => !(h.day === day && (h.area ?? '') === areaKey)), { day, id: s.id, area: areaKey }].slice(-400));
  return s;
}

export interface NamedAfter {
  label: string;
  desc?: string;
  years?: string;
  /** Person (sonst Ort, Gebäude, Ereignis …) */
  person: boolean;
  /** belegt (OSM-Tag oder Wikidata-Eintrag der Straße) oder nur vermutet (gleicher Personenname) */
  certain: boolean;
  /** woher die Zuordnung stammt – als Satz für die Anzeige */
  basis: string;
  born?: string;
  died?: string;
  occupations: string[];
  /** Kurzbiografie aus der deutschen Wikipedia */
  summary?: string;
  wikidata: string;
  wikipedia?: string;
}

export interface StreetFacts {
  district: string;
  length: string;
  course: string | null;
  city: string | null;
  crossings: string[];
  kind: string | null;
  dup: string | null;
  namedAfter: NamedAfter | null;
  etymologyText: string | null;
  oldNames: string[];
  /** weitere örtliche Fakten (Einbahnstraße, Sackgasse, Kreisverkehr, Anzahl Anschlüsse) */
  local: string[];
  /** allgemeine Bedeutung eines Flurnamen-Bestandteils (nicht der konkrete Benennungsanlass) */
  wordMeaning: { part: string; text: string } | null;
  /** Angaben aus dem Wikidata-Eintrag der Straße selbst */
  streetItem: { wikidata: string; since?: number; wikipedia?: string; summary?: string } | null;
  /** verwendete Quellen (für die Quellenzeile) */
  sources: string[];
}

const KIND: Record<number, string> = { 1: 'Hauptverkehrsstraße', 2: 'wichtige Verbindungsstraße', 3: 'Verbindungsstraße' };
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

/** „1880-03-12“ → „12. März 1880“, „1880-03“ → „März 1880“, „-50“ → „50 v. Chr.“ */
export function formatWdDate(v?: string): string | undefined {
  const m = v?.match(/^(-?\d+)(?:-(\d\d))?(?:-(\d\d))?$/);
  if (!m) return undefined;
  const y = Number(m[1]);
  const year = y < 0 ? `${-y} v. Chr.` : String(y);
  const mon = m[2] ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!mon) return year;
  return m[3] ? `${Number(m[3])}. ${mon} ${year}` : `${mon} ${year}`;
}

const wikiUrl = (title: string) => `https://de.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
const wdUrl = (q: string) => `https://www.wikidata.org/wiki/${q}`;

/**
 * Allgemeine Wortbedeutung häufiger westfälischer/niederdeutscher Flurnamen-Bestandteile (Namenkunde).
 * Erklärt nur das Wort – nicht, warum genau diese Straße so heißt; wird in der App so gekennzeichnet.
 */
const FLUR: [RegExp, string, string][] = [
  [/siek$/i, 'Siek', 'westfälisch für eine feuchte Senke oder ein kleines Bachtal – typisch für das Ravensberger Hügelland'],
  [/kamp$/i, 'Kamp', 'ein eingefriedetes Stück Land (Acker oder Weide), von lateinisch campus'],
  [/bre+de$/i, 'Brede', 'Flurname für ein breites, großes Ackerstück'],
  [/esch$/i, 'Esch', 'die alte, meist ortsnahe Ackerflur eines Dorfes'],
  [/bruch$/i, 'Bruch', 'feuchtes, sumpfiges Gelände oder Bruchwald'],
  [/heide$/i, 'Heide', 'ehemals offenes, unbebautes und wenig fruchtbares Land'],
  [/horst$/i, 'Horst', 'ein Gehölz oder Buschwerk, oft auf einer leichten Erhebung'],
  [/hagen$/i, 'Hagen', 'ein eingehegtes, mit Hecken umgebenes Gelände'],
  [/(masch|mersch)$/i, 'Masch/Mersch', 'feuchtes Niederungs- oder Weideland (Marsch)'],
  [/brink$/i, 'Brink', 'ein Rand, Hang oder Grasanger am Dorfrand'],
  [/bleiche?$/i, 'Bleiche', 'ein Platz, auf dem Leinen in der Sonne gebleicht wurde – in der Leinenstadt Bielefeld früher verbreitet'],
  [/twe(e|i)te$/i, 'Twete', 'niederdeutsch für einen schmalen Durchgang zwischen Häusern'],
  [/patt$/i, 'Patt', 'niederdeutsch für Pfad'],
  [/kotten$/i, 'Kotten', 'ein kleines Bauernhaus bzw. eine kleine Hofstelle (Kötter)'],
];
const SUFFIX = /(straße|str\.|weg|allee|ring|damm|platz|pfad|gasse|stieg|steig|wall)$/i;

export function wordMeaning(name: string): { part: string; text: string } | null {
  if (/-[^-]+-(Straße|Weg|Platz|Allee|Ring)$/.test(name) && /^[A-ZÄÖÜ][a-zäöüß]+-/.test(name)) return null; // Personennamen
  const tokens = name.split(/[\s-]+/).filter(Boolean);
  for (const t of tokens.reverse()) {
    const w = t.replace(SUFFIX, '');
    if (!w || w.length < 3) continue;
    for (const [re, part, text] of FLUR) {
      const m = w.match(re);
      if (!m || /(steinbruch|scheide|dreesch|driesch)$/i.test(w)) continue; // andere Wörter mit gleichem Ende (Steinbruch, Markscheide, Dreesch)
      // Bestandteil muss das ganze Wort sein oder am Ende eines längeren Wortes stehen (mind. 3 Zeichen davor)
      if (w.length !== m[0].length && w.length - m[0].length < 3) continue;
      return { part, text };
    }
  }
  return null;
}

/**
 * Örtliche Fakten aus den Geodaten: Einbahnstraße, getrennte Richtungsfahrbahnen, Sackgasse, Kreisverkehr, Anschlüsse.
 * Einbahn-Abschnitte werden nach Fahrtrichtung (bezogen auf die Hauptachse) getrennt: Gibt es nennenswert beide
 * Richtungen, sind es getrennte Richtungsfahrbahnen (z. B. Schnellstraße) – keine Einbahnstraße. `overlap` ist die
 * doppelt gezählte Länge paralleler Fahrbahnen (für die Längenangabe).
 */
export function trafficFacts(ds: Dataset, s: Street, links: number): { local: string[]; overlap: number } {
  let car = 0;
  let fwd = 0;
  let bwd = 0;
  let round = false;
  const ax = (s.ax * Math.PI) / 180;
  for (const i of s.e) {
    const e = ds.edges[i];
    if (!(e.flags & FLAG_CAR)) continue;
    car += e.len;
    if (e.flags & FLAG_ROUNDABOUT) round = true;
    if (!(e.flags & (FLAG_ONEWAY | FLAG_ONEWAY_REV))) continue;
    let a = e.coords[0];
    let b = e.coords[e.coords.length - 1];
    if (e.flags & FLAG_ONEWAY_REV) [a, b] = [b, a];
    const dx = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180);
    const dy = b[1] - a[1];
    // Komponente in Richtung der Hauptachse (Kompasswinkel: 0° = Norden, 90° = Osten)
    if (dx * Math.sin(ax) + dy * Math.cos(ax) >= 0) fwd += e.len;
    else bwd += e.len;
  }
  const oneway = fwd + bwd;
  const minor = Math.min(fwd, bwd);
  const both = minor >= 100 && minor >= 0.25 * oneway;
  // nur bei einigermaßen geradem Verlauf sicher als parallele Fahrbahnen deutbar (sonst z. B. Einbahn-Schleife)
  const dual = both && s.str >= 0.5;
  const local: string[] = [];
  if (both && !dual) {
    // Einbahn-Abschnitte in beide Richtungen bei gewundenem Verlauf: keine Aussage
  } else if (dual) {
    if (oneway / car >= 0.5) local.push('überwiegend getrennte Richtungsfahrbahnen');
    else local.push('abschnittsweise getrennte Richtungsfahrbahnen');
  } else if (car > 0 && oneway / car >= 0.95) local.push('Einbahnstraße auf ganzer Länge');
  else if (car > 0 && oneway / car >= 0.15) local.push('teilweise Einbahnstraße');
  if (s.cul) local.push('Sackgasse – mindestens ein Ende ohne Durchfahrt');
  if (round) local.push('mit Kreisverkehr');
  if (links >= 4) local.push(`Anschluss an ${links} andere Straßen`);
  return { local, overlap: dual ? minor : 0 };
}

/** Fakten zu einer Straße – ausschließlich aus Geodaten und belegten (bzw. als vermutet gekennzeichneten) Angaben */
export function streetFacts(ds: Dataset, s: Street, info: StreetInfoFile | null): StreetFacts {
  const d = s.d.length ? (s.d.length === 1 || s.d[0].s >= 0.8 ? `im Stadtbezirk ${s.d[0].n}` : `in den Stadtbezirken ${s.d.slice(0, 3).map((x) => x.n).join(', ')}`) : 'in Bielefeld';
  const cross = new Map<number, Street>();
  for (const it of ds.intersectionsByStreet.get(s.idx) ?? []) for (const o of it.s) if (o !== s.idx && ds.streets[o].name !== s.name) cross.set(o, ds.streets[o]);
  const traffic = trafficFacts(ds, s, cross.size);
  // Länge: parallele Richtungsfahrbahnen nur einmal zählen
  const len = Math.max(0, s.len - traffic.overlap);
  const km = len >= 1000 ? `${(len / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(len / 10) * 10} m`;
  const crossings = [...cross.values()].sort((a, b) => a.rank - b.rank || b.len - a.len).slice(0, 3).map((x) => x.name);
  const x = info?.streets[s.id];
  const ent = x?.q ? info?.entities[x.q] : undefined;
  const years = ent?.h && (ent.b || ent.x) ? `${ent.b ?? '?'}–${ent.x ?? ''}`.replace(/–$/, '') : undefined;
  const sources = new Set(['OpenStreetMap']);
  let namedAfter: NamedAfter | null = null;
  if (ent && x?.q) {
    const certain = x.qs !== 'name';
    const basis =
      x.qs === 'wd'
        ? 'laut Wikidata-Eintrag der Straße („benannt nach“)'
        : x.qs === 'name'
          ? `vermutlich – nur über den gleichen Namen zugeordnet${x.why === 'bielefeld' ? ' (einzige gleichnamige Person mit Bielefeld-Bezug in Wikidata)' : x.why === 'bekannt' ? ' (mit Abstand bekannteste gleichnamige Person in Wikidata)' : ''}; nicht durch einen Straßeneintrag belegt`
          : 'laut OpenStreetMap (Namensherkunft der Straße)';
    const place = (date?: string, p?: string) => [formatWdDate(date), p ? `in ${p}` : ''].filter(Boolean).join(' ') || undefined;
    namedAfter = {
      label: ent.l,
      // Lebensdaten stehen schon dabei – „(1898–1964)“ am Ende der Beschreibung nicht wiederholen
      desc: years && ent.d ? ent.d.replace(/\s*\(\s*\d{3,4}\s*[–-]\s*\d{3,4}\s*\)\s*$/, '') || undefined : ent.d,
      years,
      person: !!ent.h,
      certain,
      basis,
      born: ent.h ? place(ent.bd ?? (ent.b ? String(ent.b) : undefined), ent.bp) : undefined,
      died: ent.h ? place(ent.xd ?? (ent.x ? String(ent.x) : undefined), ent.xp) : undefined,
      occupations: ent.o ?? [],
      summary: ent.wx,
      wikidata: wdUrl(x.q),
      wikipedia: ent.w ? wikiUrl(ent.w) : undefined,
    };
    sources.add('Wikidata');
    if (ent.wx) sources.add('Wikipedia');
  }
  const item = x?.wd ? info?.entities[x.wd] : undefined;
  const streetItem = item && x?.wd ? { wikidata: wdUrl(x.wd), since: item.inc, wikipedia: item.w ? wikiUrl(item.w) : undefined, summary: item.wx } : null;
  if (streetItem) {
    sources.add('Wikidata');
    if (streetItem.summary) sources.add('Wikipedia');
  }
  const meaning = namedAfter?.person ? null : wordMeaning(s.name);
  if (meaning) sources.add('Namenkunde');
  return {
    district: d,
    length: km,
    course: s.str >= 0.6 ? `verläuft etwa ${axisName(s.ax)}` : s.str < 0.35 ? 'verläuft stark gewunden' : null,
    city: cityRelation(s.c),
    crossings,
    kind: KIND[s.rank] ?? null,
    dup: s.dup ? `Den Namen gibt es ${s.dup}× in Bielefeld.` : null,
    namedAfter,
    etymologyText: x?.et ?? null,
    oldNames: x?.old ?? [],
    local: traffic.local,
    wordMeaning: meaning,
    streetItem,
    sources: [...sources],
  };
}
