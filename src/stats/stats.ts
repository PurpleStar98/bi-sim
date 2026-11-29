/** Kennzahlen aus Lernstand, Antworten und Trainingseinheiten (keine künstlichen Punkte). */
import type { Dataset } from '../data/dataset';
import { isDue, statusOf, weakness, type ItemKind, type LearnItem, type Status } from '../learning/srs';
import type { Attempt, Session } from '../storage/db';

const DAY = 86400000;

export function dayKey(ts: number) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface Overview {
  totalStreets: number;
  trained: number;
  secure: number;
  unknown: number;
  dueToday: number;
  dueByKind: Record<ItemKind, number>;
  accuracy: number;
  avgMs: number;
  weekMinutes: number;
  streakDays: number;
  byKind: Record<ItemKind, { items: number; accuracy: number; secure: number }>;
}

export function overview(ds: Dataset, items: LearnItem[], attempts: Attempt[], sessions: Session[], now = Date.now()): Overview {
  const streets = items.filter((i) => i.kind === 'street');
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const kinds: ItemKind[] = ['street', 'intersection', 'relation', 'route', 'location'];
  const dueByKind = Object.fromEntries(kinds.map((k) => [k, items.filter((i) => i.kind === k && isDue(i, endOfDay.getTime())).length])) as Record<ItemKind, number>;
  const recent = attempts.filter((a) => a.ts > now - 30 * DAY);
  const accuracy = recent.length ? recent.reduce((s, a) => s + a.score, 0) / recent.length : NaN;
  const quizRecent = recent.filter((a) => a.module === 'quiz');
  const avgMs = quizRecent.length ? quizRecent.reduce((s, a) => s + a.ms, 0) / quizRecent.length : NaN;
  const weekMs = sessions.filter((s) => s.start > now - 7 * DAY).reduce((a, s) => a + Math.max(s.activeMs, 0), 0);
  // Serie: aufeinanderfolgende Tage mit mindestens einer Antwort (heute oder gestern beginnend)
  const days = new Set(attempts.map((a) => dayKey(a.ts)));
  let streak = 0;
  let d = now;
  if (!days.has(dayKey(d))) d -= DAY;
  while (days.has(dayKey(d))) {
    streak++;
    d -= DAY;
  }
  const byKind = Object.fromEntries(
    kinds.map((k) => {
      const list = items.filter((i) => i.kind === k);
      const att = recent.filter((a) => a.kind === k);
      return [k, { items: list.length, accuracy: att.length ? att.reduce((s, a) => s + a.score, 0) / att.length : NaN, secure: list.filter((i) => statusOf(i) === 'sicher').length }];
    }),
  ) as Overview['byKind'];
  return {
    totalStreets: ds.streets.length,
    trained: streets.length,
    secure: streets.filter((i) => statusOf(i) === 'sicher').length,
    unknown: ds.streets.length - streets.length,
    dueToday: Object.values(dueByKind).reduce((a, b) => a + b, 0),
    dueByKind,
    accuracy,
    avgMs,
    weekMinutes: Math.round(weekMs / 60000),
    streakDays: streak,
    byKind,
  };
}

export interface DistrictProgress {
  name: string;
  total: number;
  counts: Record<Status, number>;
  avgScore: number;
  known: number; // gefestigt + sicher
}

export function districtProgress(ds: Dataset, items: LearnItem[]): DistrictProgress[] {
  const byId = new Map(items.filter((i) => i.kind === 'street').map((i) => [i.ref, i]));
  return ds.meta.districts.map((name) => {
    const streets = ds.streets.filter((s) => s.d[0]?.n === name);
    const counts: Record<Status, number> = { neu: 0, lernend: 0, gefestigt: 0, sicher: 0 };
    let sum = 0;
    let n = 0;
    for (const s of streets) {
      const it = byId.get(s.id);
      counts[statusOf(it)]++;
      if (it) {
        sum += it.avgScore;
        n++;
      }
    }
    return { name, total: streets.length, counts, avgScore: n ? sum / n : NaN, known: counts.gefestigt + counts.sicher };
  });
}

export function weakestItems(items: LearnItem[], kind?: ItemKind, n = 10) {
  return items
    .filter((i) => i.attempts > 0 && (!kind || i.kind === kind))
    .map((i) => ({ item: i, w: weakness(i) }))
    .filter((x) => x.w > 0.25)
    .sort((a, b) => b.w - a.w)
    .slice(0, n);
}

export function dailySeries(attempts: Attempt[], sessions: Session[], days = 14, now = Date.now()) {
  const out: { day: string; label: string; count: number; accuracy: number; minutes: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const ts = now - i * DAY;
    const k = dayKey(ts);
    const att = attempts.filter((a) => dayKey(a.ts) === k);
    const ses = sessions.filter((s) => dayKey(s.start) === k);
    out.push({
      day: k,
      label: new Date(ts).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric' }),
      count: att.length,
      accuracy: att.length ? att.reduce((s, a) => s + a.score, 0) / att.length : NaN,
      minutes: Math.round(ses.reduce((s, x) => s + x.activeMs, 0) / 60000),
    });
  }
  return out;
}

export function errorPatterns(items: LearnItem[]) {
  const total: Record<string, number> = {};
  for (const i of items) for (const [k, v] of Object.entries(i.errors)) total[k] = (total[k] ?? 0) + v;
  return Object.entries(total).sort((a, b) => b[1] - a[1]);
}


/** Selbstständig gelöst vs. mit Tipp (letzte `days` Tage), je Modul */
export function tipUsage(attempts: Attempt[], days = 30, now = Date.now()) {
  const since = now - days * 86400000;
  const rows = new Map<string, { module: string; total: number; tipped: number; selfOk: number; tipOk: number; giveUp: number }>();
  for (const a of attempts) {
    if (a.ts < since) continue;
    const d = (a.detail ?? {}) as { tipCost?: number; giveUp?: string };
    const r = rows.get(a.module) ?? { module: a.module, total: 0, tipped: 0, selfOk: 0, tipOk: 0, giveUp: 0 };
    r.total++;
    const tipped = typeof d.tipCost === 'number' && d.tipCost > 0;
    if (tipped) r.tipped++;
    if (a.score >= 0.7) {
      if (tipped) r.tipOk++;
      else r.selfOk++;
    }
    if (d.giveUp) r.giveUp++;
    rows.set(a.module, r);
  }
  return [...rows.values()].sort((x, y) => y.total - x.total);
}
