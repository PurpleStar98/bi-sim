import { describe, expect, it } from 'vitest';
import { realDataset } from './helpers';
import { applyTips, containingCircle, MAX_TIP_PENALTY, nameHint, nameHintLevels, nameParts, safeTips, seededRng, tipCost, tipDetail, tipsCompass, tipsEliminate, tipsFindStreet, tipsNameIntersection, tipsNameStreet, tipsPosition, type Tip } from '../../src/learning/tips';
import { compareNames, comparisonText, resolveStreetName, streetGap } from '../../src/learning/streetMatch';
import { candidatePool, localDay, pickStreetOfDay, streetFacts, type StreetInfoFile } from '../../src/learning/streetOfDay';
import { autoStartStreet, startNodeOf, startStreetOf, streetsAtStart } from '../../src/data/startPoints';
import { haversine } from '../../src/geo/geo';
import { scoreCompass } from '../../src/geo/heading';
import { normalizeName } from '../../src/learning/names';
import { buildKnowledge, streetEstimate } from '../../src/stats/knowledge';
import type { Attempt } from '../../src/storage/db';
import { formatDistance } from '../../src/geo/geo';

const ds = realDataset();
const st = (n: string) => ds.byStreetName.get(n)![0];
const DAY = 86400000;

describe('Namensfragmente', () => {
  it('Aufbau, Anfangsbuchstaben, weitere Buchstaben – Straßentyp und Bindestriche bleiben sichtbar', () => {
    expect(nameHint('Friedrich-Ebert-Straße', 1)).toBe('•••••••••-•••••-Straße');
    expect(nameHint('Friedrich-Ebert-Straße', 2)).toBe('F••••••••-E••••-Straße');
    expect(nameHint('Friedrich-Ebert-Straße', 3)).toBe('Fri••••••-Eb•••-Straße');
    expect(nameHint('Detmolder Straße', 1)).toBe('••••••••• Straße');
    expect(nameHint('Bahnhofstraße', 2)).toBe('B••••••straße');
    expect(nameHint('Am Bach', 1)).toBe('Am ••••');
  });
  it('kurze Namen bekommen wenig Hilfe und werden nie verraten', () => {
    expect(nameHintLevels('Am Bach')).toBe(2);
    expect(nameHintLevels('Im Ort')).toBe(1);
    expect(nameHintLevels('Kesselbrink')).toBe(2); // „Kessel“ (6 Buchstaben) + Typ „brink“
    for (const n of ['Am Bach', 'Im Ort', 'Jahnplatz', 'Niederwall']) {
      const top = nameHint(n, nameHintLevels(n));
      // immer mindestens die Hälfte der zu erratenden Buchstaben verdeckt
      const hidden = [...top].filter((c) => c === '•').length;
      const letters = nameParts(n).filter((p) => p.distinct).reduce((a, p) => a + p.text.length, 0);
      expect(hidden / letters).toBeGreaterThanOrEqual(0.5);
    }
  });
  it('Sonderfälle: Abkürzungen, mehrere Wörter, Bindestriche', () => {
    expect(nameHint('St.-Anna-Weg', 1)).toBe('St.-••••-Weg');
    expect(nameHint('Alter Markt', 2)).toBe('Alter M••••');
    expect(nameHint('Graf-von-Stauffenberg-Straße', 2)).toBe('G•••-von-S•••••••••••-Straße');
  });
  it('Namenstipps aus den Daten für alle Straßen gültig (kein Tipptext enthält den Namen)', () => {
    let n = 0;
    for (const s of ds.streets.filter((_, i) => i % 23 === 0)) {
      const tips = tipsNameStreet(ds, s, { at: s.c });
      for (const t of tips) expect(normalizeName(t.text).includes(normalizeName(s.name)) && normalizeName(s.name).length >= 3).toBe(false);
      n++;
    }
    expect(n).toBeGreaterThan(50);
  });
});

