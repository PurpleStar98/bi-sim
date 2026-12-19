import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { backupManager } from './storage/backup';
import { installGlobalErrorHandlers, logError } from './storage/errorLog';
import { flushOutbox } from './learning/answerQueue';
import { initUpdates } from './app/update';
import './styles.css';

// Fehler nie mehr stillschweigend: protokollieren und anzeigen
installGlobalErrorHandlers();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Service Worker: Offline-Betrieb; neue Versionen werden angeboten statt die App mitten im Training neu zu laden
initUpdates();

// Antworten, die beim letzten Mal nicht gespeichert werden konnten, nachtragen (ohne Doppelwertung)
flushOutbox().catch((e) => logError('Nachtragen gespeicherter Antworten', e, { silent: true }));

// Automatische Datensicherung (Gerät + ggf. externe Datei)
backupManager.start().catch(() => {});
