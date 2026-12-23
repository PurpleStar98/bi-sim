/** v0.9: Kreuzungsvorausschau ohne doppelte Aufgaben, Verlauf ohne Wettlauf beim Speichern */
import { describe, expect, it } from 'vitest';
import { haversine } from '../../src/geo/geo';
import { mergeHistory, type SimHistoryEntry } from '../../src/learning/simHistory';
import { crossingsAhead, nextCrossing, pickSimStart } from '../../src/tasks/routeTasks';
import { lookaheadItems, uniqueQuestions } from '../../src/tasks/simQuestions';
import { realDataset, seeded } from './helpers';
import { makeDataset, startOn } from './net';

describe('Kreuzungsvorausschau', () => {
  // Hauptstraße nach Osten: A –60– B –80– C –20– C2 –100– D; an B kreuzt der Birkenweg, an C/C2 (getrennte Fahrbahnen)
  // der Mittelring, an D biegt der Dornweg nur nach Süden ab
  const ds = makeDataset(
    { A: [0, 0], B: [60, 0], Bn: [60, 100], Bs: [60, -100], C: [140, 0], Cn: [140, 100], Cs: [140, -100], C2: [160, 0], C2n: [160, 100], C2s: [160, -100], D: [260, 0], Ds: [260, -120], E: [400, 0] },
    [
      ['A', 'B', 'Langstraße'], ['B', 'C', 'Langstraße'], ['C', 'C2', 'Langstraße'], ['C2', 'D', 'Langstraße'], ['D', 'E', 'Langstraße'],
      ['B', 'Bn', 'Birkenweg'], ['B', 'Bs', 'Birkenweg'], ['C', 'Cn', 'Mittelring'], ['C', 'Cs', 'Mittelring'], ['C2', 'C2n', 'Mittelring'], ['C2', 'C2s', 'Mittelring'], ['D', 'Ds', 'Dornweg'],
    ],
  );
  const start = startOn(ds, 0, 20);

  it('nennt jede Straße voraus nur einmal und misst ab dem Standort', () => {
    const c = crossingsAhead(ds, start, 5).map((x) => [x.streets.map((i) => ds.streets[i].name).join('/'), Math.round(x.dist / 10) * 10]);
    expect(c).toEqual([['Birkenweg', 40], ['Mittelring', 120], ['Dornweg', 240]]);
    expect(Math.round(nextCrossing(ds, start)!.dist / 10) * 10).toBe(40);
  });

  it('stellt zu jeder Kreuzung genau eine Frage – die zweite betrifft die nächste andere Straße', () => {
    const items = lookaheadItems(ds, start, null);
    expect(items.map((i) => i.key)).toEqual(['naechste', 'abbiegen']);
    expect(items.map((i) => i.names)).toEqual([['Birkenweg'], ['Mittelring']]);
    expect(items[0].crossing.node).not.toBe(items[1].crossing.node);
  });

  it('entfernt Fragen mit gleichem Schlüssel oder gleicher Lösung', () => {
    const q = (key: string, a: string) => ({ key, kind: 'street', correct: [a] });
    expect(uniqueQuestions([q('naechste', 'A'), q('abbiegen', 'A'), q('danach', 'B'), q('danach', 'C')]).map((x) => x.key)).toEqual(['naechste', 'danach']);
  });

  it('echte Daten: nie dieselbe Lösung oder Kreuzung zweimal in einer Aufgabe', () => {
    const real = realDataset();
    const rng = seeded(11);
    let two = 0;
    for (let i = 0; i < 1500; i++) {
      const s = pickSimStart(real, { rng })!;
      const items = lookaheadItems(real, s, null);
      expect(items.length).toBeLessThanOrEqual(2);
      const names = items.flatMap((x) => x.names);
      expect(new Set(names).size).toBe(names.length);
      expect(names).not.toContain(s.street.name);
      expect(new Set(items.map((x) => x.crossing.node)).size).toBe(items.length);
      for (const it of items) {
        // jede Lösung liegt nachweislich an der Kreuzung an
        const at = new Set(real.adj[it.crossing.node].map((e) => real.edgeName(real.edges[e])));
        for (const n of it.names) expect(at.has(n)).toBe(true);
        // Fahrstrecke ist nie kürzer als die Luftlinie
        expect(it.crossing.dist).toBeGreaterThanOrEqual(haversine(s.point, real.nodes[it.crossing.node]) - 2);
      }
      if (items.length === 2) two++;
    }
    expect(two).toBeGreaterThan(600);
  });
});

describe('Startorte ohne Wiederholung', () => {
  it('wählt in kleinen Gebieten den am längsten zurückliegenden Ort statt eines beliebigen', () => {
    const ds = makeDataset({ A: [0, 0], B: [200, 0], C: [2000, 0], D: [2200, 0] }, [['A', 'B', 'Westweg'], ['B', 'C', 'Mitte'], ['C', 'D', 'Ostweg']]);
    const mid = (i: number) => startOn(ds, i, 100).point;
    const rng = seeded(4);
    // alle Straßen waren dran: „Westweg“ zuerst, „Ostweg“ zuletzt
    const avoid = [mid(0), ...[500, 900, 1300, 1700].map((d) => startOn(ds, 1, d - 200).point), mid(2)];
    for (let i = 0; i < 20; i++) expect(pickSimStart(ds, { rng, avoid })!.street.name).not.toBe('Ostweg');
  });
  it('meidet Orte mit Abzug (z. B. gerade abgefragte Kreuzung)', () => {
    const ds = makeDataset({ A: [0, 0], B: [200, 0], C: [2000, 0], D: [2200, 0] }, [['A', 'B', 'Westweg'], ['C', 'D', 'Ostweg']]);
    const rng = seeded(4);
    for (let i = 0; i < 20; i++) expect(pickSimStart(ds, { rng, penalty: (s) => (s.street.name === 'Ostweg' ? 1 : 0) })!.street.name).toBe('Westweg');
  });
  it('zählt frische Einträge mit, auch wenn sie noch nicht gespeichert sind – ohne Doppelte', () => {
    const e = (ts: number): SimHistoryEntry => ({ ts, point: [8.5, 52], street: 'X', scores: {} });
    expect(mergeHistory([e(1), e(2)], [e(2), e(3)]).map((x) => x.ts)).toEqual([1, 2, 3]);
  });
});
