import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { allAttempts, allItems, allSessions, onDataWrite, type Attempt, type Session } from '../storage/db';
import { overview, weakestItems } from '../stats/stats';
import type { LearnItem } from '../learning/srs';
import { computeForecast } from '../stats/forecast';
import { scopeData, trainableStreets } from '../data/scope';
import { ErrorBox, Loading, pct, Stat } from '../components/ui';
import { Page } from '../components/Layout';
import { ERROR_LABEL } from '../learning/quiz';
import { AreaSelect, useArea } from '../components/AreaSelect';
import { HeatPreview } from '../components/HeatPreview';
import { StreetOfDay } from '../components/StreetOfDay';
import { ForecastCard } from '../components/ForecastCard';
import { BackupStatus } from '../components/BackupStatus';
import { backupManager, externalOpenSupported, previewRestore } from '../storage/backup';
import { RUN_INFO, runProgress, useActiveRuns } from '../learning/sessionStore';

/**
 * Startseite: oben die eine Hauptaktion (Tagestraining), darunter Sicherungsstatus, Prognose und Lernstand –
 * alles bezogen auf das gewählte Trainingsgebiet.
 */
export function Dashboard() {
  const { ds, error } = useDataset();
  const { key: areaKey, area, setKey: setAreaKey, ready } = useArea(ds);
  const [raw, setRaw] = useState<{ items: LearnItem[]; attempts: Attempt[]; sessions: Session[] } | null>(null);
  const [rev, setRev] = useState(0);
  const runs = useActiveRuns();
  const dailyRun = runs.find((r) => r.key === 'daily');
  const daily = dailyRun ? { step: Math.max(0, dailyRun.i) + 1, total: dailyRun.steps.length } : null;
  const others = runs.filter((r) => r.key !== 'daily');
  // bei neuen Antworten (z. B. in einem anderen Tab) neu berechnen
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = onDataWrite(() => {
      if (t) clearTimeout(t);
      t = setTimeout(() => setRev((r) => r + 1), 1500);
    });
    return () => {
      off();
      if (t) clearTimeout(t);
    };
  }, []);
  useEffect(() => {
    Promise.all([allItems(), allAttempts(), allSessions()]).then(([items, attempts, sessions]) => setRaw({ items, attempts, sessions }));
  }, [rev]);
  const view = useMemo(() => {
    if (!ds || !raw || !ready) return null;
    const scoped = scopeData(ds, area, raw);
    const streets = trainableStreets(ds, area);
    const ov = overview(ds, scoped.items, scoped.attempts, raw.sessions);
    const trainedInArea = new Set(scoped.items.filter((i) => i.kind === 'street').map((i) => i.ref));
    return {
      ov,
      total: streets.length,
      trained: streets.filter((s) => trainedInArea.has(s.id)).length,
      weak: weakestItems(scoped.items, undefined, 4),
      forecast: computeForecast(ds, area, scoped.attempts),
      hasData: raw.attempts.length > 0,
    };
  }, [ds, raw, area, ready]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !view) return <Loading />;
  const { ov, weak, forecast } = view;
  const areaName = area ? area.name : 'Ganz Bielefeld';
  return (
    <Page title="Übersicht">
      <div className="hero card">
        <div className="hero-row">
          <div>
            <h2>Tagestraining</h2>
            <p className="muted small" data-testid="daily-state">
              {daily
                ? `Läuft – Schritt ${daily.step} von ${daily.total}. Dein Fortschritt ist gespeichert.`
                : ov.dueToday > 0
                  ? `${ov.dueToday} ${ov.dueToday === 1 ? 'Wiederholung' : 'Wiederholungen'} fällig · ca. 10–15 Minuten`
                  : 'Ca. 10–15 Minuten, angepasst an deinen Lernstand'}
            </p>
          </div>
          <Link to="/training" className="btn primary big" data-testid="start-daily">
            {daily ? 'Fortsetzen' : 'Starten'}
          </Link>
        </div>
        <div className="hero-area">
          <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
        </div>
      </div>
      {others.length > 0 && (
        <section className="card running-runs" data-testid="running-runs">
          <h2>Laufende Trainings</h2>
          <ul className="run-list">
            {others.map((r) => (
              <li key={r.key}>
                <span>
                  <strong>{RUN_INFO[r.key].title}</strong>
                  <span className="muted small"> · {runProgress(r).text} · gespeichert</span>
                </span>
                <Link className="btn small-btn primary" to={RUN_INFO[r.key].path} data-testid={`run-resume-${r.key}`}>
                  Fortsetzen
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <BackupStatus hasData={view.hasData} />
      {!view.hasData && <RecoveryHint />}
      <ForecastCard f={forecast} areaName={areaName} />
      <HeatPreview ds={ds} area={area} />
      <StreetOfDay ds={ds} area={area} />
      <div className="stat-grid compact" data-testid="stats">
        <Stat label="Straßen geübt" value={view.trained} sub={`von ${view.total}`} />
        <Stat label="Heute fällig" value={ov.dueToday} />
        <Stat label="Trefferquote 30 Tage" value={pct(ov.accuracy)} />
        <Stat label="Trainingsserie" value={`${ov.streakDays} ${ov.streakDays === 1 ? 'Tag' : 'Tage'}`} />
      </div>
      {weak.length > 0 && (
        <section className="card">
          <header className="card-head">
            <h2>Aktuelle Schwächen</h2>
            <Link to="/fortschritt" className="small">
              Fortschritt
            </Link>
          </header>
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
          <Link className="btn" to="/quiz?mode=weak">
            Schwächen gezielt üben
          </Link>
        </section>
      )}
    </Page>
  );
}

/**
 * Kein Lernstand auf diesem Gerät: Gerätesicherung mit einem Tipp zurückholen (falls vorhanden) oder eine
 * vorhandene Sicherungsdatei verknüpfen (übernehmen und ab jetzt automatisch aktualisieren).
 */
function RecoveryHint() {
  const [dev, setDev] = useState<{ attempts: number; at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    backupManager
      .readInternal('current')
      .then((t) => {
        if (!t) return;
        const b = JSON.parse(t) as { attempts?: unknown[]; counts?: { attempts: number }; exportedAt?: string };
        const n = b.counts?.attempts ?? b.attempts?.length ?? 0;
        if (n > 0) setDev({ attempts: n, at: b.exportedAt ?? '' });
      })
      .catch(() => {});
  }, []);
  const restoreDevice = async () => {
    setBusy(true);
    try {
      const t = await backupManager.readInternal('current');
      if (!t) return;
      const p = await previewRestore(t);
      await backupManager.restore(p.backup, 'merge');
      location.reload();
    } catch (e) {
      setMsg(`Wiederherstellen nicht möglich: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const linkFile = async () => {
    setBusy(true);
    try {
      const r = await backupManager.linkExistingExternal();
      if (r) location.reload();
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsg(`Die Datei konnte nicht übernommen werden: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="notice small recovery" data-testid="recovery-hint">
      {dev ? (
        <p>
          <strong>Auf diesem Gerät liegt eine automatische Sicherung</strong> mit {dev.attempts} Antworten{dev.at ? ` (Stand ${new Date(dev.at).toLocaleString('de-DE')})` : ''}.
        </p>
      ) : (
        <p>Neu hier, neues Gerät oder Lernstand weg?</p>
      )}
      <div className="row wrap">
        {dev && (
          <button type="button" className="btn primary small-btn" disabled={busy} onClick={restoreDevice} data-testid="recovery-device">
            Gerätesicherung wiederherstellen
          </button>
        )}
        {externalOpenSupported() && (
          <button type="button" className="btn small-btn" disabled={busy} onClick={linkFile} data-testid="recovery-link">
            Sicherungsdatei übernehmen
          </button>
        )}
        <Link to="/einstellungen#backup" className="btn small-btn">
          Wiederherstellen …
        </Link>
      </div>
      {msg && <p className="muted">{msg}</p>}
      <p className="muted">
        <Link to="/einstellungen#backup">Lernstand aus einer Sicherung wiederherstellen</Link>
      </p>
    </div>
  );
}
