#!/usr/bin/env node
/** Erzeugt ein synthetisches Backup (nur für Tests/Demo): ~250 Straßen mit unterschiedlichem Lernstand. */
import fs from 'node:fs';
const streets = JSON.parse(fs.readFileSync('public/data/streets.json', 'utf8'));
const ints = JSON.parse(fs.readFileSync('public/data/intersections.json', 'utf8'));
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const DAY = 86400000;
const now = Date.parse(process.argv[2] ?? '2026-11-27T12:00:00Z');
const items = new Map();
const attempts = [];
const add = (id, kind, label, district, module, score, ts, detail = {}) => {
  attempts.push({ ts, kind, itemId: id, module, score, ms: 4000 + rnd() * 20000, detail, district });
  const it = items.get(id) ?? { id, kind, ref: id.split(':').slice(1).join(':'), label, district, attempts: 0, correct: 0, wrong: 0, firstSeen: ts, lastSeen: 0, avgMs: 8000, avgScore: 0, lastScores: [], ease: 2.5, interval: 0, reps: 0, lapses: 0, due: 0, errors: {} };
  it.attempts++;
  if (score >= 0.5) { it.correct++; it.reps++; it.interval = it.reps === 1 ? 1 : it.reps === 2 ? 3 : Math.round(it.interval * 2.5); }
  else { it.wrong++; it.reps = 0; it.interval = 0; it.errors[detail.error ?? 'falsch'] = (it.errors[detail.error ?? 'falsch'] ?? 0) + 1; }
  it.lastSeen = ts;
  it.due = ts + (it.interval || 0.007) * DAY;
  it.avgScore = it.attempts === 1 ? score : it.avgScore * 0.6 + score * 0.4;
  it.lastScores = [...it.lastScores, score].slice(-8);
  items.set(id, it);
};
// Bezirke unterschiedlich gut: Mitte gut, Brackwede schwach, andere gemischt
const skill = { Mitte: 0.85, Gadderbaum: 0.7, Schildesche: 0.6, Brackwede: 0.3, Heepen: 0.5 };
const pool = streets.filter((s) => skill[s.d[0]?.n] !== undefined && s.rank <= 4 && s.len > 400);
for (const s of pool.slice(0, 260)) {
  const p = skill[s.d[0].n];
  const n = 1 + Math.floor(rnd() * 5);
  for (let k = 0; k < n; k++) {
    const ts = now - (n - k) * (1 + Math.floor(rnd() * 4)) * DAY;
    const ok = rnd() < p;
    add(`street:${s.id}`, 'street', s.name, s.d[0].n, 'quiz', ok ? 0.8 + rnd() * 0.2 : rnd() * 0.3, ts, ok ? {} : { error: rnd() < 0.5 ? 'falsche-gegend' : 'nachbarstrasse' });
  }
  if (rnd() < 0.5) {
    const ok = rnd() < p;
    add(`relation:kreuzt:${s.id}`, 'relation', `Straßen an ${s.name}`, s.d[0].n, 'kreuzung', ok ? 1 : 0, now - Math.floor(rnd() * 10) * DAY, ok ? {} : { error: 'zusammenhang' });
  }
}
for (const it of ints.filter((i) => skill[i.d] !== undefined).slice(0, 80)) {
  const ok = rnd() < skill[it.d];
  add(`intersection:${it.id}`, 'intersection', 'Kreuzung', it.d, 'kreuzung', ok ? 1 : 0, now - Math.floor(rnd() * 12) * DAY, ok ? {} : { error: 'kreuzung-nicht-erkannt' });
}
const backup = { format: 'bi-sim-backup', version: 1, exportedAt: new Date(now).toISOString(), items: [...items.values()], attempts: attempts.map((a, i) => ({ ...a, id: i + 1 })), sessions: [], kv: {} };
fs.writeFileSync(process.argv[3] ?? 'tests/fixtures/demo-backup.json', JSON.stringify(backup));
console.log(`${backup.items.length} Lernobjekte, ${backup.attempts.length} Antworten`);
