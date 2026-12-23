/** Orientierungshilfen: Hinweise stimmen mit dem Straßennetz überein (künstliches Netz und echte Daten) */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FLAG_CAR, FLAG_MAIN, type Street } from '../../src/data/dataset';
import { landmarkLabel, type Landmark } from '../../src/data/landmarks';
import { trainableStreets } from '../../src/data/scope';
import { bearing, haversine, LocalProjection, pointAlong, type LngLat } from '../../src/geo/geo';
import { angleDelta } from '../../src/geo/heading';
import { betweenMainRoads, neighborsOf, onBothSides, placeText, streetClues, streetEnds, streetKind, streetNet } from '../../src/learning/streetClues';
import { realDataset } from './helpers';
import { makeDataset, toLL } from './net';

const CAR = FLAG_CAR | FLAG_MAIN;

describe('Orientierungshilfen im künstlichen Netz', () => {
  // Nordring (oben) und Südring (unten) sind Hauptstraßen, dazwischen die Mittelstraße (West–Ost).
  // Querweg kreuzt sie, Stichweg mündet von Süden ein, Sackgasse zweigt nach Norden ab.
  const ds = makeDataset(
    {
      NW: [-600, 400], N0: [0, 400], NO: [600, 400], SW: [-600, -400], S0: [0, -400], SO: [600, -400],
      W: [-300, 0], M: [0, 0], T: [150, 0], O: [300, 0], X: [150, -150], K: [220, 0], KN: [220, 120], Wn: [-300, 200], Ws: [-300, -200], On: [300, 200], Os: [300, -200],
    },
    [
      ['NW', 'N0', 'Nordring', 'secondary', CAR], ['N0', 'NO', 'Nordring', 'secondary', CAR], ['SW', 'S0', 'Südring', 'secondary', CAR], ['S0', 'SO', 'Südring', 'secondary', CAR],
      ['W', 'M', 'Mittelstraße'], ['M', 'T', 'Mittelstraße'], ['T', 'K', 'Mittelstraße'], ['K', 'O', 'Mittelstraße'],
      ['N0', 'M', 'Querweg'], ['M', 'S0', 'Querweg'], ['T', 'X', 'Stichweg'], ['K', 'KN', 'Kurze Gasse'],
      ['Wn', 'W', 'Westallee'], ['W', 'Ws', 'Westallee'], ['On', 'O', 'Ostallee'], ['O', 'Os', 'Ostallee'],
    ],
  );
  const st = (n: string) => ds.byStreetName.get(n)![0];
  const names = (l: Street[]) => l.map((s) => s.name).sort();

  it('unterscheidet kreuzende, einmündende Straßen und Enden', () => {
    const net = streetNet(ds, st('Mittelstraße'));
    expect(names(net.crossing)).toEqual(['Querweg']);
    expect(names(net.joining)).toEqual(['Kurze Gasse', 'Stichweg']);
    expect(net.ends).toHaveLength(2);
    expect(names(net.ends.flatMap((e) => e.streets))).toEqual(['Ostallee', 'Westallee']);
    expect(streetEnds(ds, st('Mittelstraße'))!.text).toMatch(/^Sie verbindet die (West|Ost)allee mit der (West|Ost)allee\.$/);
  });

  it('erkennt Sackgasse und Durchgangsstraße', () => {
    expect(streetKind(ds, st('Stichweg'))).toMatch(/Sackgasse/);
    expect(streetEnds(ds, st('Stichweg'))!.text).toBe('Sie beginnt an der Mittelstraße und endet als Sackgasse.');
    expect(streetKind(ds, st('Mittelstraße'))).toMatch(/Durchgangsstraße/);
    expect(streetKind(ds, st('Mittelstraße'))).not.toMatch(/Sackgasse/);
    expect(streetKind(ds, st('Nordring'))).toMatch(/wichtige Verbindungsstraße/);
  });

  it('nennt die Hauptstraßen auf beiden Seiten – nicht aber zwei auf derselben Seite', () => {
    expect(betweenMainRoads(ds, st('Mittelstraße'))!.map((s) => s.name).sort()).toEqual(['Nordring', 'Südring']);
    // der Querweg berührt beide: „zwischen“ wäre falsch
    expect(betweenMainRoads(ds, st('Querweg'))).toBeNull();
    const one = makeDataset({ A: [0, 300], B: [500, 300], C: [0, 500], D: [500, 500], E: [100, 0], F: [400, 0] }, [['A', 'B', 'Erster Ring', 'secondary', CAR], ['C', 'D', 'Zweiter Ring', 'secondary', CAR], ['E', 'F', 'Gasse']]);
    expect(betweenMainRoads(one, one.byStreetName.get('Gasse')![0])).toBeNull();
  });

  it('versetzte Knoten getrennter Fahrbahnen gelten als eine Kreuzung', () => {
    const dual = makeDataset(
      { A1: [-200, 10], A2: [0, 10], A3: [200, 10], B1: [-200, -10], B2: [0, -10], B3: [200, -10], N: [0, 200], S: [0, -200] },
      [['A1', 'A2', 'Breite Straße', 'primary', CAR], ['A2', 'A3', 'Breite Straße', 'primary', CAR], ['B1', 'B2', 'Breite Straße', 'primary', CAR], ['B2', 'B3', 'Breite Straße', 'primary', CAR], ['N', 'A2', 'Quergasse'], ['A2', 'B2', 'Quergasse'], ['B2', 'S', 'Quergasse']],
    );
    const net = streetNet(dual, dual.byStreetName.get('Breite Straße')![0]);
    expect(names(net.crossing)).toEqual(['Quergasse']);
    expect(net.joining).toHaveLength(0);
  });

  it('beide Seiten einer Linie', () => {
    expect(onBothSides([0, 180], [90, 270])).toBe(true);
    expect(onBothSides([0, 180], [45, 135])).toBe(false);
    expect(onBothSides([0], [90, 270])).toBe(false);
    expect(onBothSides([350, 170], [5, 185])).toBe(false); // praktisch dieselbe Linie
  });

  it('Reihenfolge vom Groben zum Genauen, bekannte Straßen zuerst, Startort in Worten', () => {
    const s = st('Mittelstraße');
    const ids = streetClues(ds, s).map((c) => c.id);
    expect(ids.indexOf('lage-art')).toBeLessThan(ids.indexOf('lage-zwischen'));
    expect(ids.indexOf('lage-zwischen')).toBeLessThan(ids.indexOf('lage-enden'));
    const known = new Set([st('Kurze Gasse').idx]);
    expect(streetClues(ds, s, { known }).find((c) => c.id === 'lage-muendet')!.text).toMatch(/^In sie münden die (Straße „)?Kurze Gasse/);
    expect(placeText(ds, ds.node('M'), 'Mittelstraße')).toBe('auf der Mittelstraße, Ecke Querweg');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('Richtung zu Orientierungspunkt und eigener Position', () => {
    const s = st('Mittelstraße');
    const lm: Landmark[] = [{ n: 'Testkirche', k: 'kirche', p: toLL([0, 300]) }];
    expect(streetClues(ds, s, { landmarks: lm }).find((c) => c.id === 'lage-punkt')!.text).toBe('Orientierungspunkt: Testkirche. Die Straße liegt ca. 300 m südlich davon.');
    expect(streetClues(ds, s, { from: toLL([0, -500]) }).find((c) => c.id === 'lage-von-hier')!.text).toMatch(/ca\. 500 m Luftlinie in Richtung Norden/);
    expect(landmarkLabel({ n: 'Kunstplatz', k: 'museum', p: [0, 0] })).toBe('Kunstplatz (Museum)');
    expect(landmarkLabel({ n: 'Musterstadt Ost', k: 'bahnhof', p: [0, 0] })).toBe('Bahnhof Musterstadt Ost');
  });
});

describe('Orientierungshilfen gegen die echten Kartendaten', () => {
  const ds = realDataset();
  const landmarks: Landmark[] = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../public/data/landmarks.json'), 'utf8')).items;
  const all = trainableStreets(ds, null);
  const sample = all.filter((_, i) => i % 5 === 0);
  /** Straßennamen, die im Netz direkt an einer Kante der Straße hängen */
  const touching = (s: Street) => new Set(s.e.flatMap((i) => [ds.edges[i].from, ds.edges[i].to]).flatMap((n) => ds.adj[n]).map((e) => ds.edgeName(ds.edges[e])));

  it('jede Straße bekommt mehrere verständliche Hinweise ohne Platzhalter', () => {
    for (const s of all) {
      const c = streetClues(ds, s, { landmarks });
      expect(c.length, s.name).toBeGreaterThanOrEqual(3);
      for (const x of c) {
        expect(x.text).not.toMatch(/undefined|NaN|null|\bin dem\b|\ban dem\b|\s\./);
        expect(x.text).toMatch(/\.$/);
      }
    }
  });

  it('kreuzende, einmündende und angrenzende Straßen hängen wirklich an der Straße', () => {
    for (const s of sample) {
      const net = streetNet(ds, s);
      const t = touching(s);
      for (const o of [...net.crossing, ...net.joining, ...net.ends.flatMap((e) => e.streets)]) expect(t.has(o.name), `${s.name} – ${o.name}`).toBe(true);
      const cr = new Set(net.crossing.map((x) => x.name));
      expect(net.joining.some((x) => cr.has(x.name))).toBe(false);
    }
  });

  it('kreuzende Straßen liegen auf beiden Seiten (unabhängig geprüft über die Geometrie)', () => {
    let n = 0;
    let ok = 0;
    for (const s of all) {
      for (const j of streetNet(ds, s).junctions) {
        if (j.own.length !== 2) continue;
        for (const o of j.others) {
          if (!onBothSides(j.own, o.dirs)) continue;
          n++;
          // Seite der Punkte der anderen Straße (20–90 m entfernt) zur Verbindungslinie der eigenen Äste
          const pr = new LocalProjection(j.p[1], j.p[0]);
          const dir = (d: number): [number, number] => [Math.sin((d * Math.PI) / 180), Math.cos((d * Math.PI) / 180)];
          const [a, b] = j.own.map(dir);
          const sides = new Set<number>();
          // ganzer Verlauf der anderen Straße im Umkreis (die erste Kante ist oft nur wenige Meter lang)
          for (const e of ds.byStreetName.get(o.name)!.flatMap((x) => x.e)) {
            const ed = ds.edges[e];
            if (haversine(ed.coords[0], j.p) > ed.len + 90) continue;
            for (let m = 0; m <= ed.len; m += 10) {
              const p = pr.toXY(pointAlong(ed.coords, m));
              const r = Math.hypot(...p);
              if (r < 20 || r > 90) continue;
              const u: [number, number] = [p[0] / r, p[1] / r];
              const cross = (v: [number, number], w: [number, number]) => v[0] * w[1] - v[1] * w[0];
              // links/rechts des Streckenzugs a–Mitte–b
              const inside = cross(a, b) >= 0 ? cross(a, u) >= 0 && cross(u, b) >= 0 : !(cross(b, u) >= 0 && cross(u, a) >= 0);
              sides.add(inside ? 1 : 0);
            }
          }
          if (sides.size === 2) ok++;
        }
      }
    }
    expect(n).toBeGreaterThan(300);
    expect(ok / n).toBeGreaterThan(0.97);
  });

  it('„zwischen A und B“: auf der ganzen Länge liegen beide auf verschiedenen Seiten und berühren sie nicht', () => {
    let n = 0;
    for (const s of sample) {
      const b = betweenMainRoads(ds, s);
      if (!b) continue;
      n++;
      const t = touching(s);
      expect(t.has(b[0].name) || t.has(b[1].name), s.name).toBe(false);
      const p = ds.distanceToStreet(s.c, s).point;
      const [x, y] = b.map((m) => ds.distanceToStreet(p, m));
      expect(Math.abs(angleDelta(bearing(p, x.point), bearing(p, y.point))), s.name).toBeGreaterThanOrEqual(110);
      expect(Math.max(b[0].rank, b[1].rank)).toBeLessThanOrEqual(3);
    }
    expect(n).toBeGreaterThan(200);
  });

  it('Nachbarstraßen sind höchstens 150 m entfernt, Kreuzungsbezug stimmt in Entfernung und Richtung', () => {
    const adj = ['nördlich', 'nordöstlich', 'östlich', 'südöstlich', 'südlich', 'südwestlich', 'westlich', 'nordwestlich'];
    for (const s of sample) {
      for (const nb of neighborsOf(ds, s)) {
        const min = Math.min(...nb.street.e.flatMap((i) => ds.edges[i].coords).map((p) => ds.distanceToStreet(p as LngLat, s).dist), ...s.e.flatMap((i) => ds.edges[i].coords).map((p) => ds.distanceToStreet(p as LngLat, nb.street).dist));
        expect(min, `${s.name} – ${nb.street.name}`).toBeLessThanOrEqual(151);
      }
      const c = streetClues(ds, s).find((x) => x.id === 'lage-kreuzung');
      if (!c) continue;
      const m = c.text.match(/liegt ca\. ([\d,]+) (m|km) (\S+) der Kreuzung/)!;
      const dist = Number(m[1].replace(',', '.')) * (m[2] === 'km' ? 1000 : 1);
      const p = ds.distanceToStreet(s.c, s).point;
      const fits = ds.intersections.some((it) => c.refs.every((r) => it.s.includes(r)) && Math.abs(haversine(ds.nodes[it.n], p) - dist) <= 51 && Math.abs(angleDelta(bearing(ds.nodes[it.n], p), adj.indexOf(m[3]) * 45)) <= 22.6);
      expect(fits, `${s.name}: ${c.text}`).toBe(true);
    }
  });
});
