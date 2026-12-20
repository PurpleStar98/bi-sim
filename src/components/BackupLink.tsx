import { useEffect, useState } from 'react';
import { backupManager, externalOpenSupported, externalSupported } from '../storage/backup';
import { useBackupState } from '../storage/useBackup';
import { loadDataset } from '../data/dataset';
import { reapplyAllCorrections } from '../learning/corrections';

/** Sicherungsdatei verknüpfen (vorhandene übernehmen oder neue anlegen) – gemeinsam für Startseite und Einstellungen */
export function useBackupLink() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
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
  return { busy, msg, setMsg, linkExisting, choose };
}

/**
 * Kompakter Hinweis auf der Startseite: erscheint nur, solange keine gültige, erreichbare Sicherungsdatei verknüpft
 * ist (noch nie verknüpft, Datei gelöscht/verschoben/unlesbar oder keine BI-SIM-Sicherung). Nach erfolgreichem
 * Verknüpfen verschwindet er; in den Einstellungen bleibt die Funktion immer erreichbar.
 */
export function BackupLinkCta({ hasData }: { hasData: boolean }) {
  const s = useBackupState();
  const { busy, msg, linkExisting, choose } = useBackupLink();
  const canOpen = externalOpenSupported();
  const canSave = externalSupported();
  // beim Anzeigen der Startseite prüfen, ob die verknüpfte Datei noch da und gültig ist
  useEffect(() => {
    backupManager.checkExternal().catch(() => {});
  }, []);
  const needs = !s.external.name || !!s.external.problem;
  if (!hasData || (!canOpen && !canSave)) return null;
  if (!needs) return msg ? <p className="small tone-text-ok" data-testid="backup-cta-done">{msg}</p> : null;
  const why = s.external.problem === 'missing' ? `„${s.external.name}“ ist nicht mehr erreichbar.` : s.external.problem === 'invalid' ? `„${s.external.name}“ ist keine gültige Sicherung.` : 'Noch keine Sicherungsdatei außerhalb des Browsers.';
  return (
    <div className="backup-cta" data-testid="backup-cta" role="status">
      <span className="bs-icon" aria-hidden="true">
        ⤓
      </span>
      <span className="backup-cta-text">
        <strong>Sicherungsdatei verknüpfen</strong>
        <span className="muted small"> · {why} Danach wird der Lernstand automatisch in die Datei gesichert.</span>
        {msg && <span className="small tone-text-bad"> {msg}</span>}
      </span>
      <span className="backup-cta-btns">
        {canOpen && (
          <button type="button" className="btn small-btn primary" onClick={linkExisting} disabled={busy} data-testid="cta-link-existing">
            Vorhandene wählen
          </button>
        )}
        {canSave && (
          <button type="button" className="btn small-btn" onClick={choose} disabled={busy} data-testid="cta-choose">
            Neue anlegen
          </button>
        )}
      </span>
    </div>
  );
}
