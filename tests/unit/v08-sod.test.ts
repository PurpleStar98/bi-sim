import { describe, expect, it } from 'vitest';
import { realDataset } from './helpers';
import { candidatePool, formatWdDate, streetFacts, wordMeaning, type StreetInfoFile } from '../../src/learning/streetOfDay';
import fs from 'node:fs';

const ds = realDataset();
const pool = candidatePool(ds);

describe('Straße des Tages: Namensgeber, Biografie, Kennzeichnung', () => {
  const s = pool[5];
  const person = { l: 'Erika Beispiel', d: 'Testperson', h: 1 as const, b: 1880, x: 1950, bd: '1880-03-12', xd: '1950-11', bp: 'Bielefeld', xp: 'Detmold', o: ['Lehrerin', 'Politikerin'], w: 'Erika Beispiel', wx: 'Erika Beispiel war eine Testperson.' };
  it('belegte Zuordnung (OSM): Lebensdaten, Orte, Berufe, Links, Quellen', () => {
    const info: StreetInfoFile = { v: 1, entities: { Q7: person }, streets: { [s.id]: { q: 'Q7' } } };
    const f = streetFacts(ds, s, info);
    expect(f.namedAfter).toMatchObject({ label: 'Erika Beispiel', years: '1880–1950', certain: true, person: true, born: '12. März 1880 in Bielefeld', died: 'November 1950 in Detmold', occupations: ['Lehrerin', 'Politikerin'], summary: 'Erika Beispiel war eine Testperson.' });
    expect(f.namedAfter!.basis).toContain('OpenStreetMap');
    expect(f.namedAfter!.wikidata).toBe('https://www.wikidata.org/wiki/Q7');
    expect(f.namedAfter!.wikipedia).toBe('https://de.wikipedia.org/wiki/Erika_Beispiel');
    expect(f.sources).toEqual(['OpenStreetMap', 'Wikidata', 'Wikipedia']);
  });
  it('Wikidata-Straßeneintrag gilt als belegt; Namensabgleich nur als „vermutlich“', () => {
    const wd: StreetInfoFile = { v: 1, entities: { Q7: person }, streets: { [s.id]: { q: 'Q7', qs: 'wd' } } };
    expect(streetFacts(ds, s, wd).namedAfter).toMatchObject({ certain: true });
    expect(streetFacts(ds, s, wd).namedAfter!.basis).toContain('Wikidata-Eintrag der Straße');
    const guess: StreetInfoFile = { v: 1, entities: { Q7: person }, streets: { [s.id]: { q: 'Q7', qs: 'name', why: 'bielefeld' } } };
    const g = streetFacts(ds, s, guess).namedAfter!;
    expect(g.certain).toBe(false);
    expect(g.basis).toMatch(/^vermutlich/);
    expect(g.basis).toContain('Bielefeld-Bezug');
  });
  it('fehlende Angaben bleiben leer (nichts wird ergänzt)', () => {
    const info: StreetInfoFile = { v: 1, entities: { Q8: { l: 'Ort X' } }, streets: { [s.id]: { q: 'Q8' } } };
    const n = streetFacts(ds, s, info).namedAfter!;
    expect(n).toMatchObject({ label: 'Ort X', person: false, occupations: [] });
    expect(n.born).toBeUndefined();
    expect(n.died).toBeUndefined();
    expect(n.summary).toBeUndefined();
    expect(n.wikipedia).toBeUndefined();
    // alte Datei (v0.4–v0.7) ohne neue Felder funktioniert weiter
    const old: StreetInfoFile = { v: 1, entities: { Q1: { l: 'Max Mustermann', d: 'Testperson', h: 1, b: 1900 } }, streets: { [s.id]: { q: 'Q1' } } };
    expect(streetFacts(ds, s, old).namedAfter).toMatchObject({ years: '1900', born: '1900', certain: true });
  });
  it('Datumsformat mit Genauigkeit', () => {
    expect(formatWdDate('1880-03-12')).toBe('12. März 1880');
    expect(formatWdDate('1880-03')).toBe('März 1880');
    expect(formatWdDate('1880')).toBe('1880');
    expect(formatWdDate('-44')).toBe('44 v. Chr.');
    expect(formatWdDate(undefined)).toBeUndefined();
  });
});

