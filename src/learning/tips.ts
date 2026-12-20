/**
 * Tippsystem: gestufte Hilfen je Aufgabentyp, automatisch aus den Geodaten erzeugt.
 *
 * Grundsätze
 *  - Ein Tipp verrät nie direkt die Lösung (Prüfung: kein Tipptext enthält einen gesuchten Namen).
 *  - Nur Tipps mit eindeutiger Datengrundlage werden angeboten; fehlt sie, entfällt der Tipp.
 *  - Reihenfolge (lernpsychologisch): zuerst ein Abruf-Hinweis aus dem Kontext (eigenes Wissen aktivieren),
 *    dann ein Zusammenhang im Straßennetz, dann räumliche Eingrenzung (erst grob, dann eng),
 *    Namensfragmente zuletzt – jeder weitere Tipp macht die Aufgabe leichter.
 *
 * Gewichtung (nachvollziehbar): Jeder Tipp hat einen Abzug (10–25 %). Ergebnis = Ergebnis × (1 − Summe der Abzüge),
 * höchstens 50 % Abzug. Eine richtige Lösung mit Tipps zählt damit weiterhin als richtig, aber nicht als
 * „selbstständig gelöst“ (für „gefestigt“ ist eine Lösung ohne Tipp nötig, siehe stats/knowledge.ts).
 */
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { bearing, haversine, LocalProjection, pointAlong, type LngLat } from '../geo/geo';
import { compassName8, relativeSide, scoreCompass } from '../geo/heading';
import { normalizeName } from './names';
import { onStreet } from '../data/grammar';

export type TipKind = 'kontext' | 'netz' | 'bereich' | 'name' | 'auswahl';
export interface Tip {
  id: string;
  kind: TipKind;
  title: string;
  text: string;
  cost: number;
  circle?: { center: LngLat; radius: number };
  district?: string; // Bezirk auf der Karte hervorheben
  removeOptions?: number[]; // Indizes falscher Antwortoptionen, die ausgeblendet werden
}

export const MAX_TIP_PENALTY = 0.5;
export const KIND_LABEL: Record<TipKind, string> = { kontext: 'Umgebung', netz: 'Straßennetz', bereich: 'Eingrenzung', name: 'Name', auswahl: 'Auswahl' };

/** Summe der Abzüge (gedeckelt) */
export function tipCost(used: Pick<Tip, 'cost'>[]): number {
  return Math.min(MAX_TIP_PENALTY, used.reduce((a, t) => a + t.cost, 0));
}
/** Ergebnis nach Tippnutzung */
export function applyTips(score: number, used: Pick<Tip, 'cost'>[]): number {
  return Math.max(0, Math.min(1, score * (1 - tipCost(used))));
}
/** Felder für das Lernereignis (Statistik: selbstständig vs. mit Tipp) */
export function tipDetail(raw: number, used: Pick<Tip, 'id' | 'cost'>[]): Record<string, unknown> {
  if (!used.length) return {};
  return { tips: used.map((t) => t.id), tipCost: Math.round(tipCost(used) * 100) / 100, rawScore: Math.round(raw * 1000) / 1000 };
}

