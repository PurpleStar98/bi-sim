import { useEffect, useRef, useState } from 'react';
import { exportAll, kvSet } from '../storage/db';
import { backupManager, externalOpenSupported, externalSupported, previewRestore, BACKUP_FILE, type RestorePreview } from '../storage/backup';
import { answers, backupHealth, relTime, useBackupState } from '../storage/useBackup';
import { loadDataset } from '../data/dataset';
import { reapplyAllCorrections } from '../learning/corrections';

/** Datensicherung in den Einstellungen: Status, externe Datei, manuelle Sicherung, Wiederherstellung */
export function BackupPanel() {
  const s = useBackupState();
  const [msg, setMsg] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted).catch(() => {});
  }, []);
  const hasData = (s.internal.counts?.attempts ?? 0) > 0 || !!s.lastChange;
  const { health, text } = backupHealth(s, hasData);
  const canShare = typeof navigator !== 'undefined' && !!navigator.canShare;

  const download = async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bi-sim-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    await kvSet('lastBackup', Date.now());
    await backupManager.noteManual();
    setMsg(`Sicherung mit ${answers(data.counts?.attempts ?? 0)} heruntergeladen.`);
  };
  const share = async () => {
    const data = await exportAll();
    const file = new File([JSON.stringify(data)], BACKUP_FILE, { type: 'application/json' });
    if (!navigator.canShare?.({ files: [file] })) return download();
    try {
      await navigator.share({ files: [file], title: 'BI-SIM-Sicherung' });
      await backupManager.noteManual();
      setMsg('Sicherung geteilt – z. B. in Google Drive oder „Dateien“ ablegen.');
    } catch {
      /* abgebrochen */
    }
  };
  /** Vorhandene (z. B. früher manuell gespeicherte) Sicherungsdatei übernehmen und ab jetzt automatisch aktualisieren */
  const linkExisting = async () => {
    try {
      setBusy(true);
      const r = await backupManager.linkExistingExternal();
      if (!r) return;
      setMsg(
        `„${r.name}“ ist verknüpft und wird ab jetzt nach jeder Änderung automatisch aktualisiert.${r.merged ? ` ${r.merged === 1 ? '1 Antwort' : `${r.merged} Antworten`} aus der Datei wurden übernommen.` : ''} Eine Kopie des bisherigen Datei-Inhalts liegt auf dem Gerät (Wiederherstellen …).`,
      );
      if (r.merged) {
        try {
          await reapplyAllCorrections(await loadDataset());
        } catch {
          /* Korrekturen werden bei Bedarf erneut angewendet */
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsg(`Die Datei konnte nicht verknüpft werden: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const choose = async () => {
    try {
      setBusy(true);
      const r = await backupManager.chooseExternal();
      if (r === 'linked') setMsg('Sicherungsdatei verknüpft – sie wird ab jetzt nach jeder Änderung automatisch überschrieben.');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsg(`Datei konnte nicht gewählt werden: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backup-panel" data-testid="backup-panel">
      <div className={`backup-status bs-${health}`} role="status">
        <span className="bs-text">{text}</span>
      </div>
      {msg && <p className="notice small">{msg}</p>}
      {s.blocked && (
        <div className="notice warn small" data-testid="backup-blocked">
          Der aktuelle Lernstand ({answers(s.blocked.current.attempts)}) ist deutlich kleiner als die letzte Sicherung ({answers(s.blocked.saved.attempts)}). Damit eine gute Sicherung nicht versehentlich überschrieben wird, ist die automatische Sicherung angehalten.
          <div className="row wrap">
            <button type="button" className="btn primary" onClick={() => setRestoring(true)}>
              Aus Sicherung wiederherstellen
            </button>
            <button type="button" className="btn" onClick={() => backupManager.acceptShrink()}>
              Kleineren Stand trotzdem sichern
            </button>
          </div>
        </div>
      )}
      {s.external.hold && (
        <div className="notice warn small" data-testid="backup-hold">
          Die gewählte Datei „{s.external.name}“ enthält bereits eine Sicherung mit {answers(s.external.hold.attempts)}, die auf diesem Gerät fehlen{s.external.hold.exportedAt ? ` (Stand ${new Date(s.external.hold.exportedAt).toLocaleString('de-DE')})` : ''}. Sie wird nicht überschrieben, bis du entscheidest.
          <div className="row wrap">
            <button type="button" className="btn primary" onClick={() => setRestoring(true)} data-testid="backup-hold-restore">
              Übernehmen (Wiederherstellen …)
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (confirm(`Die Datei „${s.external.name}“ mit dem aktuellen Stand überschreiben? Die ${answers(s.external.hold!.attempts)} aus der Datei gehen dabei verloren.`)) backupManager.releaseHold();
              }}
            >
              Datei trotzdem überschreiben
            </button>
          </div>
        </div>
      )}
      <dl className="backup-grid small">
        <dt>Auf diesem Gerät (automatisch)</dt>
        <dd data-testid="backup-internal">
          {s.internal.supported === false
            ? 'nicht verfügbar in diesem Browser'
            : s.internal.error
              ? `Fehler: ${s.internal.error}`
              : s.internal.at
                ? `gesichert ${relTime(s.internal.at)} · ${answers(s.internal.counts?.attempts ?? 0)}`
                : 'noch keine Sicherung'}
        </dd>
        <dt>Sicherungsdatei (automatisch)</dt>
        <dd data-testid="backup-external">
          {!externalSupported()
            ? 'In diesem Browser kann die App keine Datei selbstständig überschreiben (z. B. Chrome auf Android). Nutze „Sichern & teilen“.'
            : s.external.name
              ? `${s.external.name} · ${s.external.hold ? 'nicht überschrieben (enthält fehlende Antworten)' : s.external.permission !== 'granted' ? 'wartet auf Freigabe' : s.external.error ? `Fehler: ${s.external.error}` : s.external.at ? `gesichert ${relTime(s.external.at)}` : 'noch nicht geschrieben'}`
              : 'noch keine Datei gewählt'}
        </dd>
        <dt>Manuell</dt>
        <dd>{s.manualAt ? `zuletzt ${relTime(s.manualAt)}` : 'noch nie'}</dd>
      </dl>
      <div className="row wrap">
        {externalOpenSupported() && !s.external.name && (
          <button type="button" className="btn primary" onClick={linkExisting} disabled={busy} data-testid="backup-link-existing">
            Vorhandene Sicherungsdatei verknüpfen
          </button>
        )}
        {externalSupported() && !s.external.name && (
          <button type="button" className="btn" onClick={choose} disabled={busy} data-testid="backup-choose">
            Neue Sicherungsdatei anlegen
          </button>
        )}
        {externalSupported() && s.external.name && s.external.permission !== 'granted' && (
          <button type="button" className="btn primary" onClick={() => backupManager.resumeExternal()} data-testid="backup-resume-settings">
            Freigabe erteilen
          </button>
        )}
        <button type="button" className="btn" onClick={() => backupManager.run()} data-testid="backup-now">
          Jetzt sichern
        </button>
        <button type="button" className="btn" onClick={() => setRestoring(true)} data-testid="backup-restore">
          Wiederherstellen …
        </button>
      </div>
      <div className="row wrap">
        {canShare && (
          <button type="button" className="btn" onClick={share}>
            Sichern &amp; teilen …
          </button>
        )}
        <button type="button" className="btn" onClick={download} data-testid="export">
          Herunterladen
        </button>
        {externalSupported() && s.external.name && (
          <button type="button" className="link-btn small" onClick={() => backupManager.unlinkExternal()}>
            Verknüpfung lösen
          </button>
        )}
      </div>
      <p className="muted small">
        So funktioniert es: Nach jeder Änderung (spätestens nach einer Minute) wird der vollständige Lernstand automatisch auf dem Gerät gesichert und – falls eingerichtet – in die gewählte Datei geschrieben (immer dieselbe Datei, sie wird überschrieben). Hast du schon eine Sicherungsdatei (z. B. früher heruntergeladen), wähle „Vorhandene Sicherungsdatei verknüpfen“: Was nur in der Datei steht, wird übernommen, und die Datei wird ab dann automatisch aktuell gehalten (alte Formate werden erkannt). Ein abgebrochener Schreibvorgang lässt die vorherige Sicherung unverändert. Die Gerätesicherung liegt im Speicher des Browsers: Beim Löschen der Website-Daten geht sie mit verloren – deshalb zusätzlich eine Datei außerhalb des Browsers (z. B. in OneDrive/Google-Drive-Ordner) wählen oder regelmäßig teilen.
        {persisted !== null && ` Dauerhafte Speicherung: ${persisted ? 'aktiv' : 'vom Browser nicht zugesagt'}.`}
      </p>
      {restoring && <RestoreDialog onClose={() => setRestoring(false)} />}
    </div>
  );
}

type Source = { label: string; load: () => Promise<string | null>; testId: string };

/** Wiederherstellung: Quelle wählen → prüfen und vergleichen → bewusst zusammenführen oder ersetzen */
export function RestoreDialog({ onClose }: { onClose: () => void }) {
  const s = useBackupState();
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [confirmLoss, setConfirmLoss] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [beforeAvail, setBeforeAvail] = useState(false);
  const [linkAvail, setLinkAvail] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    backupManager.readInternal('beforeRestore').then((t) => setBeforeAvail(!!t));
    backupManager.readInternal('beforeLink').then((t) => setLinkAvail(!!t));
  }, []);

  const sources: Source[] = [
    ...(s.external.name ? [{ label: `Sicherungsdatei „${s.external.name}“`, load: async () => (await backupManager.readExternal())?.text ?? null, testId: 'src-external' }] : []),
    ...(s.internal.supported !== false ? [{ label: `Gerätesicherung${s.internal.at ? ` (${relTime(s.internal.at)})` : ''}`, load: () => backupManager.readInternal('current'), testId: 'src-internal' }] : []),
    ...(s.internal.supported !== false ? [{ label: 'Vorherige Gerätesicherung', load: () => backupManager.readInternal('prev'), testId: 'src-prev' }] : []),
    ...(beforeAvail ? [{ label: 'Stand vor der letzten Wiederherstellung/Löschung', load: () => backupManager.readInternal('beforeRestore'), testId: 'src-before' }] : []),
    ...(linkAvail ? [{ label: 'Inhalt der Sicherungsdatei vor der Verknüpfung', load: () => backupManager.readInternal('beforeLink'), testId: 'src-before-link' }] : []),
  ];
  const load = async (getText: () => Promise<string | null>) => {
    setErr(null);
    setPreview(null);
    try {
      const t = await getText();
      if (!t) return setErr('Keine Sicherung gefunden (oder keine Freigabe erteilt).');
      const p = await previewRestore(t);
      setPreview(p);
      setMode('merge');
      setConfirmLoss(false);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const apply = async () => {
    if (!preview) return;
    await backupManager.restore(preview.backup, mode);
    try {
      await reapplyAllCorrections(await loadDataset());
    } catch {
      /* Korrekturen werden bei Bedarf erneut angewendet */
    }
    setDone(mode === 'merge' ? 'Sicherung zusammengeführt.' : 'Lernstand aus der Sicherung wiederhergestellt.');
    setTimeout(() => location.reload(), 1200);
  };
  const loss = preview && mode === 'replace' ? preview.onlyCurrent : 0;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Lernstand wiederherstellen" data-testid="restore-dialog">
      <div className="modal">
        <header className="modal-head">
          <h2>Lernstand wiederherstellen</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            ✕
          </button>
        </header>
        <div className="modal-body">
          {done ? (
            <p className="notice" role="status">
              {done} Die App wird neu geladen …
            </p>
          ) : !preview ? (
            <>
              <p className="small">Woher soll der Lernstand kommen? Vor jeder Änderung siehst du, was passiert.</p>
              <div className="source-list">
                {sources.map((x) => (
                  <button key={x.testId} type="button" className="btn block" onClick={() => load(x.load)} data-testid={x.testId}>
                    {x.label}
                  </button>
                ))}
                <button type="button" className="btn block" onClick={() => file.current?.click()} data-testid="src-file">
                  Datei auswählen …
                </button>
                <input ref={file} type="file" accept="application/json,.json" hidden data-testid="import-file" onChange={(e) => e.target.files?.[0] && load(() => e.target.files![0].text())} />
              </div>
              {err && <p className="notice warn small">{err}</p>}
            </>
          ) : (
            <>
              <table className="table compare" data-testid="restore-compare">
                <thead>
                  <tr>
                    <th />
                    <th className="num">Aktuell</th>
                    <th className="num">Sicherung</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Antworten</td>
                    <td className="num">{preview.current.attempts}</td>
                    <td className="num">{preview.counts.attempts}</td>
                  </tr>
                  <tr>
                    <td>Lernobjekte</td>
                    <td className="num">{preview.current.items}</td>
                    <td className="num">{preview.counts.items}</td>
                  </tr>
                  <tr>
                    <td>Letzte Antwort</td>
                    <td className="num">{preview.newestCurrent ? new Date(preview.newestCurrent).toLocaleDateString('de-DE') : '–'}</td>
                    <td className="num">{preview.newestBackup ? new Date(preview.newestBackup).toLocaleDateString('de-DE') : '–'}</td>
                  </tr>
                </tbody>
              </table>
              <p className="muted small">
                Sicherung vom {preview.exportedAt.toLocaleString('de-DE')} · {preview.integrity === 'ok' ? 'Prüfsumme in Ordnung' : 'ältere Sicherung ohne Prüfsumme (Struktur geprüft)'} · {answers(preview.onlyBackup)} nur in der Sicherung · {preview.onlyCurrent} nur im aktuellen Stand
              </p>
              <fieldset className="field">
                <label className="check">
                  <input type="radio" name="rmode" checked={mode === 'merge'} onChange={() => setMode('merge')} />
                  <span>
                    <strong>Zusammenführen</strong> (empfohlen) – nichts geht verloren; je Lernobjekt gilt der neuere Stand
                  </span>
                </label>
                <label className="check">
                  <input type="radio" name="rmode" checked={mode === 'replace'} onChange={() => setMode('replace')} data-testid="mode-replace" />
                  <span>
                    <strong>Ersetzen</strong> – der aktuelle Lernstand wird vollständig durch die Sicherung ersetzt
                  </span>
                </label>
              </fieldset>
              {mode === 'replace' && loss > 0 && (
                <div className="notice warn small" data-testid="restore-loss">
                  Achtung: {answers(loss)} des aktuellen Stands {loss === 1 ? 'ist' : 'sind'} nicht in der Sicherung und {loss === 1 ? 'ginge' : 'gingen'} beim Ersetzen verloren. (Vorher wird automatisch eine Rückfallkopie angelegt – „Stand vor der letzten Wiederherstellung“.)
                  <label className="check">
                    <input type="checkbox" checked={confirmLoss} onChange={(e) => setConfirmLoss(e.target.checked)} data-testid="confirm-loss" /> Ich habe verstanden und möchte trotzdem ersetzen
                  </label>
                </div>
              )}
              <div className="row wrap">
                <button type="button" className="btn primary grow" disabled={mode === 'replace' && loss > 0 && !confirmLoss} onClick={apply} data-testid="restore-apply">
                  {mode === 'merge' ? 'Zusammenführen' : 'Ersetzen'}
                </button>
                <button type="button" className="btn" onClick={() => setPreview(null)}>
                  Zurück
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
