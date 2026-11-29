/** Himmelsrichtungen, Bildblickrichtungen und Fahrtrichtung – Grundlage für Aufgabe, Anzeige und Bewertung */
import { describe, expect, it } from 'vitest';
import { angleDelta, axisName, compassName8, normDeg, relativeSide, scoreCompass, sectorOf } from '../../src/geo/heading';
import { compassName, pointAlong } from '../../src/geo/geo';
import { evaluateHeading, MapillaryProvider, PanoramaxProvider } from '../../src/streetview/provider';
import { headingOnEdge } from '../../src/tasks/routeTasks';
import { realDataset, seeded } from './helpers';

const ds = realDataset();

describe('Winkel normieren', () => {
  it('bildet jeden Wert auf [0, 360) ab', () => {
    expect(normDeg(0)).toBe(0);
    expect(normDeg(360)).toBe(0);
    expect(normDeg(720)).toBe(0);
    expect(normDeg(-10)).toBe(350);
    expect(normDeg(-360)).toBe(0);
    expect(normDeg(359.999)).toBeCloseTo(359.999);
    expect(normDeg(-0)).toBe(0);
    expect(Number.isNaN(normDeg(NaN))).toBe(true);
    expect(Number.isNaN(normDeg(Infinity))).toBe(true);
  });
  it('kleinste Differenz über 0°/360° hinweg', () => {
    expect(angleDelta(359, 1)).toBe(2);
    expect(angleDelta(1, 359)).toBe(2);
    expect(angleDelta(90, 270)).toBe(180);
    expect(angleDelta(-90, 270)).toBe(0);
  });
});

describe('Himmelsrichtungen (8 Sektoren)', () => {
  it('Hauptrichtungen', () => {
    expect(compassName8(0)).toBe('Norden');
    expect(compassName8(360)).toBe('Norden');
    expect(compassName8(90)).toBe('Osten');
    expect(compassName8(180)).toBe('Süden');
    expect(compassName8(270)).toBe('Westen');
  });
  it('Übergang 359° → 0°', () => {
    expect(compassName8(359)).toBe('Norden');
    expect(compassName8(359.9)).toBe('Norden');
    expect(compassName8(0.1)).toBe('Norden');
    expect(compassName8(-1)).toBe('Norden');
  });
  it('knapp unter und über den Sektorgrenzen', () => {
    expect(compassName8(22.4)).toBe('Norden');
    expect(compassName8(22.5)).toBe('Nordosten');
    expect(compassName8(67.4)).toBe('Nordosten');
    expect(compassName8(67.5)).toBe('Osten');
    expect(compassName8(112.4)).toBe('Osten');
    expect(compassName8(112.5)).toBe('Südosten');
    expect(compassName8(337.4)).toBe('Nordwesten');
    expect(compassName8(337.5)).toBe('Norden');
  });
  it('geo.compassName nutzt dieselbe Einteilung', () => {
    for (let d = -720; d <= 720; d += 0.5) expect(compassName(d)).toBe(compassName8(d));
  });
  it('Sektor ist unabhängig von der Kartendrehung (nur die Blickrichtung zählt)', () => {
    // Eine Kartendrehung verändert nur die Darstellung: die Himmelsrichtung eines Objekts bleibt gleich
    for (const bearingMap of [0, 45, 90, 180, 270, 333]) {
      const shown = normDeg(93 - bearingMap); // Winkel auf dem Bildschirm
      expect(sectorOf(normDeg(shown + bearingMap))).toBe(sectorOf(93));
    }
  });
});

