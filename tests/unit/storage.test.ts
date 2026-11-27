import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { exportAll, importAll, allItems, kvGet, kvSet, clearAll, allAttempts } from '../../src/storage/db';
import { recordAnswer } from '../../src/learning/service';

describe('Speicherung und Backup', () => {
  it('speichert Antworten, exportiert und stellt wieder her', async () => {
    await clearAll();
    await recordAnswer({ id: 'street:a', kind: 'street', ref: 'a', label: 'A-Straße', module: 'quiz', score: 1, ms: 2000 });
    await recordAnswer({ id: 'street:a', kind: 'street', ref: 'a', label: 'A-Straße', module: 'quiz', score: 0.2, ms: 2000 });
    await kvSet('settings', { theme: 'dark' });
    const backup = JSON.parse(JSON.stringify(await exportAll()));
    expect(backup.items).toHaveLength(1);
    expect(backup.items[0].attempts).toBe(2);
    expect(backup.attempts).toHaveLength(2);
    await clearAll();
    expect(await allItems()).toHaveLength(0);
    await importAll(backup, 'replace');
    expect((await allItems())[0].attempts).toBe(2);
    expect(await kvGet('settings', null)).toEqual({ theme: 'dark' });
    // Zusammenführen erzeugt keine Duplikate
    await importAll(backup, 'merge');
    expect(await allAttempts()).toHaveLength(2);
  });
  it('lehnt fremde Dateien ab', async () => {
    await expect(importAll({ foo: 1 })).rejects.toThrow(/keine BI-SIM-Sicherung/);
  });
});
