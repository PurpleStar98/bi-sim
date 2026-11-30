/**
 * Lernprognose: Wann sind alle Straßen des Trainingsgebiets gelernt – bei gleichbleibendem Tempo?
 *
 * „Gelernt“ = bestehende Bewertungslogik: Straßenerkennung „gefestigt“ (grün; mind. 3 Antworten, richtig an
 * mind. 2 Tagen, stabil, letzte Antwort richtig und ohne Tipp, letzte Übung < 90 Tage). Kein neues Bewertungssystem.
 *
 * Lernrate = Netto-Zuwachs gelernter Straßen pro Kalendertag: Bestand heute minus Bestand vor N Tagen, geteilt
 * durch N. Damit sind Trainingspausen, wieder verlernte Straßen (Fehler, > 90 Tage) und schwankende Tage enthalten.
 *  - Hauptwert: 14 Tage (ein einzelner sehr starker Tag zählt nur 1/14; kurze Spitzen verzerren nicht)
 *  - Spanne: kleinster und größter Wert aus 7, 14 und 28 Tagen (soweit Daten vorliegen)
 *  - Keine Prognose ohne ausreichende Grundlage: mind. 7 Tage seit der ersten Antwort im Gebiet,
 *    Antworten an mind. 3 Tagen der letzten 14 Tage und ein positiver Netto-Zuwachs von mind. 2 Straßen.
 */
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { trainableStreets } from '../data/scope';
import type { Attempt } from '../storage/db';
import { addEvidence, estimate, StreetResolver, type Evidence } from './knowledge';
import { dayKey } from './stats';

const DAY = 86400000;

export interface ForecastResult {
  total: number;
  learned: number;
  remaining: number;
  /** begonnen, aber noch nicht gefestigt */
  inProgress: number;
  /** gelernte Straßen am Ende der letzten 28 Tage (ältester zuerst, letzter Wert = jetzt) */
  history: number[];
  rate: { d7: number | null; d14: number | null; d28: number | null };
  status: 'fertig' | 'leer' | 'zu-wenig-daten' | 'kein-fortschritt' | 'prognose';
  reason?: string;
  /** Tage bis „alle gelernt“: Hauptwert und Spanne */
  days?: number;
  daysMin?: number;
  daysMax?: number;
  basis?: string;
  activeDays14: number;
  firstTs: number | null;
}

/** Zählt „gelernte“ Straßen zu einem Stichtag (nur Antworten bis zum Stichtag) */
function learnedAt(byStreet: Map<number, Attempt[]>, cutoff: number): { learned: number; started: number } {
  let learned = 0;
  let started = 0;
  for (const list of byStreet.values()) {
    let ev: Evidence | null = null;
    for (const a of list) {
      if (a.ts > cutoff) break;
      ev ??= { n: 0, wsum: 0, wscore: 0, days: new Set(), last: 0, scores: [], modules: new Set(), errors: {}, tipped: 0, lastTipped: false };
      addEvidence(ev, a, cutoff);
    }
    if (!ev) continue;
    started++;
    if (estimate(ev, cutoff).level === 'gruen') learned++;
  }
  return { learned, started };
}