// ------------------------------------------------------------ Hilfen
/** Deterministischer Zufall aus einem Text (Tipps ändern sich beim erneuten Anzeigen nicht) */
export function seededRng(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  let s = h >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Kreis mit Radius r, der den Punkt p sicher enthält, dessen Mitte aber nicht auf p liegt */
export function containingCircle(p: LngLat, r: number, rng: () => number): { center: LngLat; radius: number } {
  const pr = new LocalProjection(p[1], p[0]);
  const ang = rng() * 2 * Math.PI;
  const off = r * (0.25 + rng() * 0.35); // 25–60 % des Radius: Mitte nie auf dem Ziel, Ziel immer innen
  return { center: pr.toLngLat(Math.sin(ang) * off, Math.cos(ang) * off), radius: r };
}

/** Ein Punkt der Straßengeometrie (nicht nur der Mittelpunkt, damit Kreise nicht immer gleich liegen) */
function streetPoint(ds: Dataset, s: Street, rng: () => number): LngLat {
  const e = ds.edges[s.e[Math.floor(rng() * s.e.length)]];
  return pointAlong(e.coords, e.len * (0.2 + rng() * 0.6));
}

export const CITY_CENTER: LngLat = [8.5333, 52.0222]; // Jahnplatz

const ADJ: Record<string, string> = { Norden: 'nördlich', Nordosten: 'nordöstlich', Osten: 'östlich', Südosten: 'südöstlich', Süden: 'südlich', Südwesten: 'südwestlich', Westen: 'westlich', Nordwesten: 'nordwestlich' };

/** „ca. 3,5 km nordöstlich der Innenstadt“ (Bezug: Jahnplatz) */
export function cityRelation(p: LngLat): string | null {
  const d = haversine(CITY_CENTER, p);
  if (d < 700) return 'in der Innenstadt (nahe Jahnplatz)';
  const dist = d < 2000 ? `${Math.round(d / 100) * 100} m` : `${(Math.round(d / 500) / 2).toString().replace('.', ',')} km`;
  return `ca. ${dist} ${ADJ[compassName8(bearing(CITY_CENTER, p))]} der Innenstadt`;
}

/** Bezirk(e) einer Straße als Text, nur wenn eindeutig (Hauptanteil ≥ 60 %) */
function districtText(s: Street): string | null {
  const d = s.d[0];
  if (!d) return null;
  if (d.s >= 0.6) return d.n;
  if (s.d[1]) return `${d.n} / ${s.d[1].n}`;
  return d.n;
}

/** Querstraßen einer Straße, bevorzugt bekannte und wichtige; ohne ausgeschlossene Namen */
export function crossingStreets(ds: Dataset, s: Street, exclude: Set<string>, known?: Set<number>, area?: AreaFilter | null): Street[] {
  const others = new Map<number, Street>();
  for (const it of ds.intersectionsByStreet.get(s.idx) ?? []) for (const o of it.s) if (o !== s.idx) others.set(o, ds.streets[o]);
  const all = [...others.values()].filter((o) => o.name !== s.name && !exclude.has(normalizeName(o.name)));
  // Bezugsstraßen bevorzugt aus dem Trainingsgebiet (nur wenn es dort keine gibt, eine Grenzstraße)
  const inside = area ? all.filter((o) => area.hasStreet(o)) : all;
  return (inside.length ? inside : all)
    .sort((a, b) => Number(known?.has(b.idx) ?? 0) - Number(known?.has(a.idx) ?? 0) || a.rank - b.rank || b.len - a.len);
}

/** Prüft, dass kein Tipptext einen der gesuchten Namen enthält (Schutz vor versehentlichem Verraten) */
export function safeTips(tips: Tip[], secretNames: string[]): Tip[] {
  const secrets = secretNames.map(normalizeName).filter((x) => x.length >= 3);
  return tips.filter((t) => {
    const txt = normalizeName(t.text);
    return !secrets.some((sec) => txt.includes(sec));
  });
}

// ------------------------------------------------------------ Namensfragmente

const SUFFIXES = ['strasse', 'straße', 'weg', 'allee', 'platz', 'ring', 'damm', 'gasse', 'pfad', 'ufer', 'chaussee', 'steig', 'stieg', 'twete', 'brink', 'kamp'];
const GENERIC_WORDS = new Set(['straße', 'strasse', 'str.', 'weg', 'allee', 'platz', 'ring', 'damm', 'gasse', 'pfad', 'ufer', 'chaussee', 'steig', 'twete', 'am', 'an', 'auf', 'im', 'in', 'zum', 'zur', 'der', 'die', 'das', 'dem', 'den', 'des', 'beim', 'bei', 'hinter', 'vor', 'unter', 'über', 'alte', 'alter', 'altes', 'alten', 'neue', 'neuer', 'neues', 'neuen', 'große', 'großer', 'kleine', 'kleiner', 'st.', 'sankt', 'von', 'vom', 'und']);

interface Part {
  text: string;
  distinct: boolean; // muss erraten werden
}

/** Zerlegt einen Straßennamen in Wortteile (Trennzeichen bleiben erhalten) und markiert die zu erratenden Teile */
export function nameParts(name: string): Part[] {
  const out: Part[] = [];
  for (const tok of name.split(/([\s-]+)/)) {
    if (!tok) continue;
    if (/^[\s-]+$/.test(tok)) {
      out.push({ text: tok, distinct: false });
      continue;
    }
    const low = tok.toLowerCase();
    if (GENERIC_WORDS.has(low)) {
      out.push({ text: tok, distinct: false });
      continue;
    }
    const suf = SUFFIXES.find((x) => low.endsWith(x) && low.length - x.length >= 3);
    if (suf) {
      out.push({ text: tok.slice(0, tok.length - suf.length), distinct: true });
      out.push({ text: tok.slice(tok.length - suf.length), distinct: false });
    } else out.push({ text: tok, distinct: true });
  }
  return out;
}

const isLetter = (c: string) => /[\p{L}\p{N}]/u.test(c);
const MASK = '•';

/** Anzahl sinnvoller Namensstufen: kurze Namen bekommen weniger Hilfe, damit nichts verraten wird */
export function nameHintLevels(name: string): number {
  const letters = nameParts(name).filter((p) => p.distinct).reduce((a, p) => a + [...p.text].filter(isLetter).length, 0);
  if (letters === 0) return 0;
  if (letters <= 3) return 1;
  if (letters <= 6) return 2;
  return 3;
}

/**
 * Maskierter Name.
 * Stufe 1: Aufbau (Wortanzahl, Bindestriche, Straßentyp), Buchstaben verdeckt – „•••••••••-•••••-Straße“
 * Stufe 2: zusätzlich Anfangsbuchstaben – „F••••••••-E••••-Straße“
 * Stufe 3: weitere Buchstaben, je Wortteil höchstens 40 % und immer mindestens 2 verdeckt – „Fri••••••-Eb•••-Straße“
 */
export function nameHint(name: string, level: number): string {
  const parts = nameParts(name);
  return parts
    .map((p) => {
      if (!p.distinct) return p.text;
      const chars = [...p.text];
      const letterIdx = chars.map((c, i) => (isLetter(c) ? i : -1)).filter((i) => i >= 0);
      const n = letterIdx.length;
      let reveal = 0;
      if (level >= 2) reveal = 1;
      if (level >= 3) reveal = Math.max(1, Math.min(Math.floor(n * 0.4), n - 2));
      if (n <= 2) reveal = 0; // sehr kurze Wortteile nie aufdecken
      const shown = new Set(letterIdx.slice(0, reveal));
      return chars.map((c, i) => (isLetter(c) && !shown.has(i) ? MASK : c)).join('');
    })
    .join('');
}

function nameTips(name: string, idPrefix = 'name', label = ''): Tip[] {
  const levels = nameHintLevels(name);
  const out: Tip[] = [];
  const titles = ['Aufbau des Namens', 'Anfangsbuchstaben', 'Weitere Buchstaben'];
  const costs = [0.1, 0.15, 0.2];
  for (let l = 1; l <= levels; l++) out.push({ id: `${idPrefix}-${l}`, kind: 'name', title: titles[l - 1], text: `${label}${nameHint(name, l)}`, cost: costs[l - 1] });
  // Stufe ohne Informationsgewinn weglassen (z. B. Stufe 3 = Stufe 2 bei kurzen Wortteilen)
  return out.filter((t, i) => i === 0 || t.text !== out[i - 1].text);
}

// ------------------------------------------------------------ Strategien je Aufgabentyp

/** Straße auf der Karte finden (Name bekannt): Bezirk → Querstraße → großer Kreis → kleiner Kreis */
export function tipsFindStreet(ds: Dataset, s: Street, opts: { areaDistricts?: string[]; known?: Set<number>; area?: AreaFilter | null } = {}): Tip[] {
  const rng = seededRng(`find:${s.id}`);
  const tips: Tip[] = [];
  const dt = districtText(s);
  if (dt && !(opts.areaDistricts?.length === 1 && opts.areaDistricts[0] === s.d[0]?.n)) tips.push({ id: 'kontext-bezirk', kind: 'kontext', title: 'Stadtbezirk', text: `Die Straße liegt im Stadtbezirk ${dt}.`, cost: 0.1, district: s.d[0]?.s >= 0.6 ? s.d[0].n : undefined });
  const cross = crossingStreets(ds, s, new Set([normalizeName(s.name)]), opts.known, opts.area)[0];
  if (cross) tips.push({ id: 'netz-kreuzt', kind: 'netz', title: 'Zusammenhang', text: `Sie trifft auf die ${cross.name}${cross.dup ? ` (${cross.d[0]?.n ?? ''})` : ''}.`, cost: 0.15 });
  const big = Math.round(Math.max(900, Math.min(1600, s.len * 0.6)) / 100) * 100;
  tips.push({ id: 'bereich-weit', kind: 'bereich', title: 'Grobe Eingrenzung', text: `Ein Teil der Straße liegt im markierten Kreis (Radius ${(big / 1000).toFixed(1).replace('.', ',')} km).`, cost: 0.15, circle: containingCircle(streetPoint(ds, s, rng), big, rng) });
  tips.push({ id: 'bereich-eng', kind: 'bereich', title: 'Enge Eingrenzung', text: 'Ein Teil der Straße liegt im kleinen Kreis (Radius 350 m).', cost: 0.2, circle: containingCircle(streetPoint(ds, s, rng), 350, rng) });
  return safeTips(tips, []);
}

/** Straßennamen nennen (Ort bekannt/gezeigt): Umgebung → Querstraße → Namensfragmente */
export function tipsNameStreet(ds: Dataset, s: Street, opts: { at?: LngLat; exclude?: string[]; prevStreet?: string; showDistrict?: boolean; known?: Set<number>; area?: AreaFilter | null } = {}): Tip[] {
  const tips: Tip[] = [];
  const exclude = new Set([s.name, ...(opts.exclude ?? [])].map(normalizeName));
  if (opts.prevStreet && !exclude.has(normalizeName(opts.prevStreet))) tips.push({ id: 'kontext-vorher', kind: 'kontext', title: 'Vorherige Straße', text: `Du kommst von der ${opts.prevStreet}.`, cost: 0.1 });
  if (opts.showDistrict !== false) {
    const d = opts.at ? ds.districtOf(opts.at) : s.d[0]?.n;
    if (d) tips.push({ id: 'kontext-bezirk', kind: 'kontext', title: 'Stadtbezirk', text: `Die Straße liegt im Stadtbezirk ${d}.`, cost: 0.1 });
  }
  const cross = crossingStreets(ds, s, exclude, opts.known, opts.area).slice(0, 2);
  if (cross.length) tips.push({ id: 'netz-kreuzt', kind: 'netz', title: 'Zusammenhang', text: `Sie trifft auf ${cross.map((c) => `die ${c.name}`).join(' und ')}.`, cost: 0.15 });
  tips.push(...nameTips(s.name));
  return safeTips(tips, [s.name, ...(opts.exclude ?? [])]);
}

/** Mehrere Namen an einer Kreuzung: Umgebung → Namensaufbau → Anfangsbuchstaben → weitere Buchstaben */
export function tipsNameIntersection(ds: Dataset, names: string[], at: LngLat): Tip[] {
  const tips: Tip[] = [];
  const d = ds.districtOf(at);
  const rel = cityRelation(at);
  if (d || rel) tips.push({ id: 'kontext-lage', kind: 'kontext', title: 'Lage', text: `Die Kreuzung liegt ${[d ? `im Stadtbezirk ${d}` : '', rel ?? ''].filter(Boolean).join(', ')}.`, cost: 0.1 });
  const levels = Math.max(0, ...names.map(nameHintLevels));
  const titles = ['Aufbau der Namen', 'Anfangsbuchstaben', 'Weitere Buchstaben'];
  const costs = [0.1, 0.15, 0.2];
  for (let l = 1; l <= levels; l++) tips.push({ id: `name-${l}`, kind: 'name', title: titles[l - 1], text: names.map((n) => nameHint(n, Math.min(l, nameHintLevels(n)))).join(' · '), cost: costs[l - 1] });
  return safeTips(tips, names);
}

/**
 * Himmelsrichtung der Fahrt-/Blickrichtung: Lage der Innenstadt relativ zu dir → halbe Windrose → zwei Richtungen.
 * Die verbleibenden Optionen enthalten immer die richtige (bei Grenzfällen beide richtigen) Richtung.
 */
export function tipsCompass(point: LngLat, heading: number, key: string): Tip[] {
  const tips: Tip[] = [];
  const rng = seededRng(`compass:${key}`);
  if (haversine(point, CITY_CENTER) > 700) tips.push({ id: 'kontext-innenstadt', kind: 'kontext', title: 'Bezugspunkt', text: `Die Innenstadt (Jahnplatz) liegt ${relativeSide(heading, bearing(point, CITY_CENTER))}.`, cost: 0.15 });
  const { truthSector, alsoCorrect } = scoreCompass(0, heading);
  // halbe Windrose: vier der fünf Richtungen ausblenden, die mindestens zwei Sektoren entfernt liegen
  const dist = (i: number) => Math.min((i - truthSector + 8) % 8, (truthSector - i + 8) % 8);
  const far = [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => dist(i) >= 2).sort((a, b) => dist(b) - dist(a) || rng() - 0.5).slice(0, 4);
  tips.push({ id: 'auswahl-haelfte', kind: 'auswahl', title: 'Halbe Windrose', text: 'Die Hälfte der Richtungen wurde ausgeblendet.', cost: 0.2, removeOptions: far });
  const keep = alsoCorrect ?? (rng() < 0.5 ? (truthSector + 1) % 8 : (truthSector + 7) % 8);
  tips.push({ id: 'auswahl-zwei', kind: 'auswahl', title: 'Zwei Richtungen', text: 'Nur noch zwei Richtungen sind möglich.', cost: 0.15, removeOptions: [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => i !== truthSector && i !== keep) });
  return tips;
}

/** Stadtbezirk bestimmen: Lage zur Innenstadt → Straßenname → Nachbarbezirke */
export function tipsDistrict(ds: Dataset, point: LngLat, street: Street | null, truth: string): Tip[] {
  const tips: Tip[] = [];
  const rel = cityRelation(point);
  if (rel) tips.push({ id: 'kontext-lage', kind: 'kontext', title: 'Lage in der Stadt', text: `Du bist ${rel}.`, cost: 0.15 });
  if (street) tips.push({ id: 'netz-strasse', kind: 'netz', title: 'Deine Straße', text: `Du bist ${onStreet(street.name)}.`, cost: 0.15 });
  const own = ds.districts.find((d) => d.name === truth);
  if (own) {
    const neighbors = ds.districts.filter((d) => d.name !== truth && d.bbox[0] <= own.bbox[2] && d.bbox[2] >= own.bbox[0] && d.bbox[1] <= own.bbox[3] && d.bbox[3] >= own.bbox[1] && touches(d.polys, own.polys));
    if (neighbors.length >= 2) tips.push({ id: 'kontext-nachbarn', kind: 'kontext', title: 'Nachbarschaft', text: `Dein Bezirk grenzt u. a. an ${neighbors.slice(0, 3).map((n) => n.name).join(', ')}.`, cost: 0.2 });
  }
  return safeTips(tips, [truth]);
}

function touches(a: LngLat[][][], b: LngLat[][][]): boolean {
  // Bezirke grenzen aneinander, wenn Randpunkte sehr nahe beieinander liegen (gemeinsame Grenze)
  const pts = (m: LngLat[][][]) => m.flatMap((p) => p[0].filter((_, i) => i % 4 === 0));
  const pb = pts(b);
  for (const p of pts(a)) for (const q of pb) if (Math.abs(p[0] - q[0]) < 0.0006 && Math.abs(p[1] - q[1]) < 0.0004 && haversine(p, q) < 40) return true;
  return false;
}

/** Eigene Position tippen: Bezirk → Lage zur Innenstadt → großer Kreis → kleiner Kreis */
export function tipsPosition(ds: Dataset, point: LngLat, key: string, opts: { street?: Street | null; districtKnown?: boolean } = {}): Tip[] {
  const rng = seededRng(`pos:${key}`);
  const tips: Tip[] = [];
  const d = ds.districtOf(point);
  if (d && !opts.districtKnown) tips.push({ id: 'kontext-bezirk', kind: 'kontext', title: 'Stadtbezirk', text: `Du bist im Stadtbezirk ${d}.`, cost: 0.1, district: d });
  if (opts.street) tips.push({ id: 'netz-strasse', kind: 'netz', title: 'Deine Straße', text: `Du bist ${onStreet(opts.street.name)}.`, cost: 0.15 });
  tips.push({ id: 'bereich-weit', kind: 'bereich', title: 'Grobe Eingrenzung', text: 'Du bist im markierten Kreis (Radius 1,5 km).', cost: 0.15, circle: containingCircle(point, 1500, rng) });
  tips.push({ id: 'bereich-eng', kind: 'bereich', title: 'Enge Eingrenzung', text: 'Du bist im kleinen Kreis (Radius 500 m).', cost: 0.2, circle: containingCircle(point, 500, rng) });
  return tips;
}

/** Auswahlaufgaben: falsche Antworten ausblenden (höchstens bis zwei Optionen übrig sind) */
export function tipsEliminate(options: { correct: boolean }[], key: string, firstCost = 0.15): Tip[] {
  const rng = seededRng(`elim:${key}`);
  const wrong = options.map((o, i) => (o.correct ? -1 : i)).filter((i) => i >= 0);
  const order = wrong.map((i) => ({ i, r: rng() })).sort((a, b) => a.r - b.r).map((x) => x.i);
  const tips: Tip[] = [];
  const maxRemove = Math.max(0, options.length - 2);
  for (let k = 0; k < Math.min(maxRemove, order.length, 2); k++)
    tips.push({ id: `auswahl-${k + 1}`, kind: 'auswahl', title: k ? 'Noch eine falsche Antwort weg' : 'Eine falsche Antwort weg', text: k ? 'Eine weitere falsche Antwort wurde ausgeblendet.' : 'Eine falsche Antwort wurde ausgeblendet.', cost: firstCost, removeOptions: order.slice(0, k + 1) });
  return tips;
}

/** Nächste Hauptstraße: Entfernung und Richtung → Auswahl eingrenzen */
export function tipsMainRoad(ds: Dataset, point: LngLat, s: Street, options: { correct: boolean }[], key: string): Tip[] {
  const near = ds.distanceToStreet(point, s);
  const tips: Tip[] = [{ id: 'kontext-richtung', kind: 'kontext', title: 'Richtung', text: `Die gesuchte Hauptstraße liegt ca. ${Math.max(50, Math.round(near.dist / 50) * 50)} m entfernt in Richtung ${compassName8(bearing(point, near.point))}.`, cost: 0.15 }];
  return [...tips, ...tipsEliminate(options, key)];
}

/** Routenplanung: tragende Straßen einer sinnvollen Route (ohne Start-/Zielstraßen) */
export function tipsRoute(keyStreets: string[]): Tip[] {
  return keyStreets.slice(0, 2).map((n, i) => ({ id: `netz-route-${i + 1}`, kind: 'netz' as const, title: i ? 'Weitere Straße' : 'Tragende Straße', text: i ? `… und weiter über die ${n}.` : `Eine gute Route nutzt die ${n}.`, cost: 0.15 }));
}

/** Ziel auf der Karte finden (Kreuzung/Ort genannt): Bezirk → großer Kreis → kleiner Kreis */
export function tipsLocate(ds: Dataset, point: LngLat, key: string): Tip[] {
  return tipsPosition(ds, point, key).map((t) => ({ ...t, text: t.text.replace(/^Du bist/, 'Das Ziel liegt') }));
}