describe('Tippstrategie', () => {
  const s = st('Herforder Straße');
  it('Straße finden: Bezirk → Zusammenhang → großer Kreis → kleiner Kreis; Kreise enthalten die Straße', () => {
    const tips = tipsFindStreet(ds, s);
    expect(tips.map((t) => t.kind)).toEqual(['kontext', 'netz', 'bereich', 'bereich']);
    for (const t of tips.filter((x) => x.circle)) expect(ds.distanceToStreet(t.circle!.center, s).dist).toBeLessThanOrEqual(t.circle!.radius);
    // deterministisch (gleicher Tipp beim erneuten Anzeigen)
    expect(tipsFindStreet(ds, s)[2].circle).toEqual(tips[2].circle);
  });
  it('Kreismitte liegt nie auf dem Ziel, das Ziel aber immer im Kreis', () => {
    const rng = seededRng('x');
    for (let i = 0; i < 200; i++) {
      const c = containingCircle(s.c, 500, rng);
      const d = haversine(c.center, s.c);
      expect(d).toBeGreaterThan(100);
      expect(d).toBeLessThan(500);
    }
  });
  it('Kreuzung benennen: keine Namen im Klartext', () => {
    const it0 = ds.intersections.find((x) => x.s.length === 3)!;
    const names = it0.s.map((i) => ds.streets[i].name);
    const tips = tipsNameIntersection(ds, names, ds.nodes[it0.n]);
    for (const t of tips) for (const n of names) expect(normalizeName(t.text).includes(normalizeName(n))).toBe(false);
    expect(tips.some((t) => t.kind === 'name')).toBe(true);
  });
  it('Auswahl eingrenzen entfernt nur falsche Optionen und lässt mindestens zwei übrig', () => {
    const opts = [{ correct: false }, { correct: true }, { correct: false }, { correct: false }];
    const tips = tipsEliminate(opts, 'k');
    const removed = new Set(tips.flatMap((t) => t.removeOptions ?? []));
    expect(removed.has(1)).toBe(false);
    expect(opts.length - removed.size).toBeGreaterThanOrEqual(2);
  });
  it('Kompass: die richtige (bei Grenzfällen beide richtigen) Richtung bleibt immer wählbar', () => {
    for (let h = 0; h < 360; h += 7) {
      const tips = tipsCompass([8.6, 52.05], h, `k${h}`);
      const removed = new Set(tips.flatMap((t) => t.removeOptions ?? []));
      const r = scoreCompass(0, h);
      expect(removed.has(r.truthSector)).toBe(false);
      if (r.alsoCorrect !== null) expect(removed.has(r.alsoCorrect)).toBe(false);
      expect(8 - removed.size).toBe(2);
    }
  });
  it('Position: Bezirk und Kreise passen zum Standort', () => {
    const p = s.c;
    const tips = tipsPosition(ds, p, 'x', { street: s });
    const bez = tips.find((t) => t.id === 'kontext-bezirk');
    expect(bez?.text).toContain(ds.districtOf(p)!);
    for (const t of tips.filter((x) => x.circle)) expect(haversine(t.circle!.center, p)).toBeLessThanOrEqual(t.circle!.radius);
  });
  it('safeTips entfernt Tipps, die einen gesuchten Namen enthalten', () => {
    const t: Tip[] = [{ id: 'a', kind: 'netz', title: '', text: 'Sie trifft auf die Herforder Str.', cost: 0.1 }, { id: 'b', kind: 'kontext', title: '', text: 'Bezirk Mitte', cost: 0.1 }];
    expect(safeTips(t, ['Herforder Straße']).map((x) => x.id)).toEqual(['b']);
  });
});

describe('Tippgewichtung', () => {
  const t = (cost: number): Tip => ({ id: String(cost), kind: 'kontext', title: '', text: '', cost });
  it('Abzug je Tipp, höchstens 50 %', () => {
    expect(applyTips(1, [])).toBe(1);
    expect(applyTips(1, [t(0.1)])).toBeCloseTo(0.9);
    expect(applyTips(1, [t(0.1), t(0.15), t(0.2)])).toBeCloseTo(0.55);
    expect(tipCost([t(0.3), t(0.3), t(0.3)])).toBe(MAX_TIP_PENALTY);
    expect(applyTips(0, [t(0.1)])).toBe(0);
  });
  it('Statistik-Felder nur bei Tippnutzung', () => {
    expect(tipDetail(1, [])).toEqual({});
    expect(tipDetail(0.8, [t(0.1)])).toEqual({ tips: ['0.1'], tipCost: 0.1, rawScore: 0.8 });
  });
  it('mit Tipp gelöst zählt nicht als „gefestigt“', () => {
    const s = st('Herforder Straße');
    const now = Date.UTC(2026, 10, 29, 12);
    const att = (days: number, tip: boolean): Attempt => ({ ts: now - days * DAY, kind: 'street', itemId: `street:${s.id}`, module: 'quiz', score: tip ? 0.9 : 1, ms: 4000, detail: tip ? { tipCost: 0.1, tips: ['x'], rawScore: 1 } : {} });
    const self = buildKnowledge(ds, [att(9, false), att(5, false), att(2, false), att(1, false)], [], now);
    expect(streetEstimate(self.streets.get(s.idx), 'erkennung', now).level).toBe('gruen');
    const tipped = buildKnowledge(ds, [att(9, false), att(5, false), att(2, false), att(1, true)], [], now);
    const e = streetEstimate(tipped.streets.get(s.idx), 'erkennung', now);
    expect(e.level).toBe('gelb');
    expect(e.notes).toContain('zuletzt nur mit Tipp gelöst');
  });
});