describe('Straße des Tages: örtliche Fakten und Wortbedeutung', () => {
  it('Einbahnstraße, Sackgasse und Anschlüsse stammen aus den Geodaten', () => {
    const withCul = pool.find((s) => s.cul);
    if (withCul) expect(streetFacts(ds, withCul, null).local.join(' ')).toContain('Sackgasse');
    const main = ds.byStreetName.get('Herforder Straße')![0];
    expect(streetFacts(ds, main, null).local.join(' ')).toMatch(/Anschluss an \d+ andere Straßen/);
    for (const s of pool.slice(0, 200)) for (const l of streetFacts(ds, s, null).local) expect(l).toMatch(/^(Einbahnstraße auf ganzer Länge|teilweise Einbahnstraße|(überwiegend|abschnittsweise) getrennte Richtungsfahrbahnen|Sackgasse – mindestens ein Ende ohne Durchfahrt|mit Kreisverkehr|Anschluss an \d+ andere Straßen)$/);
  });
  it('getrennte Richtungsfahrbahnen sind keine Einbahnstraße; Länge zählt parallele Fahrbahnen einmal', () => {
    const owd = ds.byStreetName.get('Ostwestfalendamm')![0];
    const f = streetFacts(ds, owd, null);
    expect(f.local).toContain('überwiegend getrennte Richtungsfahrbahnen');
    expect(f.local.join(' ')).not.toContain('Einbahnstraße');
    const km = Number(f.length.replace(' km', '').replace(',', '.'));
    expect(km).toBeGreaterThan(owd.len / 1000 / 2 - 1.5);
    expect(km).toBeLessThan(owd.len / 1000 / 2 + 1.5);
  });
  it('Lebensdaten in der Beschreibung werden nicht wiederholt', () => {
    const s = pool[3];
    const info: StreetInfoFile = { v: 1, entities: { Q5: { l: 'W', d: 'deutscher Gewerkschafter (1898–1964)', h: 1, b: 1898, x: 1964 } }, streets: { [s.id]: { q: 'Q5' } } };
    expect(streetFacts(ds, s, info).namedAfter).toMatchObject({ desc: 'deutscher Gewerkschafter', years: '1898–1964' });
  });
  it('Flurnamen-Bestandteile nur bei eindeutigem Wortende', () => {
    expect(wordMeaning('Am Siek')?.part).toBe('Siek');
    expect(wordMeaning('Brokkamp')?.part).toBe('Kamp');
    expect(wordMeaning('Kampstraße')?.part).toBe('Kamp');
    expect(wordMeaning('Heidestraße')?.part).toBe('Heide');
    expect(wordMeaning('Am Steinbruch')).toBeNull();
    expect(wordMeaning('Heidelberger Straße')).toBeNull();
    expect(wordMeaning('Hans-Sachs-Straße')).toBeNull();
    expect(wordMeaning('Herforder Straße')).toBeNull();
    expect(wordMeaning('Klesch')).toBeNull();
    expect(wordMeaning('Markscheide')).toBeNull();
    expect(wordMeaning('Schäferdreesch')).toBeNull();
  });
  it('Person als Namensgeber: keine Wortbedeutung daneben', () => {
    const s = pool.find((x) => wordMeaning(x.name))!;
    expect(streetFacts(ds, s, null).wordMeaning).not.toBeNull();
    const info: StreetInfoFile = { v: 1, entities: { Q9: { l: 'P', h: 1 } }, streets: { [s.id]: { q: 'Q9' } } };
    expect(streetFacts(ds, s, info).wordMeaning).toBeNull();
  });
});

describe('Datei street-info.json', () => {
  const file = JSON.parse(fs.readFileSync('public/data/street-info.json', 'utf8')) as StreetInfoFile;
  it('nur bekannte Straßen und vorhandene Objekte; Herkunft gekennzeichnet', () => {
    const ids = new Set(ds.streets.map((s) => s.id));
    for (const [id, x] of Object.entries(file.streets)) {
      expect(ids.has(id)).toBe(true);
      if (x.q) expect(file.entities[x.q]).toBeTruthy();
      if (x.wd) expect(file.entities[x.wd]).toBeTruthy();
      if (x.qs) expect(['wd', 'name']).toContain(x.qs);
      if (x.qs === 'name') expect(['bielefeld', 'bekannt']).toContain(x.why);
    }
    for (const e of Object.values(file.entities)) {
      expect(typeof e.l).toBe('string');
      if (e.bd) expect(e.bd).toMatch(/^-?\d+(-\d\d(-\d\d)?)?$/);
      if (e.wx) expect(e.wx.length).toBeLessThanOrEqual(450);
    }
  });
});
