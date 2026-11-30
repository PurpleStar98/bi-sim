import { describe, expect, it } from 'vitest';
import { realDataset } from './helpers';
import { buildAreaFilter } from '../../src/data/areas';
import { trainableStreets } from '../../src/data/scope';
import { computeForecast, formatDuration, formatTarget } from '../../src/stats/forecast';
import type { Attempt } from '../../src/storage/db';

const ds = realDataset();
const area = buildAreaFilter(ds, { name: 'Mitte', districts: ['Mitte'], polygons: [] }, 'd:Mitte');
const streets = trainableStreets(ds, area);
const DAY = 86400000;
const NOW = new Date(2027, 0, 20, 18, 0).getTime();
const at = (s: (typeof streets)[number], daysAgo: number, score = 1): Attempt => ({ ts: NOW - daysAgo * DAY - 3600000, kind: 'street', itemId: `street:${s.id}`, module: 'quiz', score, ms: 3000 });
/** Straße wird gelernt: richtig an fünf aufeinanderfolgenden Tagen (Schätzwert sicher ≥ 0,8), zuletzt `lastDay` Tage vor jetzt */
const learn = (s: (typeof streets)[number], lastDay: number) => [4, 3, 2, 1, 0].map((k) => at(s, lastDay + k));

describe('Lernprognose', () => {
  it('gleichmäßiges Tempo: 2 Straßen pro Tag → Prognose = offene Straßen / 2', () => {
    // 14 Tage lang täglich 2 neue Straßen gefestigt
    const atts = Array.from({ length: 14 }, (_, d) => [...learn(streets[2 * d], d), ...learn(streets[2 * d + 1], d)]).flat();
    const f = computeForecast(ds, area, atts, NOW);
    expect(f.learned).toBe(28);
    expect(f.total).toBe(streets.length);
    expect(f.status).toBe('prognose');
    // Netto-Zuwachs aus dem Verlauf (gefestigt ab der 4. richtigen Antwort)
    const h = f.history;
    expect(f.rate.d14).toBeCloseTo((f.learned - h[h.length - 15]) / 14, 9);
    expect(f.rate.d7).toBeCloseTo((f.learned - h[h.length - 8]) / 7, 9);
    expect(Math.abs(f.rate.d14! - 2)).toBeLessThan(0.2);
    expect(f.days).toBe(Math.ceil((streets.length - 28) / f.rate.d14!));
    expect(f.daysMin).toBeLessThanOrEqual(f.days!);
    expect(f.daysMax).toBeGreaterThanOrEqual(f.days!);
  });
  it('ein einzelner Ausnahmetag verzerrt die Prognose kaum (14-Tage-Mittel), die Spanne zeigt ihn', () => {
    const steady = Array.from({ length: 14 }, (_, d) => learn(streets[d], d)).flat(); // 1 pro Tag
    const burst = Array.from({ length: 20 }, (_, k) => learn(streets[100 + k], 0)).flat(); // 20 an einem Tag
    const f = computeForecast(ds, area, [...steady, ...burst], NOW);
    // der Ausreißertag zählt im Hauptwert nur 1/14, im 7-Tage-Wert 1/7
    expect(f.rate.d7! > f.rate.d14!).toBe(true);
    expect(f.rate.d14!).toBeLessThan(2.6);
    expect(f.daysMin! < f.days!).toBe(true);
    expect(f.days).toBe(Math.ceil(f.remaining / f.rate.d14!));
  });
  it('zu wenig Daten: keine scheinbar genaue Prognose', () => {
    const f = computeForecast(ds, area, [...learn(streets[0], 1), ...learn(streets[1], 0)], NOW);
    expect(f.status).toBe('zu-wenig-daten');
    expect(f.days).toBeUndefined();
    expect(f.reason).toMatch(/7 Tagen/);
    expect(computeForecast(ds, area, [], NOW).status).toBe('zu-wenig-daten');
  });
  it('zu wenige Trainingstage in den letzten 14 Tagen', () => {
    const old = Array.from({ length: 10 }, (_, d) => learn(streets[d], 16 + d)).flat();
    const f = computeForecast(ds, area, [...old, at(streets[50], 1)], NOW);
    expect(f.status).toBe('zu-wenig-daten');
    expect(f.reason).toMatch(/Trainingstage/);
  });
  it('kein Netto-Fortschritt (Fehler machen Gelerntes rückgängig) → keine Prognose', () => {
    const base = Array.from({ length: 10 }, (_, d) => learn(streets[d], 16 + d)).flat();
    // in den letzten 14 Tagen nur falsche Antworten zu bereits gelernten Straßen
    const recent = Array.from({ length: 5 }, (_, d) => at(streets[d], d + 1, 0));
    const f = computeForecast(ds, area, [...base, ...recent], NOW);
    expect(f.history[f.history.length - 15]).toBe(10);
    expect(f.learned).toBe(5);
    expect(f.status).toBe('kein-fortschritt');
    expect(f.days).toBeUndefined();
  });
  it('mit Tipp gelöst zählt nicht als gelernt', () => {
    const atts = Array.from({ length: 14 }, (_, d) => learn(streets[d], d)).flat().map((a, i) => (i % 5 === 4 ? { ...a, detail: { tipCost: 0.1, tips: ['x'] } } : a));
    const f = computeForecast(ds, area, atts, NOW);
    expect(f.learned).toBe(0);
  });
  it('verständliche Darstellung ohne Scheingenauigkeit', () => {
    expect(formatDuration(5)).toBe('5 Tagen');
    expect(formatDuration(42)).toBe('6 Wochen');
    expect(formatDuration(200)).toBe('7 Monaten');
    expect(formatDuration(5000)).toBe('mehr als 3 Jahre');
    expect(formatTarget(60, NOW)).toMatch(/^(Anfang|Mitte|Ende) März 2027$/);
  });
});
