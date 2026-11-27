import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { allAttempts, allItems, allSessions, kvGet, type Attempt } from '../storage/db';
import { districtProgress, overview, weakestItems, type DistrictProgress, type Overview } from '../stats/stats';
import type { LearnItem } from '../learning/srs';
import { Bar, Card, ErrorBox, Loading, pct, secs, Stat } from '../components/ui';
import { Page } from '../components/Layout';
import { ERROR_LABEL } from '../learning/quiz';
import { AreaSelect, useArea } from '../components/AreaSelect';

const MODULE_LABEL: Record<string, string> = { quiz: 'Straßenquiz', kreuzung: 'Kreuzungstraining', route: 'Routenplanung', simulation: 'Simulation', stadtteil: 'Stadtbezirk', training: 'Tagestraining' };

export function Dashboard() {
  const { ds, error } = useDataset();
  const { key: areaKey, setKey: setAreaKey } = useArea(ds);
  const [data, setData] = useState<{ ov: Overview; dp: DistrictProgress[]; weak: { item: LearnItem; w: number }[]; recent: { day: string; module: string; count: number; avg: number }[]; lastBackup: number } | null>(null);
  useEffect(() => {
    if (!ds) return;
    (async () => {
      const [items, attempts, sessions, lastBackup] = await Promise.all([allItems(), allAttempts(), allSessions(), kvGet<number>('lastBackup', 0)]);
      const recent = groupRecent(attempts);
      setData({ ov: overview(ds, items, attempts, sessions), dp: districtProgress(ds, items), weak: weakestItems(items, undefined, 5), recent, lastBackup });
    })();
  }, [ds]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !data) return <Loading />;
  const { ov, dp, weak } = data;
  const needsBackup = ov.trained > 20 && Date.now() - data.lastBackup > 14 * 86400000;
  return (
    <Page title="Übersicht">
      <div className="hero card">
        <div>
          <h2>Tagestraining</h2>
          <p className="muted">
            Ca. 10–15 Minuten, angepasst an deinen Lernstand. {ov.dueToday > 0 ? `${ov.dueToday} Wiederholungen sind heute fällig.` : 'Keine Wiederholungen fällig – es kommen neue Inhalte.'}
          </p>
        </div>
        <div className="hero-area">
          <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
        </div>
        <Link to="/training" className="btn primary big" data-testid="start-daily">
          Training starten
        </Link>
      </div>
      {needsBackup && (
        <div className="notice">
          Deine Daten liegen nur in diesem Browser. <Link to="/einstellungen#backup">Jetzt ein Backup erstellen</Link>
        </div>
      )}
      <div className="stat-grid">
        <Stat label="Straßen trainiert" value={ov.trained} sub={`von ${ov.totalStreets}`} />
        <Stat label="Sicher beherrscht" value={ov.secure} />
        <Stat label="Noch unbekannt" value={ov.unknown} />
        <Stat label="Heute fällig" value={ov.dueToday} />
        <Stat label="Trefferquote (30 Tage)" value={pct(ov.accuracy)} />
        <Stat label="Ø Reaktionszeit Quiz" value={secs(ov.avgMs)} />
        <Stat label="Trainingszeit (7 Tage)" value={`${ov.weekMinutes} min`} />
        <Stat label="Trainingsserie" value={`${ov.streakDays} ${ov.streakDays === 1 ? 'Tag' : 'Tage'}`} />
      </div>
      <div className="grid-2">
        <Card title="Fortschritt nach Stadtbezirk" actions={<Link to="/stadtteile">Alle</Link>}>
          <ul className="district-list">
            {dp.map((d) => (
              <li key={d.name}>
                <Link to={`/stadtteile/${encodeURIComponent(d.name)}`}>{d.name}</Link>
                <Bar value={d.known} max={d.total} label={`${d.name}: ${d.known} von ${d.total} gefestigt`} />
                <span className="muted small">
                  {d.known}/{d.total}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Aktuelle Schwächen" actions={<Link to="/fortschritt">Details</Link>}>
          {weak.length === 0 ? (
            <p className="muted">Noch keine Schwächen erkannt. Trainiere ein paar Runden.</p>
          ) : (
            <ul className="weak-list">
              {weak.map(({ item }) => (
                <li key={item.id}>
                  <strong>{item.label}</strong>
                  <span className="muted small">
                    {pct(item.avgScore)} · {item.wrong}× falsch
                    {Object.keys(item.errors).length ? ` · ${ERROR_LABEL[Object.entries(item.errors).sort((a, b) => b[1] - a[1])[0][0]] ?? ''}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {weak.length > 0 && (
            <Link className="btn" to="/quiz?mode=weak">
              Schwächen gezielt üben
            </Link>
          )}
        </Card>
      </div>
      <Card title="Letzte Trainingseinheiten">
        {data.recent.length === 0 ? (
          <p className="muted">Noch kein Training. Starte mit dem Tagestraining oder dem Straßenquiz.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Tag</th>
                <th>Modul</th>
                <th>Aufgaben</th>
                <th>Ø Ergebnis</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((r) => (
                <tr key={r.day + r.module}>
                  <td>{r.day}</td>
                  <td>{MODULE_LABEL[r.module] ?? r.module}</td>
                  <td>{r.count}</td>
                  <td>{pct(r.avg)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </Page>
  );
}

function groupRecent(attempts: Attempt[]) {
  const m = new Map<string, { day: string; module: string; count: number; sum: number; ts: number }>();
  for (const a of attempts) {
    const day = new Date(a.ts).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
    const k = `${day}|${a.module}`;
    const e = m.get(k) ?? { day, module: a.module, count: 0, sum: 0, ts: a.ts };
    e.count++;
    e.sum += a.score;
    e.ts = Math.max(e.ts, a.ts);
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => b.ts - a.ts).slice(0, 8).map((e) => ({ day: e.day, module: e.module, count: e.count, avg: e.sum / e.count }));
}