describe('Bewertung der Kompassantwort', () => {
  it('richtige Richtung 1, benachbarte 0,5, sonst 0', () => {
    expect(scoreCompass(2, 90).score).toBe(1);
    expect(scoreCompass(1, 90).score).toBe(0.5);
    expect(scoreCompass(3, 90).score).toBe(0.5);
    expect(scoreCompass(0, 90).score).toBe(0);
    expect(scoreCompass(6, 90).score).toBe(0);
  });
  it('funktioniert über 0°/360° hinweg', () => {
    expect(scoreCompass(0, 359).score).toBe(1);
    expect(scoreCompass(7, 359).score).toBe(0.5);
    expect(scoreCompass(1, 359).score).toBe(0.5);
    expect(scoreCompass(0, 0).score).toBe(1);
    expect(scoreCompass(0, 360).score).toBe(1);
  });
  it('Grenzfälle (≤ 7,5° an einer Sektorgrenze) zählen für beide Nachbarn', () => {
    const r = scoreCompass(1, 20); // 20° = Norden, aber 2,5° vor der Grenze zu Nordosten
    expect(r.truthSector).toBe(0);
    expect(r.alsoCorrect).toBe(1);
    expect(r.score).toBe(1);
    expect(scoreCompass(0, 20).score).toBe(1);
    expect(scoreCompass(7, 340).score).toBe(1); // 340° liegt 2,5° hinter der Grenze 337,5°
    expect(scoreCompass(0, 45).alsoCorrect).toBeNull(); // Sektormitte: kein Grenzfall
    expect(scoreCompass(0, 30).score).toBe(0.5); // 30° ist eindeutig Nordosten
  });
});

describe('Blickrichtung aus Bilddaten', () => {
  it('berechnete Blickrichtung ist verlässlich', () => {
    expect(evaluateHeading({ computed: 93.2, raw: 0 })).toMatchObject({ heading: 93.2, reliable: true, source: 'berechnet' });
    expect(evaluateHeading({ computed: -10 }).heading).toBe(350);
    expect(evaluateHeading({ computed: 370 }).heading).toBe(10);
  });
  it('nur Gerätekompass (oft 0 = kein Kompass) wird nicht als Blickrichtung verwendet', () => {
    expect(evaluateHeading({ raw: 0 })).toMatchObject({ heading: null, reliable: false, source: 'kompass' });
    expect(evaluateHeading({ raw: 87 })).toMatchObject({ heading: null, reliable: false });
  });
  it('keine oder ungültige Werte', () => {
    expect(evaluateHeading({})).toMatchObject({ heading: null, reliable: false, source: 'keine' });
    expect(evaluateHeading({ computed: NaN, raw: 'x' })).toMatchObject({ heading: null, reliable: false });
    expect(evaluateHeading({ computed: null })).toMatchObject({ heading: null, reliable: false });
  });
  it('Panoramen haben keine eindeutige Blickrichtung', () => {
    expect(evaluateHeading({ computed: 90, isPano: true }).reliable).toBe(false);
    expect(evaluateHeading({ computed: 90, cameraType: 'spherical' }).reliable).toBe(false);
    expect(evaluateHeading({ computed: 90, cameraType: 'equirectangular' }).heading).toBeNull();
  });
  it('Mapillary: unbrauchbare Bilder werden übergangen, das brauchbare gewählt', async () => {
    const p: [number, number] = [8.5325, 52.0217];
    const data = [
      { id: '1', thumb_1024_url: 'u1', compass_angle: 0, geometry: { coordinates: p } }, // nur Rohkompass 0
      { id: '2', thumb_1024_url: 'u2', computed_compass_angle: 90, is_pano: true, geometry: { coordinates: p } }, // Panorama
      { id: '3', thumb_1024_url: 'u3', computed_compass_angle: -88, compass_angle: 0, computed_geometry: { coordinates: [p[0] + 0.0003, p[1]] } },
      { id: '4', computed_compass_angle: 10, geometry: { coordinates: p } }, // ohne Bild
    ];
    const fetchFn = (async () => new Response(JSON.stringify({ data }), { status: 200 })) as unknown as typeof fetch;
    const mp = new MapillaryProvider('MLY|test', fetchFn);
    const all = await mp.search(p, 100);
    expect(all.map((i) => i.id)).toEqual(['1', '2', '3']);
    const best = await mp.findNear(p, 100);
    expect(best?.id).toBe('3');
    expect(best?.heading).toBe(272);
    expect(best?.headingSource).toBe('berechnet');
  });
  it('Panoramax: 360°-Bilder werden übergangen', async () => {
    const features = [
      { id: 'a', geometry: { coordinates: [8.53, 52.02] }, properties: { 'view:azimuth': 45, 'pers:interior_orientation': { field_of_view: 360 } }, assets: { sd: { href: 'x' } } },
      { id: 'b', geometry: { coordinates: [8.5301, 52.02] }, properties: { 'view:azimuth': 120 }, assets: { sd: { href: 'y' } } },
    ];
    const fetchFn = (async () => new Response(JSON.stringify({ features }), { status: 200 })) as unknown as typeof fetch;
    const pp = new PanoramaxProvider(fetchFn);
    const best = await pp.findNear([8.53, 52.02], 100);
    expect(best?.id).toBe('b');
    expect(best?.heading).toBe(120);
  });
});

