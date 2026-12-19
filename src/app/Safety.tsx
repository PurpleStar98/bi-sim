import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { logError, useLastError } from '../storage/errorLog';
import { flushOutbox, useSaveStatus } from '../learning/answerQueue';
import { applyUpdate, useUpdateAvailable } from './update';

/**
 * Fehler-Sicherheitsnetz: Stürzt eine Ansicht ab, erscheint statt einer leeren Seite eine Meldung mit
 * „Erneut versuchen“ – der Lernstand und laufende Trainings sind gespeichert. Der Fehler wird protokolliert.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: unknown }, { error: Error | null; key: unknown }> {
  state: { error: Error | null; key: unknown } = { error: null, key: this.props.resetKey };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  static getDerivedStateFromProps(props: { resetKey?: unknown }, state: { error: Error | null; key: unknown }) {
    // beim Wechsel in einen anderen Menüpunkt neu versuchen
    if (props.resetKey !== state.key) return { error: null, key: props.resetKey };
    return null;
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    logError('Ansicht abgestürzt', Object.assign(error, { stack: `${error.stack ?? ''}\n${info.componentStack ?? ''}`.slice(0, 2000) }), { silent: true });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <div className="card notice warn" role="alert" data-testid="view-error">
          <h2>Hier ist ein Fehler aufgetreten</h2>
          <p>Dein Lernstand und laufende Trainings sind gespeichert – es geht nichts verloren.</p>
          <p className="muted small">{this.state.error.message}</p>
          <div className="row wrap">
            <button type="button" className="btn primary" onClick={() => this.setState({ error: null })}>
              Erneut versuchen
            </button>
            <button type="button" className="btn" onClick={() => location.reload()}>
              App neu laden
            </button>
          </div>
          <p className="muted small">Details stehen unter „Hilfe &amp; Daten“ → Fehlerprotokoll.</p>
        </div>
      </div>
    );
  }
}

/** Kurze Hinweise oben: neue Version, unerwarteter Fehler, noch nicht gespeicherte Antworten */
export function SafetyBanners() {
  const update = useUpdateAvailable();
  const [later, setLater] = useState(false);
  const [err, dismiss] = useLastError();
  const save = useSaveStatus();
  const [busy, setBusy] = useState(false);
  return (
    <div className="safety-banners" aria-live="polite">
      {update && !later && (
        <div className="safety-banner info" data-testid="update-banner">
          <span>Neue Version verfügbar. Dein Fortschritt ist gespeichert.</span>
          <button type="button" className="btn small-btn primary" onClick={() => applyUpdate()}>
            Jetzt aktualisieren
          </button>
          <button type="button" className="link-btn small" onClick={() => setLater(true)}>
            Später
          </button>
        </div>
      )}
      {save.failed > 0 && (
        <div className="safety-banner warn" data-testid="save-pending">
          <span>
            {save.failed === 1 ? '1 Antwort wartet' : `${save.failed} Antworten warten`} auf das Speichern (sicher zwischengelagert).
          </span>
          <button
            type="button"
            className="btn small-btn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await flushOutbox().catch(() => {});
              setBusy(false);
            }}
          >
            Jetzt nachtragen
          </button>
        </div>
      )}
      {err && (
        <div className="safety-banner warn" role="alert" data-testid="error-toast">
          <span>
            {err.where}: {err.message}
          </span>
          <button type="button" className="link-btn small" onClick={dismiss}>
            Schließen
          </button>
        </div>
      )}
    </div>
  );
}
