import { describe, expect, it } from 'vitest';
import { newItem, review, statusOf, scoreToGrade, weakness, RELEARN_MS } from '../../src/learning/srs';
import { scoreStreetAnswer, selectStreets, scoreFromDistance } from '../../src/learning/quiz';
import { streetItemId } from '../../src/learning/service';
import { realDataset, seeded } from './helpers';
import { buildAreaFilter } from '../../src/data/areas';
import { pointAlong } from '../../src/geo/geo';

const DAY = 86400000;

describe('Wiederholungssystem', () => {
  it('verlängert Abstände bei richtigen Antworten', () => {
    let it = newItem('street:x', 'street', 'x', 'X', undefined, 0);
    it = review(it, { score: 1, ms: 3000, now: 0 });
    expect(it.interval).toBe(1);
    it = review(it, { score: 1, ms: 3000, now: DAY });
    expect(it.interval).toBe(3);
    it = review(it, { score: 1, ms: 3000, now: 4 * DAY });
    expect(it.interval).toBeGreaterThan(6);
    expect(it.due).toBe(4 * DAY + it.interval * DAY);
  });
  it('setzt bei Fehlern zurück und merkt sich das Fehlermuster', () => {
    let it = newItem('street:x', 'street', 'x', 'X', undefined, 0);
    it = review(it, { score: 1, ms: 3000, now: 0 });
    it = review(it, { score: 1, ms: 3000, now: DAY });
    it = review(it, { score: 0.1, ms: 3000, now: 2 * DAY, errorType: 'falscher-bezirk' });
    expect(it.reps).toBe(0);
    expect(it.lapses).toBe(1);
    expect(it.due).toBe(2 * DAY + RELEARN_MS);
    expect(it.errors['falscher-bezirk']).toBe(1);
    expect(statusOf(it)).toBe('lernend');
    expect(weakness(it)).toBeGreaterThan(0.2);
  });
  it('wertet langsame Antworten ab', () => {
    expect(scoreToGrade(1, 2000)).toBe(5);
    expect(scoreToGrade(1, 60000)).toBe(4);
    expect(scoreToGrade(0.6, 60000)).toBe(3);
  });
  it('senkt den Leichtigkeitsfaktor bei knappen Antworten', () => {
    const a = review(newItem('a', 'street', 'a', 'a'), { score: 0.55, ms: 1000 });
    const b = review(newItem('b', 'street', 'b', 'b'), { score: 1, ms: 1000 });
    expect(a.ease).toBeLessThan(b.ease);
  });
});

describe('Straßenquiz', () => {
  const ds = realDataset();
  const herforder = ds.streets.find((s) => s.name === 'Herforder Straße')!;
  it('bewertet anhand der Geometrie, nicht nur des Mittelpunkts', () => {
    // Punkt direkt auf einem entfernten Abschnitt der langen Straße
    const e = ds.edges[herforder.e[herforder.e.length - 1]];
    const p = pointAlong(e.coords, e.len / 2);
    const res = scoreStreetAnswer(ds, herforder, p);
    expect(res.grade).toBe('treffer');
    expect(res.score).toBe(1);
  });
  it('vergibt weich abnehmende Punkte', () => {
    expect(scoreFromDistance(10)).toBe(1);
    expect(scoreFromDistance(300)).toBeGreaterThan(0.4);
    expect(scoreFromDistance(300)).toBeLessThan(0.6);
    expect(scoreFromDistance(3000)).toBeLessThan(0.01);
  });
  it('erkennt gleichnamige Straßen an anderem Ort', () => {
    const dupName = [...ds.byStreetName.entries()].find(([, l]) => l.length >= 2 && l.every((s) => s.len > 200))!;
    const [a, b] = dupName[1];
    const res = scoreStreetAnswer(ds, a, ds.edges[b.e[0]].coords[0]);
    if (ds.distanceToStreet(ds.edges[b.e[0]].coords[0], a).dist > 50) {
      expect(res.sameName?.idx).toBe(b.idx);
      expect(res.errorType).toBe('namensvetter');
    }
  });
  it('wählt fällige Wiederholungen zuerst', () => {
    const s = ds.streets[10];
    const it = { ...newItem(streetItemId(s.id), 'street' as const, s.id, s.name), attempts: 2, due: 0 };
    const sel = selectStreets(ds, new Map([[it.id, it]]), { difficulty: 3, count: 5, mode: 'due' });
    expect(sel[0].idx).toBe(s.idx);
  });
  it('filtert nach Stadtbezirk und Schwierigkeit', () => {
    const sel = selectStreets(ds, new Map(), { difficulty: 1, count: 20, mode: 'random', area: buildAreaFilter(ds, { name: 'S', districts: ['Sennestadt'], polygons: [] }, 'd:Sennestadt'), rng: seeded(2) });
    expect(sel.length).toBeGreaterThan(3);
    for (const s of sel) {
      expect(s.d.some((d) => d.n === 'Sennestadt')).toBe(true);
      expect(ds.streetDifficulty(s)).toBe(1);
    }
  });
});
