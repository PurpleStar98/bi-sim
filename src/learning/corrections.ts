/**
 * Korrektur fehlerhaft zugeordneter Straßenfotos (Mapillary/Panoramax).
 *
 * Drei getrennte Ebenen:
 *  1. Bildstandort   – wo das Foto tatsächlich aufgenommen wurde (Punkt auf der Karte)
 *  2. Straßenzuordnung – zu welcher Straße das Foto gehört
 *  3. Neubewertung   – betroffene Lernereignisse werden nach festen Regeln angepasst
 *
 * Nachvollziehbarkeit: Jede Korrektur speichert Originalwerte, korrigierte Werte und Zeitpunkte.
 * Jedes betroffene Lernereignis behält seinen ursprünglichen Stand in detail.corrBase; Korrekturen werden
 * immer von diesem Ursprungsstand aus angewendet (idempotent, auch bei erneuter Änderung oder nach einem Import).
 * Der Lernstand (Wiederholungsplan) der betroffenen Lernobjekte wird danach vollständig aus den Antworten
 * neu berechnet – es entstehen keine doppelten Lernereignisse.
 */
import type { Dataset } from '../data/dataset';
import { haversine, type LngLat } from '../geo/geo';
import { allAttemptsRaw, deleteItem, getItem, kvGet, kvSet, putAttempt, putItem, type Attempt } from '../storage/db';
import { namesMatch } from './names';
import { scoreFromDistance } from './quiz';
import { replayItem } from './service';

export type ImageProvider = 'mapillary' | 'panoramax';

export interface ImageCorrection {
  key: string; // `${provider}:${imageId}`
  provider: ImageProvider;
  imageId: string;
  link?: string;
  createdAt: number;
  updatedAt: number;
  original: { point: LngLat; heading: number | null; streetId?: string; streetName?: string };
  corrected: {
    point?: LngLat;
    streetId?: string;
    streetName?: string;
    /** Blickrichtung der Bilddaten passt nicht zum Bild */
    headingWrong?: boolean;
    /** Bild künftig nicht mehr verwenden */
    unusable?: boolean;
  };
  /** betroffene Lernereignisse neu bewerten */
  reevaluate: boolean;
  /** Protokoll der zuletzt angewendeten Neubewertung */
  applied?: ReevalChange[];
  note?: string;
}

export interface ReevalChange {
  ts: number;
  stage?: number;
  itemFrom: string;
  itemTo: string;
  scoreFrom: number;
  scoreTo: number | null; // null = Lernereignis ungültig (keine Teilbewertung übrig)
  dropped: string[];
  rescored: string[];
}

/** Teilbewertungen einer Simulation (Schlüssel in attempt.detail) */
export const SUB_KEYS = ['strasse', 'naechste', 'abbiegen', 'danach', 'richtung', 'bezirk', 'hauptstrasse', 'position', 'ziel', 'route'] as const;
const MOVE_LIMIT = 100; // ab dieser Verschiebung des Aufnahmeorts gelten ortsbezogene Antworten als betroffen

export const imageKey = (provider: string | undefined, id: string) => `${provider ?? guessProvider(id)}:${id}`;
/** Ältere Verläufe speichern nur die Bild-ID: Mapillary-IDs sind Zahlen, Panoramax-IDs UUIDs */
export function guessProvider(id: string): ImageProvider {
  return /^\d+$/.test(id) ? 'mapillary' : 'panoramax';
}

export async function loadCorrections(): Promise<ImageCorrection[]> {
  return kvGet<ImageCorrection[]>('imageCorrections', []);
}
export async function correctionMap(): Promise<Map<string, ImageCorrection>> {
  return new Map((await loadCorrections()).map((c) => [c.key, c]));
}

interface ImageLink {
  key: string;
  point?: LngLat;
  heading?: number | null;
  streetId?: string;
}
interface SimDetail {
  stage?: number;
  image?: ImageLink;
  answers?: { strasse?: string; position?: LngLat; bezirk?: string };
  streets?: string[];
  corrBase?: { itemId: string; score: number; subs: Record<string, number>; streets?: string[]; void?: boolean };
  corr?: { key: string; v: number };
  void?: boolean;
  [k: string]: unknown;
}

/** Gehört ein Lernereignis zu diesem Bild? Neue Ereignisse speichern das Bild, ältere werden über den Simulationsverlauf zugeordnet. */
export function attemptMatchesImage(a: Attempt, key: string, historyTs: number[]): boolean {
  if (a.module !== 'simulation') return false;
  const d = a.detail as SimDetail | undefined;
  if (d?.image?.key) return d.image.key === key;
  return historyTs.some((t) => Math.abs(t - a.ts) < 5000);
}