export function computeForecast(ds: Dataset, area: AreaFilter | null, attempts: Attempt[], now = Date.now()): ForecastResult {
  const streets = trainableStreets(ds, area);
  const relevant = new Set(streets.map((s) => s.idx));
  const res = new StreetResolver(ds);
  // nur Straßenerkennung (Straßenquiz u. ä.) – dieselbe Kompetenz wie „Straße sicher bekannt“
  const byStreet = new Map<number, Attempt[]>();
  for (const a of attempts) {
    if (a.kind !== 'street') continue;
    for (const s of res.forItem(a.itemId, a.detail)) {
      if (!relevant.has(s)) continue;
      const l = byStreet.get(s) ?? [];
      l.push(a);
      byStreet.set(s, l);
    }
  }
  for (const l of byStreet.values()) l.sort((x, y) => x.ts - y.ts);
  const total = streets.length;
  const nowState = learnedAt(byStreet, now);
  const history: number[] = [];
  const endOf = (daysAgo: number) => {
    const d = new Date(now - daysAgo * DAY);
    d.setHours(23, 59, 59, 999);
    return Math.min(now, d.getTime());
  };
  for (let k = 28; k >= 1; k--) history.push(learnedAt(byStreet, endOf(k)).learned);
  history.push(nowState.learned);
  const areaAttempts = [...byStreet.values()].flat();
  const firstTs = areaAttempts.length ? Math.min(...areaAttempts.map((a) => a.ts)) : null;
  const activeDays14 = new Set(areaAttempts.filter((a) => a.ts > now - 14 * DAY).map((a) => dayKey(a.ts))).size;
  const learned = nowState.learned;
  const remaining = total - learned;
  const span = firstTs === null ? 0 : (now - firstTs) / DAY;
  const rateOver = (n: number) => (span >= n - 0.5 ? (learned - history[history.length - 1 - n]) / n : null);
  const rate = { d7: rateOver(7), d14: rateOver(14), d28: rateOver(28) };
  const base: ForecastResult = { total, learned, remaining, inProgress: nowState.started - learned, history, rate, status: 'zu-wenig-daten', activeDays14, firstTs };
  if (!total) return { ...base, status: 'leer', reason: 'Im Trainingsgebiet gibt es keine trainierbaren Straßen.' };
  if (remaining <= 0) return { ...base, status: 'fertig', reason: 'Alle Straßen des Gebiets sind gefestigt.' };
  if (firstTs === null) return { ...base, reason: 'Noch keine Antworten zur Lage von Straßen in diesem Gebiet (z. B. Straßenquiz).' };
  if (span < 7) return { ...base, reason: `Erst ${Math.max(1, Math.floor(span) + 1)} Tag(e) Daten – eine Prognose ist ab 7 Tagen möglich.` };
  if (activeDays14 < 3) return { ...base, reason: `In den letzten 14 Tagen nur an ${activeDays14} Tag(en) geübt – für eine belastbare Prognose sind mind. 3 Trainingstage nötig.` };
  // Hauptwert: 14 Tage; bei 7–13 Tagen Daten: über den vorhandenen Zeitraum (vorläufig)
  const window = rate.d14 !== null ? 14 : Math.floor(span);
  const main = rate.d14 ?? (learned - history[history.length - 1 - Math.min(28, window)]) / window;
  const gain = main * window;
  if (main <= 0 || gain < 2) return { ...base, status: 'kein-fortschritt', reason: `In den letzten ${window} Tagen ${gain <= 0 ? 'kein Netto-Zuwachs' : `nur ${Math.round(gain)} Straße(n) Zuwachs`} an gefestigten Straßen – daraus lässt sich kein Abschlusstermin ableiten.` };
  const rates = [rate.d7, rate.d14, rate.d28, main].filter((x): x is number => x !== null && x > 0);
  const minR = Math.min(...rates);
  const maxR = Math.max(...rates);
  // Mindestdauer: „gefestigt“ verlangt richtige Antworten an zwei verschiedenen Tagen
  const days = Math.max(2, Math.ceil(remaining / main));
  return {
    ...base,
    status: 'prognose',
    days,
    daysMin: Math.max(2, Math.ceil(remaining / maxR)),
    daysMax: Math.max(2, Math.ceil(remaining / minR)),
    basis: rate.d14 !== null ? 'Netto-Zuwachs der letzten 14 Tage' : `vorläufig: Netto-Zuwachs der bisherigen ${window} Tage`,
  };
}

/** Dauer verständlich und ohne Scheingenauigkeit */
export function formatDuration(days: number): string {
  if (days > 3 * 365) return 'mehr als 3 Jahre';
  if (days <= 21) return `${days} Tagen`;
  if (days <= 120) return `${Math.round(days / 7)} Wochen`;
  return `${Math.round(days / 30.4)} Monaten`;
}
/** Zieldatum: bei kurzer Dauer tagesgenau, sonst Monat */
export function formatTarget(days: number, now = Date.now()): string {
  const d = new Date(now + days * DAY);
  if (days > 3 * 365) return '';
  if (days <= 21) return d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
  const part = d.getDate() <= 10 ? 'Anfang' : d.getDate() <= 20 ? 'Mitte' : 'Ende';
  return `${part} ${d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}`;
}
