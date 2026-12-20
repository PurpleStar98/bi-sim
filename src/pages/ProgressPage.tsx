import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { ERROR_LABEL } from '../learning/quiz';
import type { ItemKind, LearnItem } from '../learning/srs';
import { allAttempts, allItems, allSessions, type Attempt, type Session } from '../storage/db';
import { dailySeries, districtProgress, errorPatterns, overview, weakestItems, tipUsage } from '../stats/stats';
import { Card, ErrorBox, Loading, pct, secs } from '../components/ui';
import { Page } from '../components/Layout';
import { AreaSelect, useArea } from '../components/AreaSelect';
import { scopeData } from '../data/scope';
import { StatusLegend, StatusStack } from './DistrictsPage';
import { buildKnowledge, competenceProfile } from '../stats/knowledge';
import { Bar } from '../components/ui';

const KIND_LABEL: Record<ItemKind, string> = { street: 'Straßenkenntnis', intersection: 'Kreuzungskenntnis', relation: 'Zusammenhänge', route: 'Routenkenntnis', location: 'Standortbestimmung' };

/** Einfaches Säulendiagramm (eine Reihe), mit Tooltip per Hover/Fokus und Tabellenansicht. */
function Columns({ data, format, max, label }: { data: { label: string; value: number }[]; format: (v: number) => string; max?: number; label: string }) {
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const m = max ?? Math.max(1, ...data.map((d) => (Number.isFinite(d.value) ? d.value : 0)));
  const W = 560;
  const H = 150;
  const pad = 22;
  const bw = (W - pad) / data.length;
  return (
    <figure className="chart">
      <div className="chart-head">
        <figcaption>{label}</figcaption>
        <button type="button" className="link-btn small" onClick={() => setTable((t) => !t)}>
          {table ? 'Diagramm' : 'Tabelle'}
        </button>
      </div>
      {table ? (
        <table className="table">
          <tbody>
            {data.map((d) => (
              <tr key={d.label}>
                <td>{d.label}</td>
                <td className="num">{Number.isFinite(d.value) ? format(d.value) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="chart-box">
          <svg viewBox={`0 0 ${W} ${H + 20}`} role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
            <line x1={pad} x2={W} y1={H} y2={H} className="axis" />
            <line x1={pad} x2={W} y1={H / 2} y2={H / 2} className="grid" />
            <text x={pad - 4} y={H / 2 + 4} className="tick" textAnchor="end">
              {format(m / 2)}
            </text>
            <text x={pad - 4} y={12} className="tick" textAnchor="end">
              {format(m)}
            </text>
            {data.map((d, i) => {
              const v = Number.isFinite(d.value) ? d.value : 0;
              const h = Math.max(v > 0 ? 2 : 0, (v / m) * (H - 8));
              const x = pad + i * bw + 3;
              return (
                <g key={d.label} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}>
                  <rect x={pad + i * bw} y={0} width={bw} height={H + 20} fill="transparent" />
                  {h > 0 && <path d={roundedTop(x, H, bw - 6, h)} className={`col ${hover === i ? 'hover' : ''}`} />}
                  {(i % 2 === 0 || data.length <= 8) && (
                    <text x={x + (bw - 6) / 2} y={H + 14} className="tick" textAnchor="middle">
                      {d.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {hover !== null && (
            <div className="tooltip" style={{ left: `${((pad + hover * bw + bw / 2) / W) * 100}%` }}>
              <strong>{data[hover].label}</strong>
              <br />
              {Number.isFinite(data[hover].value) ? format(data[hover].value) : 'kein Training'}
            </div>
          )}
        </div>
      )}
    </figure>
  );
}

function roundedTop(x: number, base: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${base} V${base - h + r} Q${x},${base - h} ${x + r},${base - h} H${x + w - r} Q${x + w},${base - h} ${x + w},${base - h + r} V${base} Z`;
}

export function ProgressPage() {
  const { ds, error } = useDataset();
  const { key: areaKey, area, setKey: setAreaKey, ready } = useArea(ds);
  const [raw, setRaw] = useState<{ items: LearnItem[]; attempts: Attempt[]; sessions: Session[] } | null>(null);
  useEffect(() => {
    Promise.all([allItems(), allAttempts(), allSessions()]).then(([items, attempts, sessions]) => setRaw({ items, attempts, sessions }));
  }, []);
  // alle Kennzahlen beziehen sich auf das gewählte Trainingsgebiet (Trainingszeit: alle Gebiete)
  const d = useMemo(() => (ds && raw && ready ? scopeData(ds, area, raw) : null), [ds, raw, area, ready]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !d) return <Loading />;
  const ov = overview(ds, d.items, d.attempts, d.sessions);
  const series = dailySeries(d.attempts, d.sessions, 14);
  const dp = districtProgress(ds, d.items).filter((x) => !area || ds.streets.some((st) => st.d[0]?.n === x.name && area.hasStreet(st)));
  const weakStreets = weakestItems(d.items, 'street', 10);
  const weakDistricts = dp.filter((x) => Number.isFinite(x.avgScore)).sort((a, b) => a.avgScore - b.avgScore).slice(0, 3);
  const errs = errorPatterns(d.items);
  // Fehlerentwicklung: Anteil schlechter Antworten pro Woche (letzte 6 Wochen)
  const weeks = [...Array(6)].map((_, i) => {
    const end = Date.now() - i * 7 * 86400000;
    const att = d.attempts.filter((a) => a.ts <= end && a.ts > end - 7 * 86400000);
    return { label: i === 0 ? 'diese W.' : `vor ${i} W.`, value: att.length ? att.filter((a) => a.score < 0.5).length / att.length : NaN };
  }).reverse();
  const profile = competenceProfile(buildKnowledge(ds, d.attempts, d.items), d.attempts);
  const tips = tipUsage(d.attempts);
  const MOD: Record<string, string> = { quiz: 'Straßenquiz', kreuzung: 'Kreuzungen & Netz', route: 'Routen', simulation: 'Simulation', stadtteil: 'Stadtbezirk' };
  return (
    <Page title="Fortschritt">
      <div className="card form compact-form">
        <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
        <p className="muted small">Alle Werte beziehen sich auf {area ? `„${area.name}“` : 'ganz Bielefeld'}; Trainingszeiten zählen über alle Gebiete.</p>
      </div>
      <Card title="Kompetenzprofil" actions={<Link to="/uebersicht">Ortskenntnis-Karte</Link>}>
        <p className="muted small">Jede Kompetenz wird getrennt bewertet. Ein gutes Straßenquiz allein bedeutet noch keine umfassende Ortskenntnis. Werte erscheinen erst ab ausreichender Datenbasis (mind. 10 Antworten zu mind. 5 Straßen bzw. 5 Wiederholungen nach Pause).</p>
        <div className="competence-grid" data-testid="competence">
          {profile.map((c) => (
            <div key={c.key} className="competence">
              <div className="competence-head">
                <strong>{c.label}</strong>
                <span className="num">{c.value === null ? 'zu wenig Daten' : pct(c.value)}</span>
              </div>
              {c.value !== null ? <Bar value={c.value} label={c.label} tone={c.value >= 0.8 ? 'ok' : c.value >= 0.6 ? 'accent' : 'warn'} /> : <div className="bar" />}
              <div className="muted small">
                {c.explain} {c.key === 'erinnerung' ? `Datenbasis: ${c.attempts} Wiederholungen nach Pause.` : `Datenbasis: ${c.attempts} Antworten zu ${c.streets} Straßen, davon ${c.gefestigt} gefestigt.`}
              </div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Sicher, mit Hilfe, unbekannt (30 Tage)" actions={<Link to="/bilder">Fotos prüfen</Link>}>
        {tips.length === 0 ? (
          <p className="muted small">Noch keine Antworten in den letzten 30 Tagen.</p>
        ) : (
          <div className="table-scroll">
            <table className="table" data-testid="tip-stats">
              <thead>
                <tr>
                  <th>Bereich</th>
                  <th className="num">Antw.</th>
                  <th className="num" title="richtig ohne Tipp">sicher</th>
                  <th className="num" title="richtig mit mindestens einem Tipp">mit Hilfe</th>
                  <th className="num" title="falsch, teilweise richtig oder Zeit abgelaufen">falsch</th>
                  <th className="num" title="„Weiß nicht“ oder Tipp lange gedrückt">unbekannt</th>
                  <th className="num" title="Antworten mit Tipp (Zahl der Tipps)">Tipps</th>
                </tr>
              </thead>
              <tbody>
                {tips.map((r) => (
                  <tr key={r.module}>
                    <td>{MOD[r.module] ?? r.module}</td>
                    <td className="num">{r.total}</td>
                    <td className="num tone-text-ok">{r.selfOk}</td>
                    <td className="num">{r.tipOk}</td>
                    <td className="num tone-text-bad">{r.wrong}</td>
                    <td className="num" data-testid={`unknown-${r.module}`}>
                      {r.giveUp}
                      {r.marked ? <span className="muted small"> ({r.marked} markiert)</span> : null}
                    </td>
                    <td className="num">
                      {pct(r.tipped / r.total)}
                      {r.tipsUsed ? <span className="muted small"> ({r.tipsUsed})</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          „sicher“ = richtig ohne Hilfe · „mit Hilfe“ = richtig mit Tipp (zählt reduziert und nicht für „gefestigt“) · „unbekannt“ = „Weiß nicht“ oder Tipp-Knopf lange gedrückt (diese Straßen kommen
          in der Serie nach einigen Aufgaben noch einmal und werden im Lernplan bevorzugt) · „falsch“ = falsch, teilweise richtig oder zu spät.
        </p>
      </Card>
      <div className="grid-2">
        <Card title="Kenntnisbereiche (30 Tage)">
          <table className="table">
            <thead>
              <tr>
                <th>Bereich</th>
                <th className="num">Objekte</th>
                <th className="num">Sicher</th>
                <th className="num">Quote</th>
                <th className="num">Fällig</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(KIND_LABEL) as ItemKind[]).map((k) => (
                <tr key={k}>
                  <td>{KIND_LABEL[k]}</td>
                  <td className="num">{ov.byKind[k].items}</td>
                  <td className="num">{ov.byKind[k].secure}</td>
                  <td className="num">{pct(ov.byKind[k].accuracy)}</td>
                  <td className="num">{ov.dueByKind[k]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            Gesamtfortschritt Straßen: {ov.secure} sicher, {ov.trained} trainiert von {ov.totalStreets}. Ø Reaktionszeit im Quiz: {secs(ov.avgMs)}.
          </p>
        </Card>
        <Card title="Fortschritt nach Stadtbezirk">
          <StatusLegend />
          <ul className="district-list">
            {dp.map((x) => (
              <li key={x.name}>
                <Link to={`/stadtteile/${encodeURIComponent(x.name)}`}>{x.name}</Link>
                <StatusStack counts={x.counts} total={x.total} />
                <span className="muted small">{pct(x.avgScore)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card title="Verlauf (14 Tage)">
        <Columns label="Antworten pro Tag" data={series.map((s) => ({ label: s.label, value: s.count }))} format={(v) => String(Math.round(v))} />
        <Columns label="Trefferquote pro Tag" data={series.map((s) => ({ label: s.label, value: s.accuracy }))} max={1} format={(v) => pct(v)} />
        <Columns label="Trainingszeit pro Tag (Minuten)" data={series.map((s) => ({ label: s.label, value: s.minutes }))} format={(v) => `${Math.round(v)}`} />
        <Columns label="Fehlerentwicklung: Anteil falscher Antworten pro Woche" data={weeks} max={1} format={(v) => pct(v)} />
      </Card>
      <div className="grid-2">
        <Card title="Schwächste Straßen">
          {weakStreets.length ? (
            <ol className="weak-list">
              {weakStreets.map(({ item }) => (
                <li key={item.id}>
                  <strong>{item.label}</strong> <span className="muted small">{pct(item.avgScore)} · {item.attempts} Versuche</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">Noch keine Daten.</p>
          )}
          {weakDistricts.length > 0 && <p className="muted small">Schwächste Bezirke: {weakDistricts.map((x) => `${x.name} (${pct(x.avgScore)})`).join(', ')}</p>}
        </Card>
        <Card title="Fehlermuster">
          {errs.length ? (
            <ul>
              {errs.map(([k, v]) => (
                <li key={k}>
                  {ERROR_LABEL[k] ?? k}: {v}×
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Noch keine Fehler erfasst.</p>
          )}
        </Card>
      </div>
      <Card title="So funktioniert die Wiederholung">
        <ol className="small">
          <li>Jede Antwort ergibt eine Genauigkeit von 0–100 % (im Quiz aus der Entfernung zur echten Straßengeometrie).</li>
          <li>Daraus wird eine Note 0–5. Sehr langsame, aber richtige Antworten zählen eine Note schlechter.</li>
          <li>Note unter 3: Die Aufgabe kommt schon nach 10 Minuten wieder, die Lernstufe beginnt von vorn, das Fehlermuster wird notiert.</li>
          <li>Note ab 3: Der Abstand wächst – 1 Tag, 3 Tage, dann jeweils × Leichtigkeitsfaktor (1,3–2,8).</li>
          <li>Der Leichtigkeitsfaktor sinkt bei knappen Antworten und steigt bei sicheren. Schwierige Straßen kommen dadurch öfter, sichere seltener.</li>
          <li>Status: <em>Lernend</em> (Abstand unter 3 Tagen), <em>Gefestigt</em> (ab 3 Tagen), <em>Sicher</em> (ab 21 Tagen und ≥ 70 % Genauigkeit).</li>
        </ol>
      </Card>
    </Page>
  );
}