describe('Startpunkt aus Straßenfoto', () => {
  const edge = ds.edges.find((e) => e.street >= 0 && (e.flags & 1) && (e.flags & 16) && !(e.flags & 6) && e.cls !== 'service' && e.len > 150 && ds.streets[e.street].rank <= 3)!;
  const p = pointAlong(edge.coords, edge.len / 2);
  const road = headingOnEdge(edge, edge.len / 2, true);
  const img = (heading: number | null, reliable = true) => ({ id: 't', url: '', point: p, heading, headingReliable: reliable, attribution: '', link: '' });

  it('Referenz ist die Blickrichtung des Fotos, nicht die Straßenrichtung', async () => {
    const { startFromImage } = await import('../../src/modules/SimulationRunner');
    const cam = normDeg(road + 25); // Kamera leicht schräg zur Straße
    const st = startFromImage(ds, img(cam), null)!;
    expect(st).not.toBeNull();
    expect(st.heading).toBeCloseTo(cam, 5);
    expect(st.headingSource).toBe('bild');
    expect(st.forward).toBe(true);
    expect(st.imageDeviation).toBe(25);
  });
  it('Blick in Gegenrichtung ergibt die Gegenrichtung als Fahrtrichtung', async () => {
    const { startFromImage } = await import('../../src/modules/SimulationRunner');
    const st = startFromImage(ds, img(normDeg(road + 180)), null)!;
    expect(st.forward).toBe(false);
    expect(compassName8(st.heading)).toBe(compassName8(road + 180));
  });
  it('Blick quer zur Straße oder ohne verlässliche Richtung wird nicht verwendet', async () => {
    const { startFromImage } = await import('../../src/modules/SimulationRunner');
    expect(startFromImage(ds, img(normDeg(road + 90)), null)).toBeNull();
    expect(startFromImage(ds, img(normDeg(road + 50)), null)).toBeNull();
    expect(startFromImage(ds, img(null, false), null)).toBeNull();
    expect(startFromImage(ds, img(road, false), null)).toBeNull();
  });
});

describe('Streckenverfolgung: Himmelsrichtung nach dem Abbiegen', () => {
  it('entspricht der Fahrtrichtung direkt nach dem Manöver', async () => {
    const { generateTrack, headingAtStart } = await import('../../src/tasks/track');
    const rng = seeded(7);
    let checked = 0;
    for (let i = 0; i < 5; i++) {
      const t = generateTrack(ds, { maneuvers: 5, rng })!;
      // Schritt direkt nach jedem Manöver suchen und die Richtung dort vergleichen
      for (const m of t.maneuvers) {
        const k = t.steps.findIndex((s) => (s.forward ? ds.edges[s.edge].from : ds.edges[s.edge].to) === m.node);
        if (k < 0) continue;
        expect(angleDelta(m.headingAfter, headingAtStart(ds, t.steps[k]))).toBeLessThan(0.001);
        checked++;
      }
      // Startrichtung gilt am Startknoten
      expect(angleDelta(t.start.heading, headingAtStart(ds, { edge: t.start.edge.id, forward: t.start.forward }))).toBeLessThan(0.001);
    }
    expect(checked).toBeGreaterThan(10);
  });
});

describe('Relative Lage und Straßenachse', () => {
  it('relativeSide hängt nur von Blickrichtung und Kurs ab', () => {
    expect(relativeSide(0, 0)).toBe('vor dir');
    expect(relativeSide(0, 90)).toBe('rechts von dir');
    expect(relativeSide(90, 0)).toBe('links von dir');
    expect(relativeSide(350, 170)).toBe('hinter dir');
    expect(relativeSide(10, 55)).toBe('rechts vor dir');
  });
  it('axisName', () => {
    expect(axisName(0)).toBe('Nord–Süd');
    expect(axisName(180)).toBe('Nord–Süd');
    expect(axisName(90)).toBe('Ost–West');
    expect(axisName(270)).toBe('Ost–West');
    expect(axisName(45)).toBe('Nordost–Südwest');
    expect(axisName(135)).toBe('Südost–Nordwest');
  });
});
