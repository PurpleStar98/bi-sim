import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { allAttempts, allAttemptsRaw, allItems, clearAll, exportAll, getItem, importAll, kvSet } from '../../src/storage/db';
import { recordAnswer } from '../../src/learning/service';
import { applyCorrection, loadCorrections, previewCorrection, reapplyAllCorrections, reevaluateAttempt, removeCorrection, saveCorrection, type ImageCorrection } from '../../src/learning/corrections';
import { buildKnowledge, streetEstimate } from '../../src/stats/knowledge';
import { realDataset } from './helpers';

const ds = realDataset();
const A = ds.byStreetName.get('Herforder Straße')![0];
const B = ds.byStreetName.get('Heeper Straße')![0];
const KEY = 'mapillary:123456';

async function simAttempt(score: number, subs: Record<string, number>, answers: Record<string, unknown>, image = true) {
  await recordAnswer({
    id: `location:${A.id}`, kind: 'location', ref: A.id, label: `Standort ${A.name}`, module: 'simulation', score, ms: 30000, slowMs: 120000,
    detail: { stage: 1, ...subs, answers, ...(image ? { image: { key: KEY, point: A.c, heading: 90, streetId: A.id } } : {}) }, streets: [A.id],
  });
}
const corr = (patch: Partial<ImageCorrection['corrected']> = {}, reevaluate = true): Omit<ImageCorrection, 'createdAt' | 'updatedAt' | 'applied'> => ({
  key: KEY, provider: 'mapillary', imageId: '123456', original: { point: A.c, heading: 90, streetId: A.id, streetName: A.name }, corrected: { streetId: B.id, streetName: B.name, ...patch }, reevaluate,
});

