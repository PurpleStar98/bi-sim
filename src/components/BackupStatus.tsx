import { Link } from 'react-router-dom';
import { backupManager } from '../storage/backup';
import { backupHealth, useBackupState } from '../storage/useBackup';

/** Kompakte Sicherungsanzeige mit der jeweils nötigen Aktion (Startseite) */
export function BackupStatus({ hasData }: { hasData: boolean }) {
  const s = useBackupState();
  const { health, text } = backupHealth(s, hasData);
  if (health === 'leer') return null;
  const icon = health === 'aktuell' ? '✓' : health === 'ausstehend' ? '↻' : health === 'nur-geraet' ? 'ⓘ' : '!';
  return (
    <div className={`backup-status bs-${health}`} data-testid="backup-status" role="status">
      <span className="bs-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="bs-text">{text}</span>
      {health === 'freigabe' && (
        <button type="button" className="btn small-btn" onClick={() => backupManager.resumeExternal()} data-testid="backup-resume">
          Fortsetzen
        </button>
      )}
      {(health === 'nur-geraet' || health === 'blockiert' || health === 'fehler') && (
        <Link className="btn small-btn" to="/einstellungen#backup">
          {health === 'nur-geraet' ? 'Einrichten' : 'Prüfen'}
        </Link>
      )}
    </div>
  );
}