describe('Freitext: eingegebene Straße zuordnen und vergleichen', () => {
  it('eindeutig, mit Tippfehler, mehrdeutig, unbekannt', () => {
    expect(resolveStreetName(ds, 'Herforder Str')).toMatchObject({ status: 'unique', name: 'Herforder Straße' });
    expect(resolveStreetName(ds, 'herforderstrasse')).toMatchObject({ status: 'unique', name: 'Herforder Straße' });
    expect(resolveStreetName(ds, 'Herfroder Straße')).toMatchObject({ status: 'unique', name: 'Herforder Straße' });
    expect(resolveStreetName(ds, 'Xyzweg-Unbekannt')).toEqual({ status: 'none' });
    expect(resolveStreetName(ds, 'ab').status).toBe('none');
  });
  it('kürzester Abstand an der echten Geometrie; Straßen mit Kreuzung haben Abstand 0', () => {
    const a = st('Herforder Straße');
    const it0 = ds.intersectionsByStreet.get(a.idx)![0];
    const b = ds.streets[it0.s.find((x) => x !== a.idx)!];
    expect(streetGap(ds, a, b)).toMatchObject({ dist: 0, meet: true });
    const far = st('Sennestadtring');
    const g = streetGap(ds, a, far);
    expect(g.dist).toBeGreaterThan(5000);
    // kürzester Abstand ist nie größer als der Abstand der Mittelpunkte
    expect(g.dist).toBeLessThanOrEqual(haversine(a.c, far.c));
  });
  it('gleichnamige Straßen: die nächstgelegene wird gezeigt, die anderen genannt', () => {
    const dupName = [...ds.byStreetName.entries()].find(([, l]) => l.length >= 2)![0];
    const correct = st('Herforder Straße');
    const c = compareNames(ds, dupName, correct);
    expect(c.shown).toBeDefined();
    expect(c.others!.length).toBeGreaterThanOrEqual(1);
    const shownGap = c.gap!.dist;
    for (const o of c.others!) expect(streetGap(ds, correct, o).dist).toBeGreaterThanOrEqual(shownGap);
    expect(comparisonText(ds, c, formatDistance)).toContain('nächstgelegene');
  });
  it('nicht eindeutig zuordenbare Eingaben werden transparent benannt', () => {
    const c = compareNames(ds, 'Blabla', st('Herforder Straße'));
    expect(c.shown).toBeUndefined();
    expect(comparisonText(ds, c, formatDistance)).toContain('keiner Bielefelder Straße eindeutig zugeordnet');
  });
});

describe('Straße des Tages', () => {
  const info: StreetInfoFile = { v: 1, entities: { Q1: { l: 'Max Mustermann', d: 'Testperson', h: 1, b: 1900, x: 1980 } }, streets: {} };
  const pool = candidatePool(ds);
  it('gleiche Straße für denselben Tag, andere an anderen Tagen', () => {
    const a = pickStreetOfDay(ds, info, '2026-11-29', [])!;
    expect(pickStreetOfDay(ds, info, '2026-11-29', [])!.id).toBe(a.id);
    const days = Array.from({ length: 30 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
    expect(new Set(days.map((d) => pickStreetOfDay(ds, info, d, [])!.id)).size).toBeGreaterThan(20);
  });
  it('gespeicherte Wahl bleibt bestehen; gezeigte Straßen werden nicht wiederholt', () => {
    const hist: { day: string; id: string }[] = [];
    for (let i = 0; i < 200; i++) {
      const day = localDay(new Date(Date.UTC(2027, 0, 1) + i * DAY));
      const s = pickStreetOfDay(ds, info, day, hist)!;
      hist.push({ day, id: s.id });
    }
    expect(new Set(hist.map((h) => h.id)).size).toBe(200);
    expect(pickStreetOfDay(ds, info, hist[5].day, hist)!.id).toBe(hist[5].id);
    expect(pool.length).toBeGreaterThan(400);
  });
  it('bevorzugt Straßen mit belegter Namensherkunft und erfindet nichts', () => {
    const s = pool[10];
    const withInfo: StreetInfoFile = { ...info, streets: { [s.id]: { q: 'Q1' } } };
    const f = streetFacts(ds, s, withInfo);
    expect(f.namedAfter).toMatchObject({ label: 'Max Mustermann', desc: 'Testperson', years: '1900–1980', certain: true, person: true });
    const g = streetFacts(ds, pool[11], withInfo);
    expect(g.namedAfter).toBeNull();
    expect(g.etymologyText).toBeNull();
    expect(g.length).toMatch(/m|km/);
    expect(g.district).toContain('Stadtbezirk');
    // ohne Informationsdatei: nur geografische Fakten
    expect(streetFacts(ds, s, null).namedAfter).toBeNull();
  });
});

describe('Startstraße am eigenen Startpunkt', () => {
  const s = st('Herforder Straße');
  const edge = ds.edges[s.e[Math.floor(s.e.length / 2)]];
  const p = edge.coords[Math.floor(edge.coords.length / 2)];
  it('automatisch die Straße am Startpunkt, erreichbar vom Startknoten', () => {
    const sp = { id: 'a', name: 'A', point: p, created: 0 };
    expect(autoStartStreet(ds, sp)).toBe('Herforder Straße');
    expect(startStreetOf(ds, sp)).toBe('Herforder Straße');
    expect(streetsAtStart(ds, sp)).toContain('Herforder Straße');
    expect(startNodeOf(ds, sp)).not.toBeNull();
  });
  it('manuell gewählt oder abgeschaltet', () => {
    expect(startStreetOf(ds, { id: 'a', name: 'A', point: p, created: 0, street: 'Kreuzstraße' })).toBe('Kreuzstraße');
    expect(startStreetOf(ds, { id: 'a', name: 'A', point: p, created: 0, street: null })).toBeNull();
  });
});