describe('Bildkorrektur: Neubewertung', () => {
  beforeEach(async () => {
    await clearAll();
  });

  it('verschiebt das Lernereignis zur richtigen Straße und bewertet die gegebene Antwort neu', async () => {
    await simAttempt(1, { strasse: 1 }, { strasse: A.name });
    await recordAnswer({ id: `location:${A.id}`, kind: 'location', ref: A.id, label: `Standort ${A.name}`, module: 'simulation', score: 0.5, ms: 30000, detail: { stage: 3, naechste: 0.5 } });
    const preview = await previewCorrection(ds, { ...corr(), createdAt: 0, updatedAt: 0 });
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({ itemFrom: `location:${A.id}`, itemTo: `location:${B.id}`, scoreFrom: 1, scoreTo: 0, rescored: ['strasse'] });
    // Vorschau ändert nichts
    expect((await allAttempts()).filter((a) => a.itemId === `location:${B.id}`)).toHaveLength(0);

    const c = await saveCorrection(ds, corr());
    expect(c.applied).toHaveLength(1);
    const atts = await allAttempts();
    expect(atts).toHaveLength(2); // keine zusätzlichen Lernereignisse
    const moved = atts.find((a) => a.itemId === `location:${B.id}`)!;
    expect(moved.score).toBe(0);
    expect((moved.detail as { streets: string[] }).streets).toEqual([B.id]);
    expect((moved.detail as { corrBase: { itemId: string; score: number } }).corrBase).toMatchObject({ itemId: `location:${A.id}`, score: 1 });
    // Lernstand beider Objekte aus den Antworten neu berechnet
    expect((await getItem(`location:${A.id}`))!.attempts).toBe(1);
    const b = (await getItem(`location:${B.id}`))!;
    expect(b.attempts).toBe(1);
    expect(b.label).toBe(`Standort ${B.name}`);
    // Kenntnismodell: Herforder Straße hat keinen falschen Treffer mehr
    const k = buildKnowledge(ds, atts, await allItems());
    expect(streetEstimate(k.streets.get(A.idx), 'simulation').n).toBe(1);
    expect(streetEstimate(k.streets.get(B.idx), 'simulation').n).toBe(1);
    // persistent gespeichert, mit Original und Korrektur
    const saved = (await loadCorrections())[0];
    expect(saved.original.streetId).toBe(A.id);
    expect(saved.corrected.streetId).toBe(B.id);
    expect(saved.updatedAt).toBeGreaterThan(0);
  });

  it('eine richtige Antwort auf die tatsächliche Straße zählt nach der Korrektur als richtig', async () => {
    await simAttempt(0, { strasse: 0 }, { strasse: B.name });
    await saveCorrection(ds, corr());
    const a = (await allAttempts())[0];
    expect(a.itemId).toBe(`location:${B.id}`);
    expect(a.score).toBe(1);
  });

  it('ohne gespeicherte Antwort wird die Teilbewertung entfernt; bleibt nichts übrig, wird das Ereignis ungültig', async () => {
    await simAttempt(1, { strasse: 1 }, {});
    await saveCorrection(ds, corr());
    expect(await allAttempts()).toHaveLength(0);
    const raw = await allAttemptsRaw();
    expect(raw).toHaveLength(1);
    expect((raw[0].detail as { void: boolean }).void).toBe(true);
    expect(await getItem(`location:${A.id}`)).toBeUndefined();
    expect(await getItem(`location:${B.id}`)).toBeUndefined();
  });

  it('falsche Blickrichtung entfernt nur richtungsabhängige Teile', async () => {
    await simAttempt(0.5, { richtung: 0, bezirk: 1 }, {});
    await saveCorrection(ds, { ...corr({ streetId: undefined, streetName: undefined, headingWrong: true }) });
    const a = (await allAttempts())[0];
    expect(a.itemId).toBe(`location:${A.id}`);
    expect(a.score).toBe(1);
    expect((a.detail as Record<string, unknown>).richtung).toBeUndefined();
    expect((a.detail as Record<string, unknown>).bezirk).toBe(1);
  });

  it('ist idempotent, lässt sich ändern und vollständig zurücknehmen', async () => {
    await simAttempt(1, { strasse: 1, position: 0.8 }, { strasse: A.name });
    const c = await saveCorrection(ds, corr());
    expect(await applyCorrection(ds, c)).toHaveLength(0); // erneutes Anwenden ändert nichts
    // Korrektur ändern: nur noch "Bild unbrauchbar", Straße bleibt
    await saveCorrection(ds, corr({ streetId: undefined, streetName: undefined, unusable: true }));
    let a = (await allAttempts())[0];
    expect(a.itemId).toBe(`location:${A.id}`);
    expect(a.score).toBeCloseTo(0.8);
    await removeCorrection(ds, KEY);
    a = (await allAttempts())[0];
    expect(a.itemId).toBe(`location:${A.id}`);
    expect(a.score).toBe(1);
    expect((a.detail as Record<string, unknown>).corrBase).toBeUndefined();
    expect(await loadCorrections()).toHaveLength(0);
    expect((await getItem(`location:${A.id}`))!.attempts).toBe(1);
  });

  it('ältere Lernereignisse ohne Bildbezug werden über den Simulationsverlauf zugeordnet', async () => {
    await simAttempt(1, { strasse: 1 }, { strasse: A.name }, false);
    const ts = (await allAttempts())[0].ts;
    await kvSet('simHistory', [{ ts: ts + 40, point: A.c, street: A.name, scores: { strasse: 1 }, image: '123456' }]);
    const c = await saveCorrection(ds, corr());
    expect(c.applied).toHaveLength(1);
  });

  it('Backup-Import (Zusammenführen) erzeugt keine Duplikate korrigierter Antworten', async () => {
    await simAttempt(1, { strasse: 1 }, { strasse: A.name });
    const before = JSON.parse(JSON.stringify(await exportAll()));
    await saveCorrection(ds, corr());
    await importAll(before, 'merge');
    await reapplyAllCorrections(ds);
    const raw = await allAttemptsRaw();
    expect(raw).toHaveLength(1);
    expect(raw[0].itemId).toBe(`location:${B.id}`);
    // Korrekturen beider Geräte werden zusammengeführt
    const after = JSON.parse(JSON.stringify(await exportAll()));
    await clearAll();
    await simAttempt(1, { strasse: 1 }, { strasse: A.name });
    await importAll(after, 'merge');
    expect(await loadCorrections()).toHaveLength(1);
  });

  it('reevaluateAttempt ist rein und reproduzierbar', () => {
    const a = { id: 1, ts: 1000, kind: 'location' as const, itemId: `location:${A.id}`, module: 'simulation' as const, score: 1, ms: 1, detail: { strasse: 1, answers: { strasse: A.name }, image: { key: KEY, streetId: A.id } } };
    const c = { ...corr(), createdAt: 1, updatedAt: 2 } as ImageCorrection;
    const r1 = reevaluateAttempt(ds, a, c);
    const r2 = reevaluateAttempt(ds, r1.attempt, c);
    expect(r1.change).not.toBeNull();
    expect(r2.change).toBeNull();
    expect(a.itemId).toBe(`location:${A.id}`); // Eingabe unverändert
  });
});
