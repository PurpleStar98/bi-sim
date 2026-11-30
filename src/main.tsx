import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { backupManager } from './storage/backup';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Service Worker: Offline-Betrieb und automatische Aktualisierung
registerSW({ immediate: true });

// Automatische Datensicherung (Gerät + ggf. externe Datei)
backupManager.start().catch(() => {});