/**
 * Neubewertung eines einzelnen Lernereignisses nach festen Regeln (rein, ohne Speicherzugriff):
 *  - Straße falsch zugeordnet: „Welche Straße?“ wird mit der gegebenen Antwort neu bewertet (falls gespeichert),
 *    sonst entfernt; Querstraße/Abbiegen (hängen von der Straße ab) entfallen.
 *  - Blickrichtung falsch: Himmelsrichtung, Querstraße und Abbiegen entfallen.
 *  - Aufnahmeort > 100 m verschoben: Position und Bezirk werden mit der gespeicherten Antwort neu bewertet
 *    (falls vorhanden), sonst entfernt; nächste Hauptstraße entfällt.
 *  - Bild unbrauchbar: alle bildbezogenen Teile (Straße, Richtung, Querstraße, Abbiegen) entfallen.
 *  - Ziel/Route bleiben: sie wurden auf der angezeigten Karte geplant und bewertet.
 *  - Neues Ergebnis = Mittel der verbleibenden Teilbewertungen; bleibt nichts übrig, wird das Ereignis ungültig.
 */
export function reevaluateAttempt(ds: Dataset, a: Attempt, c: ImageCorrection): { attempt: Attempt; change: ReevalChange | null } {
  const d = { ...((a.detail ?? {}) as SimDetail) };
  const base = d.corrBase ?? { itemId: a.itemId, score: a.score, subs: Object.fromEntries(SUB_KEYS.filter((k) => typeof d[k] === 'number').map((k) => [k, d[k] as number])), streets: d.streets, void: d.void };
  if (d.corr?.key === c.key && d.corr.v === c.updatedAt) return { attempt: a, change: null };
  const subs: Record<string, number> = { ...base.subs };
  const dropped: string[] = [];
  const rescored: string[] = [];
  const drop = (k: string) => {
    if (k in subs) {
      delete subs[k];
      dropped.push(k);
    }
  };
  const origStreet = d.image?.streetId ?? c.original.streetId ?? base.itemId.replace(/^location:/, '');
  const streetChanged = !!c.corrected.streetId && c.corrected.streetId !== origStreet;
  const corrStreet = streetChanged ? ds.streets.find((s) => s.id === c.corrected.streetId) : undefined;
  const moved = c.corrected.point ? haversine(c.corrected.point, d.image?.point ?? c.original.point) : 0;
  if (c.reevaluate) {
    if (c.corrected.unusable) ['strasse', 'richtung', 'naechste', 'abbiegen', 'danach'].forEach(drop);
    if (c.corrected.headingWrong) ['richtung', 'naechste', 'abbiegen', 'danach'].forEach(drop);
    if (streetChanged) {
      ['naechste', 'abbiegen', 'danach'].forEach(drop);
      if ('strasse' in subs) {
        const given = d.answers?.strasse;
        if (given !== undefined && corrStreet) {
          subs.strasse = given && namesMatch(given, corrStreet.name) ? 1 : 0;
          rescored.push('strasse');
        } else drop('strasse');
      }
    }
    if (moved > MOVE_LIMIT && c.corrected.point) {
      drop('hauptstrasse');
      if ('position' in subs) {
        const tap = d.answers?.position;
        if (tap) {
          subs.position = scoreFromDistance(haversine(tap, c.corrected.point), 150);
          rescored.push('position');
        } else drop('position');
      }
      if ('bezirk' in subs) {
        const given = d.answers?.bezirk;
        const truth = ds.districtOf(c.corrected.point);
        if (given && truth) {
          subs.bezirk = given === truth ? 1 : 0;
          rescored.push('bezirk');
        } else drop('bezirk');
      }
    }
  }
  const vals = Object.values(subs);
  // Ereignisse ohne Teilbewertungen (Streckenverfolgung o. Ä.) behalten ihr Ergebnis
  const hadSubs = Object.keys(base.subs).length > 0;
  const unchanged = !dropped.length && !rescored.length;
  const newScore = !hadSubs || unchanged ? base.score : vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null;
  const itemTo = streetChanged && c.reevaluate ? `location:${c.corrected.streetId}` : base.itemId;
  const next: SimDetail = { ...d, corrBase: base, corr: { key: c.key, v: c.updatedAt } };
  for (const k of SUB_KEYS) delete next[k];
  Object.assign(next, base.subs, subs);
  for (const k of dropped) delete next[k];
  if (streetChanged && c.reevaluate) next.streets = (base.streets ?? [origStreet]).map((x) => (x === origStreet ? c.corrected.streetId! : x));
  else next.streets = base.streets;
  if (newScore === null) next.void = true;
  else delete next.void;
  if (base.void) next.void = true;
  const attempt: Attempt = { ...a, itemId: itemTo, score: newScore ?? base.score, detail: next };
  return { attempt, change: { ts: a.ts, stage: d.stage, itemFrom: base.itemId, itemTo, scoreFrom: base.score, scoreTo: newScore, dropped, rescored } };
}

/** Lernereignis auf den Ursprungsstand zurücksetzen (Korrektur entfernt) */
export function revertAttempt(a: Attempt): Attempt {
  const d = { ...((a.detail ?? {}) as SimDetail) };
  const base = d.corrBase;
  if (!base) return a;
  const next: SimDetail = { ...d };
  delete next.corrBase;
  delete next.corr;
  for (const k of SUB_KEYS) delete next[k];
  Object.assign(next, base.subs);
  next.streets = base.streets;
  if (base.void) next.void = true;
  else delete next.void;
  return { ...a, itemId: base.itemId, score: base.score, detail: next };
}

async function simHistoryTs(imageId: string): Promise<number[]> {
  const hist = await kvGet<{ ts: number; image?: string }[]>('simHistory', []);
  return hist.filter((h) => h.image === imageId).map((h) => h.ts);
}

/** Vorschau: welche Lernereignisse wären wie betroffen? (ohne zu speichern) */
export async function previewCorrection(ds: Dataset, c: ImageCorrection): Promise<ReevalChange[]> {
  const ts = await simHistoryTs(c.imageId);
  const all = await allAttemptsRaw();
  return all
    .filter((a) => attemptMatchesImage(a, c.key, ts))
    .map((a) => reevaluateAttempt(ds, revertAttempt(a), { ...c, updatedAt: -1 }).change)
    .filter((x): x is ReevalChange => !!x);
}

/** Lernstand der betroffenen Lernobjekte aus den Antworten neu berechnen */
export async function rebuildItems(ds: Dataset, ids: Iterable<string>) {
  const all = await allAttemptsRaw();
  for (const id of new Set(ids)) {
    const cur = await getItem(id);
    const ref = id.replace(/^[a-z]+:/, '');
    const st = id.startsWith('location:') ? ds.streets.find((s) => s.id === ref) : undefined;
    const meta = { kind: cur?.kind ?? ('location' as const), ref: cur?.ref ?? ref, label: st ? `Standort ${st.name}` : (cur?.label ?? ref), district: st?.d[0]?.n ?? cur?.district };
    const next = replayItem(id, all, meta);
    if (next) await putItem(next);
    else if (cur) await deleteItem(id);
  }
}

/** Korrektur speichern und (falls gewählt) die betroffenen Lernereignisse neu bewerten */
export async function saveCorrection(ds: Dataset, input: Omit<ImageCorrection, 'createdAt' | 'updatedAt' | 'applied'>): Promise<ImageCorrection> {
  const list = await loadCorrections();
  const prev = list.find((x) => x.key === input.key);
  const now = Date.now();
  const c: ImageCorrection = { ...input, createdAt: prev?.createdAt ?? now, updatedAt: Math.max(now, (prev?.updatedAt ?? 0) + 1) };
  c.applied = await applyCorrection(ds, c);
  await kvSet('imageCorrections', [...list.filter((x) => x.key !== c.key), c]);
  return c;
}

/** Korrektur auf alle zugehörigen Lernereignisse anwenden (idempotent) */
export async function applyCorrection(ds: Dataset, c: ImageCorrection): Promise<ReevalChange[]> {
  const ts = await simHistoryTs(c.imageId);
  const all = await allAttemptsRaw();
  const touched = new Set<string>();
  const changes: ReevalChange[] = [];
  for (const a of all) {
    if (!attemptMatchesImage(a, c.key, ts)) continue;
    const { attempt, change } = reevaluateAttempt(ds, a, c);
    if (!change) continue;
    touched.add(a.itemId).add(attempt.itemId);
    await putAttempt(attempt);
    changes.push(change);
  }
  if (touched.size) await rebuildItems(ds, touched);
  return changes;
}

/** Korrektur entfernen: Lernereignisse auf den Ursprungsstand zurück, Lernstand neu berechnen */
export async function removeCorrection(ds: Dataset, key: string) {
  const list = await loadCorrections();
  const c = list.find((x) => x.key === key);
  if (!c) return;
  const all = await allAttemptsRaw();
  const touched = new Set<string>();
  for (const a of all) {
    const d = a.detail as SimDetail | undefined;
    if (d?.corr?.key !== key) continue;
    const r = revertAttempt(a);
    touched.add(a.itemId).add(r.itemId);
    await putAttempt(r);
  }
  await kvSet('imageCorrections', list.filter((x) => x.key !== key));
  if (touched.size) await rebuildItems(ds, touched);
}

/** Nach einem Backup-Import alle Korrekturen erneut anwenden (idempotent) */
export async function reapplyAllCorrections(ds: Dataset) {
  for (const c of await loadCorrections()) await applyCorrection(ds, c);
}

/** Text für eine Teilbewertung */
export const SUB_LABEL: Record<string, string> = { strasse: 'Straße', naechste: 'Querstraße', abbiegen: 'Abbiegen', danach: 'Übernächste Straße', richtung: 'Himmelsrichtung', bezirk: 'Bezirk', hauptstrasse: 'Hauptstraße', position: 'Position', ziel: 'Ziel', route: 'Route' };
